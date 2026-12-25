// 배치 페이지 컬링(ADR-0125): three BatchedMesh의 셀 단위 컬링 대신 셀 안 조각(디코드 워커가 묶은 index 구간 + 상자 — L0 ≈ 64 m, HLOD = 자식 구역)
// 단위로 절두체를 검사한다. 숨긴 HLOD 자식(L0가 덮은 구역)은 정점 단계까지 가지 않는다. 셀은 앞→뒤, 보이는 이웃 조각은 그리기 한 번으로 합친다.
// 그림자 패스는 장면 패스의 첫 객체를 그리는 도중(updateBefore)에 끼어든다 → 그리기 목록·indirect 텍스처를 따로 둔다(장면용 목록을 덮지 않게).
// three r186 BatchedMesh 내부 필드에 기댄다(버전 올릴 때 재확인).
import type { MeshClusters } from '@sanpo/tile-format';
import {
  type BatchedMesh,
  type BufferGeometry,
  type Camera,
  DataTexture,
  Frustum,
  Matrix4,
  type Plane,
  RedIntegerFormat,
  UnsignedIntType,
  Vector3,
} from 'three/webgpu';

/** 셀당 조각 상한(디코더 4×4 칸) = 그리기 상한. */
export const MAX_CLUSTERS = 16;
/** 상자 여유(m): 정점 셰이더가 옮기는 폭(전선 넓히기)까지. */
const MARGIN_M = 0.5;

/** 인스턴스 하나의 조각. 상자 = (중심 xyz, 반치수 xyz), 셀 로컬 m. */
export interface CellClusters {
  readonly n: number;
  /** 페이지 색인에서 시작·개수. */
  readonly starts: Uint32Array;
  readonly counts: Uint32Array;
  readonly boxes: Float32Array;
  /** 조각의 자식 번호(hlod.mesh), 없으면 null. */
  readonly child: Uint8Array | null;
  readonly cell: Float32Array;
}

/** 지오메트리에 달아 두는 디코더 조각(cell-node buildGeometry). */
export function setClusters(g: BufferGeometry, c: MeshClusters | undefined): void {
  if (c) g.userData.clusters = c;
}

function centerHalf(out: Float32Array, o: number, b: ArrayLike<number>, i: number): void {
  for (let k = 0; k < 3; k++) {
    const lo = b[i + k] as number;
    const hi = b[i + 3 + k] as number;
    out[o + k] = (lo + hi) / 2;
    out[o + 3 + k] = (hi - lo) / 2 + MARGIN_M;
  }
}

/** 셀 기하(경계 상자가 있어야 한다) → 페이지 색인 `indexStart`부터의 조각. 디코더 조각이 없으면 통째로 하나. */
export function cellClusters(g: BufferGeometry, indexStart: number): CellClusters {
  const src = g.userData.clusters as MeshClusters | undefined;
  const box = g.boundingBox;
  const cell = new Float32Array(6);
  if (box) centerHalf(cell, 0, [...box.min.toArray(), ...box.max.toArray()], 0);
  const n = src ? src.ranges.length / 2 : 1;
  const starts = new Uint32Array(n).fill(indexStart);
  const counts = new Uint32Array(n).fill(g.index?.count ?? 0);
  if (!src) return { n, starts, counts, boxes: cell, child: null, cell };
  const boxes = new Float32Array(n * 6);
  for (let i = 0; i < n; i++) {
    starts[i] = indexStart + (src.ranges[i * 2] as number);
    counts[i] = src.ranges[i * 2 + 1] as number;
    centerHalf(boxes, i * 6, src.boxes, i * 6);
  }
  return { n, starts, counts, boxes, child: src.child ?? null, cell };
}

interface Internals {
  _instanceInfo: { visible: boolean; active: boolean }[];
  _matricesTexture: DataTexture;
  _indirectTexture: DataTexture;
  _multiDrawStarts: Int32Array;
  _multiDrawCounts: Int32Array;
  _multiDrawCount: number;
  _multiDrawBytesPerElement: number;
  _visibilityChanged: boolean;
}

/** 그리기 목록 한 벌(장면 패스용·그림자용). */
interface DrawList {
  readonly starts: Int32Array;
  readonly counts: Int32Array;
  readonly indirect: DataTexture;
  count: number;
}

