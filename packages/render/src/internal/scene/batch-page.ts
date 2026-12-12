// 셀 배치 페이지(렌더 CPU 3차, ADR-0122): three BatchedMesh 하나 = 렌더 객체 1개 — 보이는 셀마다 drawIndexed만 더한다(셀당 three 객체 비용 ≈ 30–90 µs → 1회).
// 정점·색인 구간은 range-alloc로 재사용한다. BatchedMesh.addGeometry는 뒤에만 붙이고(optimize 전까지 빈자리 재사용 없음),
// setGeometryAt은 색인을 getX/setX로 하나씩 옮기고 예약 꼬리를 0으로 채워서 둘 다 쓰지 않는다. three r186 내부 필드에 기댄다(버전 올릴 때 재확인).
// see docs/07-rendering.md §3
import { BatchedMesh, type Box3, BufferAttribute, type BufferGeometry, type Material, type Sphere } from 'three/webgpu';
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

export class CellBatchPage extends BatchedMesh {
  readonly layout: string;
  private readonly verts: RangeAllocator;
  private readonly indices: RangeAllocator;

  /** `template` = 속성 형식(같은 layoutKey의 셀만 받는다). 색인이 있어야 한다(셀 메시 규약). */
  constructor(template: BufferGeometry, material: Material, size: BatchPageSize) {
    super(size.instances, size.vertices, size.indices, material);
    this.initGeometry(template, size);
    this.layout = layoutKey(template);
    this.verts = createRangeAllocator(size.vertices, ALIGN);
    this.indices = createRangeAllocator(size.indices, ALIGN);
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
    return this.addInstance(id);
  }

  /** addCell이 돌려준 인스턴스(와 그 기하 구간)를 비운다. */
  removeCell(instanceId: number): void {
    const geometryId = this.getGeometryIdAt(instanceId);
    const info = (this as unknown as Internals)._geometryInfo[geometryId];
    if (info === undefined || !info.active) return;
    this.verts.free(info.vertexStart, info.reservedVertexCount);
    this.indices.free(info.indexStart, info.reservedIndexCount);
    this.deleteGeometry(geometryId);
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
    for (const [name, attr] of Object.entries(this.geometry.attributes)) {
      const dst = attr as BufferAttribute;
      const src = g.getAttribute(name) as BufferAttribute;
      if (src.itemSize === dst.itemSize) (dst.array as Typed).set(src.array as Typed, vs * dst.itemSize);
      else padInto(dst.array as Typed, vs * dst.itemSize, src.array as Typed, src.count);
      dst.addUpdateRange(vs * dst.itemSize, src.count * dst.itemSize);
      dst.needsUpdate = true;
    }
    const di = this.geometry.index as BufferAttribute;
    const dArr = di.array as Uint32Array;
    const sArr = (g.index as BufferAttribute).array as Uint32Array | Uint16Array;
    const n = sArr.length;
    for (let k = 0; k < n; k++) dArr[is + k] = (sArr[k] as number) + vs;
    di.addUpdateRange(is, n);
    di.needsUpdate = true;
  }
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
