// 프리미티브 → 공간 조각(ADR-0125, 워커 전용): 삼각형을 4×4 칸(L0 셀 ≈ 64 m, HLOD = 자식 16영역)으로 다시 묶어 조각마다 index 구간·상자를 만든다.
// 렌더(batch-cull.ts)가 조각 단위로 컬링한다 — 전에는 카메라가 든 셀이나 그림자 캐스케이드에 걸친 셀을 통째로 그렸다.
// 조각 순서 = 힐베르트 곡선(이웃 번호 = 이웃 칸) → 보이는 조각들이 index에서 이어져 그리기 한 번으로 합쳐진다. 조각 안 삼각형 순서는 그대로(정점 캐시).
import type { DecodedMesh, MeshClusters } from '@sanpo/tile-format';

const GRID = 4;
const KEYS = GRID * GRID;
/** 칸(iz × 4 + ix) → 힐베르트 순번. 자식 번호((iz % 4) × 4 + (ix % 4), 05 §4)에도 같은 표. */
const HILBERT = Uint8Array.of(0, 1, 14, 15, 3, 2, 13, 12, 4, 7, 8, 11, 5, 6, 9, 10);
/** 이보다 작은 프리미티브는 나누지 않는다(통째로 그려도 싸다). */
export const MIN_CLUSTER_TRIS = 2048;

type Index = Uint32Array | Uint16Array;
type Bounds = DecodedMesh['primitives'][number]['boundsLocal'];

export interface Clustered {
  index: Index;
  clusters: MeshClusters;
}

/** 삼각형 → 힐베르트 순번: 자식 번호(첫 정점 — 삼각형은 한 자식 안에만 있다) 또는 무게중심이 든 칸(프리미티브 xz 범위를 4×4로). */
function triangleKeys(index: Index, pos: Float32Array, child: Uint8Array | undefined, box: Bounds): Uint8Array {
  const n = index.length / 3;
  const keys = new Uint8Array(n);
  if (child) {
    for (let t = 0; t < n; t++) keys[t] = HILBERT[(child[index[t * 3] as number] as number) % KEYS] as number;
    return keys;
  }
  const x0 = box.min[0];
  const z0 = box.min[2];
  // 무게중심 합(× 3)을 바로 칸으로: (합/3 − 최소) / 폭 × 4.
  const kx = GRID / Math.max(box.max[0] - x0, 1e-6) / 3;
  const kz = GRID / Math.max(box.max[2] - z0, 1e-6) / 3;
  for (let t = 0; t < n; t++) {
    const a = (index[t * 3] as number) * 3;
    const b = (index[t * 3 + 1] as number) * 3;
    const c = (index[t * 3 + 2] as number) * 3;
    const sx = (pos[a] as number) + (pos[b] as number) + (pos[c] as number) - 3 * x0;
    const sz = (pos[a + 2] as number) + (pos[b + 2] as number) + (pos[c + 2] as number) - 3 * z0;
    const ix = Math.min(Math.max((sx * kx) | 0, 0), GRID - 1);
    const iz = Math.min(Math.max((sz * kz) | 0, 0), GRID - 1);
    keys[t] = HILBERT[iz * GRID + ix] as number;
  }
  return keys;
}

/** 다시 묶은 색인의 조각별 정점 상자. 정점은 여러 삼각형이 나눠 쓴다 → 조각마다 한 번만 넣는다(`seen`). */
function clusterBoxes(index: Index, at: Uint32Array, pos: Float32Array): Float32Array {
  const boxes = new Float32Array(KEYS * 6);
  const seen = new Uint8Array(pos.length / 3);
  for (let k = 0; k < KEYS; k++) {
    let [x0, y0, z0, x1, y1, z1] = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
    const end = (at[k + 1] as number) * 3;
    for (let i = (at[k] as number) * 3; i < end; i++) {
      const v = index[i] as number;
      if (seen[v] === k + 1) continue;
      seen[v] = k + 1;
      const x = pos[v * 3] as number;
      const y = pos[v * 3 + 1] as number;
      const z = pos[v * 3 + 2] as number;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
      if (z < z0) z0 = z;
      if (z > z1) z1 = z;
    }
    boxes.set([x0, y0, z0, x1, y1, z1], k * 6);
  }
  return boxes;
}

/** 순번별 삼각형 수 → 시작(삼각형). 길이 KEYS + 1. */
function starts(keys: Uint8Array): Uint32Array {
  const at = new Uint32Array(KEYS + 1);
  for (const k of keys) at[k + 1] = (at[k + 1] as number) + 1;
  for (let k = 0; k < KEYS; k++) at[k + 1] = (at[k + 1] as number) + (at[k] as number);
  return at;
}

/** 빈 조각을 빼고 계약 형식으로. */
function pack(at: Uint32Array, boxes: Float32Array, hasChild: boolean): MeshClusters {
  const used = Array.from({ length: KEYS }, (_, k) => k).filter((k) => (at[k + 1] as number) > (at[k] as number));
  const ranges = new Uint32Array(used.length * 2);
  const out = new Float32Array(used.length * 6);
  const child = new Uint8Array(used.length);
  used.forEach((k, i) => {
    ranges[i * 2] = (at[k] as number) * 3;
    ranges[i * 2 + 1] = ((at[k + 1] as number) - (at[k] as number)) * 3;
    out.set(boxes.subarray(k * 6, k * 6 + 6), i * 6);
    child[i] = HILBERT.indexOf(k);
  });
  return { ranges, boxes: out, ...(hasChild ? { child } : {}) };
}

/** 안정 계수 정렬로 삼각형을 조각 순서로 다시 묶는다. `bounds` = 프리미티브 경계. 작은 프리미티브 = undefined(그대로). */
export function clusterTriangles(
  index: Index,
  pos: Float32Array,
  bounds: Bounds,
  child?: Uint8Array,
): Clustered | undefined {
  const n = index.length / 3;
  if (n < MIN_CLUSTER_TRIS) return undefined;
  const keys = triangleKeys(index, pos, child, bounds);
  const at = starts(keys);
  const next = at.slice();
  const out = new (index.constructor as { new (n: number): Index })(index.length);
  for (let t = 0; t < n; t++) {
    const k = keys[t] as number;
    const d = (next[k] as number) * 3;
    next[k] = (next[k] as number) + 1;
    out[d] = index[t * 3] as number;
    out[d + 1] = index[t * 3 + 1] as number;
    out[d + 2] = index[t * 3 + 2] as number;
  }
  return { index: out, clusters: pack(at, clusterBoxes(out, at, pos), child !== undefined) };
}