function drawList(instances: number): DrawList {
  const max = instances * MAX_CLUSTERS;
  const side = Math.ceil(Math.sqrt(max));
  return {
    starts: new Int32Array(max),
    counts: new Int32Array(max),
    indirect: new DataTexture(new Uint32Array(side * side), side, side, RedIntegerFormat, UnsignedIntType),
    count: 0,
  };
}

/** 인스턴스 id와 그 조각의 자식 페이드 → 그릴지. 자식을 모르는 조각(통째) = UNKNOWN_FADE: 페이드 중인 셀이면 디더 쌍둥이가, 아니면 주 페이지가 그린다. */
export type AcceptCluster = (instanceId: number, fade: number) => boolean;

const UNKNOWN_FADE = 0.5;

const _m = new Matrix4();
const _frustum = new Frustum();
const _eye = new Vector3();
const _fwd = new Vector3();
/** 절두체 평면 6개(nx, ny, nz, d) — 안쪽이 양수. */
const _planes = new Float64Array(24);

const OUTSIDE = 0;
const PARTIAL = 1;
const INSIDE = 2;

/** 상자(중심 + 이동, 반치수) ↔ 절두체. */
function classify(b: Float32Array, o: number, tx: number, ty: number, tz: number): number {
  let state = INSIDE;
  const cx = (b[o] as number) + tx;
  const cy = (b[o + 1] as number) + ty;
  const cz = (b[o + 2] as number) + tz;
  for (let p = 0; p < 24; p += 4) {
    const nx = _planes[p] as number;
    const ny = _planes[p + 1] as number;
    const nz = _planes[p + 2] as number;
    const d = nx * cx + ny * cy + nz * cz + (_planes[p + 3] as number);
    const r =
      Math.abs(nx) * (b[o + 3] as number) + Math.abs(ny) * (b[o + 4] as number) + Math.abs(nz) * (b[o + 5] as number);
    if (d < -r) return OUTSIDE;
    if (d < r) state = PARTIAL;
  }
  return state;
}

export class BatchCuller {
  private readonly mesh: Internals & BatchedMesh;
  private readonly clusters: readonly (CellClusters | undefined)[];
  private readonly fades: Float32Array | null;
  private readonly accept: AcceptCluster | null;
  private readonly instances: number;
  private readonly main: DrawList;
  private shadow: DrawList | null = null;
  private list: DrawList;
  /** 보이는 셀(앞→뒤): 인스턴스 id·깊이·상자 판정. */
  private readonly ids: Int32Array;
  private readonly depths: Float64Array;
  private readonly states: Uint8Array;

  /** `accept` = HLOD 자식 페이드로 고르기(인스턴스 데이터 = 자식 16개 페이드), null = 모두. */
  constructor(
    mesh: BatchedMesh,
    clusters: readonly (CellClusters | undefined)[],
    instanceData: DataTexture | null,
    accept: AcceptCluster | null,
  ) {
    this.mesh = mesh as unknown as Internals & BatchedMesh;
    this.clusters = clusters;
    this.accept = accept;
    this.fades = accept ? ((instanceData?.image.data as Float32Array | undefined) ?? null) : null;
    this.instances = mesh.maxInstanceCount;
    this.ids = new Int32Array(this.instances);
    this.depths = new Float64Array(this.instances);
    this.states = new Uint8Array(this.instances);
    this.main = drawList(this.instances);
    this.list = this.main;
    this.mesh._indirectTexture.dispose();
    this.use(this.main);
  }

  private use(l: DrawList): void {
    this.list = l;
    this.mesh._multiDrawStarts = l.starts;
    this.mesh._multiDrawCounts = l.counts;
    this.mesh._multiDrawCount = l.count;
    this.mesh._indirectTexture = l.indirect;
  }

  /** 그림자 패스에서 이 객체를 그리는 동안 다른 목록을 쓴다(컬링은 이어지는 onBeforeRender가 그림자 카메라로). */
  enterShadow(): void {
    this.shadow ??= drawList(this.instances);
    this.use(this.shadow);
  }

  leaveShadow(): void {
    this.use(this.main);
  }

