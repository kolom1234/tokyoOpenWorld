// 셀 배치 페이지(렌더 CPU 3차, ADR-0122): three BatchedMesh 하나 = 렌더 객체 1개 — 보이는 셀마다 drawIndexed만 더한다(셀당 three 객체 비용 ≈ 30–90 µs → 1회).
// 정점·색인 구간은 range-alloc로 재사용한다. BatchedMesh.addGeometry는 뒤에만 붙이고(optimize 전까지 빈자리 재사용 없음),
// setGeometryAt은 색인을 getX/setX로 하나씩 옮기고 예약 꼬리를 0으로 채워서 둘 다 쓰지 않는다. three r186 내부 필드에 기댄다(버전 올릴 때 재확인).
// 2단계(Amendment 1): 객체별 uniform 대신 인스턴스 데이터 텍스처(instance-data.ts), 다른 머티리얼은 쌍둥이(batch-twin.ts — 선패스 mirror·HLOD 디더 swap).
// see docs/07-rendering.md §3
import {
  BatchedMesh,
  type Box3,
  BufferAttribute,
  type BufferGeometry,
  type DataTexture,
  type Material,
  type Sphere,
  type Vector4,
} from 'three/webgpu';
import { createInstanceDataTexture, type InstanceDataHost, writeInstanceVec4s } from '../materials/instance-data.ts';
import { BatchTwin } from './batch-twin.ts';
import type { PageUploader, RangeUpload } from './batch-upload.ts';
import { createRangeAllocator, type RangeAllocator } from './range-alloc.ts';

/** 구간 맞춤(정점·색인 원소) — 작은 조각을 줄인다. */
const ALIGN = 64;

/** three r186 BatchedMesh `_geometryInfo` 항목. */
interface GeometryInfo {
  vertexStart: number;
  vertexCount: number;
  reservedVertexCount: number;
  indexStart: number;
  indexCount: number;
  reservedIndexCount: number;
  start: number;
  count: number;
  boundingBox: Box3 | null;
  boundingSphere: Sphere | null;
  active: boolean;
}

interface Internals {
  _geometryInfo: GeometryInfo[];
  _availableGeometryIds: number[];
  _geometryCount: number;
  _visibilityChanged: boolean;
  _geometryInitialized: boolean;
}

type Typed = Float32Array | Uint32Array | Uint16Array | Uint8Array | Int8Array;
type TypedCtor = new (n: number) => Typed;

/**
 * 페이지 성분 수: 3성분 8·16비트(법선 Int8×3·전선 `_off`)는 4로 늘려 둔다 — three r186 WebGPU는 4바이트 맞춤이 안 되는 속성을 올릴 때 늘리는데,
 * **갱신할 때마다 배열 전체를 정점 단위로 다시 늘린다**(셀 하나 넣을 때 페이지 전체 복사 — 순간이동 측정 updateAttribute 2.8 ms/프레임). 셰이더는 .xyz만 읽는다.
 */
function pagedItemSize(a: BufferAttribute): number {
  return a.itemSize === 3 && (a.array as Typed).BYTES_PER_ELEMENT < 4 ? 4 : a.itemSize;
}

/** 페이지 형식 키(이름·배열 타입·페이지 성분 수·정규화 + 색인 유무) — 같으면 한 페이지에 넣는다(정점 버퍼 형식이 파이프라인에 고정). */
export function layoutKey(g: BufferGeometry): string {
  const attrs = Object.entries(g.attributes)
    .map(([name, a]) => {
      const b = a as BufferAttribute;
      return `${name}:${b.array.constructor.name}:${pagedItemSize(b)}:${b.normalized ? 1 : 0}`;
    })
    .sort();
  return `${attrs.join(',')}|${g.index ? 'i' : '-'}`;
}

export interface BatchPageSize {
  readonly instances: number;
  readonly vertices: number;
  readonly indices: number;
}

/** 쌍둥이: mirror = 주 페이지와 같이 보임(깊이 선패스), swap = 인스턴스마다 둘 중 하나만(HLOD 불투명 ↔ 디더). */
export interface TwinSpec {
  readonly material: Material;
  readonly mode: 'mirror' | 'swap';
}

export interface PageExtras {
  /** 인스턴스당 vec4 수(객체별 값 — 0이면 텍스처 없음). */
  readonly vec4s?: number;
  readonly twin?: TwinSpec;
  /** 구간 업로드(스테이징 복사 — batch-upload.ts). 없으면 three 갱신 범위(writeBuffer). */
  readonly uploader?: PageUploader | null;
}