  /** 이 카메라에 보이는 조각으로 그리기 목록을 채운다. */
  cull(camera: Camera): void {
    const mesh = this.mesh;
    _m.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).multiply(mesh.matrixWorld);
    _frustum.setFromProjectionMatrix(_m, camera.coordinateSystem, camera.reversedDepth);
    for (let i = 0; i < 6; i++) {
      const p = _frustum.planes[i] as Plane;
      p.normal.toArray(_planes, i * 4);
      _planes[i * 4 + 3] = p.constant;
    }
    _m.copy(mesh.matrixWorld).invert();
    _eye.setFromMatrixPosition(camera.matrixWorld).applyMatrix4(_m);
    _fwd.set(0, 0, -1).transformDirection(camera.matrixWorld).transformDirection(_m);
    const index = mesh.geometry.index;
    if (index) mesh._multiDrawBytesPerElement = index.array.BYTES_PER_ELEMENT;
    const cells = this.visibleCells();
    this.list.count = 0;
    for (let k = 0; k < cells; k++) this.emit(this.ids[k] as number, this.states[k] === INSIDE);
    mesh._multiDrawCount = this.list.count;
    mesh._visibilityChanged = false;
    this.list.indirect.needsUpdate = true;
  }

  /** 절두체에 걸친 셀을 시선 방향 깊이순(앞 먼저 — 이른 깊이 기각)으로. 반환 = 수. */
  private visibleCells(): number {
    const info = this.mesh._instanceInfo;
    const mat = this.mesh._matricesTexture.image.data as Float32Array;
    let n = 0;
    for (let i = 0; i < info.length; i++) {
      const c = this.clusters[i];
      const e = info[i];
      if (!c || !e?.visible || !e.active) continue;
      const tx = mat[i * 16 + 12] as number;
      const ty = mat[i * 16 + 13] as number;
      const tz = mat[i * 16 + 14] as number;
      const state = classify(c.cell, 0, tx, ty, tz);
      if (state === OUTSIDE) continue;
      const z =
        ((c.cell[0] as number) + tx - _eye.x) * _fwd.x +
        ((c.cell[1] as number) + ty - _eye.y) * _fwd.y +
        ((c.cell[2] as number) + tz - _eye.z) * _fwd.z;
      let at = n++;
      for (; at > 0 && (this.depths[at - 1] as number) > z; at--) {
        this.depths[at] = this.depths[at - 1] as number;
        this.ids[at] = this.ids[at - 1] as number;
        this.states[at] = this.states[at - 1] as number;
      }
      this.depths[at] = z;
      this.ids[at] = i;
      this.states[at] = state;
    }
    return n;
  }

  /** 셀 하나의 보이는 조각 — 색인이 이어지는 조각은 한 번에. */
  private emit(id: number, inside: boolean): void {
    const c = this.clusters[id] as CellClusters;
    const mat = this.mesh._matricesTexture.image.data as Float32Array;
    const o = id * 16 + 12;
    const l = this.list;
    const bpe = this.mesh._multiDrawBytesPerElement;
    let end = -1;
    for (let k = 0; k < c.n; k++) {
      if (this.accept && !this.accept(id, this.fadeOf(id, c, k))) continue;
      if (!inside && c.n > 1) {
        const s = classify(c.boxes, k * 6, mat[o] as number, mat[o + 1] as number, mat[o + 2] as number);
        if (s === OUTSIDE) continue;
      }
      const start = c.starts[k] as number;
      const count = c.counts[k] as number;
      if (start === end) l.counts[l.count - 1] = (l.counts[l.count - 1] as number) + count;
      else {
        l.starts[l.count] = start * bpe;
        l.counts[l.count] = count;
        (l.indirect.image.data as Uint32Array)[l.count] = id;
        l.count++;
      }
      end = start + count;
    }
  }

  private fadeOf(id: number, c: CellClusters, k: number): number {
    if (!c.child || !this.fades) return UNKNOWN_FADE;
    return this.fades[id * 16 + (c.child[k] as number)] as number;
  }

  /** 지금 목록에 없는 쪽 텍스처만(걸려 있는 것은 BatchedMesh가 버린다). */
  dispose(): void {
    this.use(this.main);
    this.shadow?.indirect.dispose();
    this.shadow = null;
  }
}