/** 인스턴스 데이터 원천(셀 쪽 Vector4 — 제자리에서 바뀐다, sync가 텍스처로 옮긴다). */
export type InstanceReader = () => readonly Vector4[];

export class CellBatchPage extends BatchedMesh implements InstanceDataHost {
  readonly layout: string;
  readonly instanceData: DataTexture | null;
  readonly twin: BatchTwin | null;
  private readonly twinMode: TwinSpec['mode'] | null;
  private readonly uploader: PageUploader | null;
  private readonly verts: RangeAllocator;
  private readonly indices: RangeAllocator;
  private readonly readers: (InstanceReader | undefined)[] = [];
  /** 인스턴스 보이기(부팅 대기 = false)·쌍둥이 쪽(swap). */
  private readonly shown: boolean[] = [];
  private readonly alt: boolean[] = [];

  /** `template` = 속성 형식(같은 layoutKey의 셀만 받는다). 색인이 있어야 한다(셀 메시 규약). */
  constructor(template: BufferGeometry, material: Material, size: BatchPageSize, extras: PageExtras = {}) {
    super(size.instances, size.vertices, size.indices, material);
    this.initGeometry(template, size);
    this.layout = layoutKey(template);
    this.verts = createRangeAllocator(size.vertices, ALIGN);
    this.indices = createRangeAllocator(size.indices, ALIGN);
    this.instanceData = extras.vec4s ? createInstanceDataTexture(size.instances, extras.vec4s) : null;
    this.twin = extras.twin
      ? new BatchTwin(this as unknown as BatchedMesh, extras.twin.material, this.instanceData)
      : null;
    this.twinMode = extras.twin?.mode ?? null;
    this.uploader = extras.uploader ?? null;
    // 셀마다 경계 구로 패스별 컬링(그림자 카메라 포함) + 앞→뒤 정렬(이른 깊이 기각). 페이지 자체는 컬링하지 않는다.
    this.frustumCulled = false;
    this.perObjectFrustumCulled = true;
    this.sortObjects = true;
    this.matrixAutoUpdate = false;
  }

  get usedVertices(): number {
    return this.verts.used;
  }

  get usedIndices(): number {
    return this.indices.used;
  }

  /** 들어가는가(용량만 — 실제 자리는 addCell이 판정). */
  fitsEmpty(vertices: number, indices: number): boolean {
    return vertices <= this.verts.capacity && indices <= this.indices.capacity;
  }

  /** 셀 기하를 복사해 인스턴스로. 반환 = 인스턴스 id 또는 null(자리 없음). 원본 배열은 호출자가 버려도 된다. */
  addCell(g: BufferGeometry): number | null {
    const index = g.index;
    if (index === null || this.instanceCount >= this.maxInstanceCount) return null;
    const nv = g.getAttribute('position').count;
    const ni = index.count;
    const vs = this.verts.alloc(nv);
    if (vs < 0) return null;
    const is = this.indices.alloc(ni);
    if (is < 0) {
      this.verts.free(vs, nv);
      return null;
    }
    const id = this.newGeometryId();
    (this as unknown as Internals)._geometryInfo[id] = {
      vertexStart: vs,
      vertexCount: nv,
      reservedVertexCount: nv,
      indexStart: is,
      indexCount: ni,
      reservedIndexCount: ni,
      start: is,
      count: ni,
      boundingBox: g.boundingBox?.clone() ?? null,
      boundingSphere: g.boundingSphere?.clone() ?? null,
      active: true,
    };
    this.copyIn(g, vs, is);
    (this as unknown as Internals)._visibilityChanged = true;
    const instanceId = this.addInstance(id);
    this.shown[instanceId] = true;
    this.alt[instanceId] = false;
    this.twin?.openInstance(instanceId, id, this.twinMode === 'mirror');
    return instanceId;
  }

  /** 보이기: shown = 부팅 대기 아님, alt = 쌍둥이 쪽(swap — HLOD 디더). mirror 쌍둥이는 주 페이지와 같이. */
  setState(instanceId: number, shown: boolean, alt = this.alt[instanceId] ?? false): void {
    this.shown[instanceId] = shown;
    this.alt[instanceId] = alt;
    const swap = this.twinMode === 'swap';
    this.setVisibleAt(instanceId, shown && !(swap && alt));
    this.twin?.show(instanceId, swap ? shown && alt : shown);
  }

  isShown(instanceId: number): boolean {
    return this.shown[instanceId] === true;
  }

  /** 인스턴스 데이터 원천(텍스처가 있을 때만 의미). 바로 한 번 옮긴다. */
  bindData(instanceId: number, read: InstanceReader): void {
    this.readers[instanceId] = read;
    if (this.instanceData && writeInstanceVec4s(this.instanceData, instanceId, read()))
      this.instanceData.needsUpdate = true;
  }

  /** renderPrep: 원천이 바뀐 인스턴스만 텍스처에 쓰고, 하나라도 바뀌면 다시 올린다(4 KB). */
  syncData(): void {
    const t = this.instanceData;
    if (!t) return;
    let changed = false;
    for (let i = 0; i < this.readers.length; i++) {
      const read = this.readers[i];
      if (read && writeInstanceVec4s(t, i, read())) changed = true;
    }
    if (changed) t.needsUpdate = true;
  }

  /** addCell이 돌려준 인스턴스(와 그 기하 구간)를 비운다. */
  removeCell(instanceId: number): void {
    const geometryId = this.getGeometryIdAt(instanceId);
    const info = (this as unknown as Internals)._geometryInfo[geometryId];
    if (info === undefined || !info.active) return;
    this.verts.free(info.vertexStart, info.reservedVertexCount);
    this.indices.free(info.indexStart, info.reservedIndexCount);
    this.deleteGeometry(geometryId);
    this.readers[instanceId] = undefined;
    this.twin?.closeInstance(instanceId);
  }

  override dispose(): this {
    super.dispose();
    this.instanceData?.dispose();
    this.twin?.dispose();
    return this;
  }

  /** BatchedMesh._initializeGeometry와 같되 3성분 8·16비트 속성은 4성분(pagedItemSize). 색인 = 정점 > 65535면 Uint32. */
  private initGeometry(template: BufferGeometry, size: BatchPageSize): void {
    for (const [name, attr] of Object.entries(template.attributes)) {
      const a = attr as BufferAttribute;
      const n = pagedItemSize(a);
      const Ctor = a.array.constructor as TypedCtor;
      this.geometry.setAttribute(name, new BufferAttribute(new Ctor(size.vertices * n), n, a.normalized));
    }
    const index = size.vertices > 65535 ? new Uint32Array(size.indices) : new Uint16Array(size.indices);
    this.geometry.setIndex(new BufferAttribute(index, 1));
    (this as unknown as Internals)._geometryInitialized = true;
  }

  private newGeometryId(): number {
    const self = this as unknown as Internals;
    const free = self._availableGeometryIds;
    if (free.length > 0) {
      free.sort((a, b) => a - b);
      return free.shift() as number;
    }
    const id = self._geometryCount;
    self._geometryCount++;
    return id;
  }

  /** 속성은 TypedArray.set(같은 형식 — layoutKey가 보장), 색인은 정점 시작만큼 더해 복사. 올릴 범위 = 이 셀 구간만. */
  private copyIn(g: BufferGeometry, vs: number, is: number): void {
    const ranges: RangeUpload[] = [];
    for (const [name, attr] of Object.entries(this.geometry.attributes)) {
      const dst = attr as BufferAttribute;
      const src = g.getAttribute(name) as BufferAttribute;
      if (src.itemSize === dst.itemSize) (dst.array as Typed).set(src.array as Typed, vs * dst.itemSize);
      else padInto(dst.array as Typed, vs * dst.itemSize, src.array as Typed, src.count);
      ranges.push(rangeOf(dst, vs * dst.itemSize, src.count * dst.itemSize));
    }
    const di = this.geometry.index as BufferAttribute;
    const dArr = di.array as Uint32Array;
    const sArr = (g.index as BufferAttribute).array as Uint32Array | Uint16Array;
    const n = sArr.length;
    for (let k = 0; k < n; k++) dArr[is + k] = (sArr[k] as number) + vs;
    ranges.push(rangeOf(di, is, n));
    for (const r of this.uploader ? this.uploader(ranges) : ranges) {
      const bpe = (r.attr.array as Typed).BYTES_PER_ELEMENT;
      r.attr.addUpdateRange(r.byteOffset / bpe, r.byteLength / bpe);
      r.attr.needsUpdate = true;
    }
  }
}

function rangeOf(attr: BufferAttribute, start: number, count: number): RangeUpload {
  const bpe = (attr.array as Typed).BYTES_PER_ELEMENT;
  return { attr, byteOffset: start * bpe, byteLength: count * bpe };
}

/** 3성분 → 4성분(넷째 = 0) 복사. */
function padInto(dst: Typed, offset: number, src: Typed, count: number): void {
  for (let i = 0; i < count; i++) {
    const s = i * 3;
    const d = offset + i * 4;
    dst[d] = src[s] as number;
    dst[d + 1] = src[s + 1] as number;
    dst[d + 2] = src[s + 2] as number;
    dst[d + 3] = 0;
  }
}
