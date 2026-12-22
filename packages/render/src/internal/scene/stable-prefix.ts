// 인스턴스 풀 부분 재작성(2026-12-08, ADR-0117): 풀 내용은 조각(블록 × 종류) 순서가 고정이라(셀 적재 순서 — Map 삽입 순),
// 지난 채움과 같은 앞 조각들의 인스턴스는 CPU 배열·GPU 버퍼에 이미 그대로 있다 → 그 뒤만 다시 쓰고 올린다(전에는 띠 하나만 바뀌어도
// 소품 LOD2 행렬 2 MiB를 통째로 — 상공 비행에서 그 프레임 +6 ms). 렌더 원점이 바뀌면 평행이동이 달라지므로 처음부터.
import type { Vec3d } from '@sanpo/core';
import type { InstancedBufferAttribute } from 'three/webgpu';

/** 풀에 마지막으로 쓴 조각 순서와 그때 렌더 원점. */
export interface WrittenPool<S> {
  readonly slices: readonly S[];
  readonly origin: Readonly<Vec3d>;
}

/** 다시 쓸 필요 없는 앞 조각 수(조각은 객체 동일성으로 비교 — 같은 조각이면 인스턴스 수·내용이 같다). */
export function stablePartPrefix<S>(
  prev: WrittenPool<S> | undefined,
  next: readonly S[],
  origin: Readonly<Vec3d>,
): number {
  if (!prev || prev.origin.x !== origin.x || prev.origin.y !== origin.y || prev.origin.z !== origin.z) return 0;
  const n = Math.min(prev.slices.length, next.length);
  let k = 0;
  while (k < n && prev.slices[k] === next[k]) k++;
  return k;
}

/**
 * 올릴 범위를 기존 대기 범위와 합친다(하나로). three는 올린 뒤 범위를 비우므로 남아 있는 범위 = 아직 안 올라간 것. 지우면 안 된다 — 같은 프레임의 풀 재작성 범위([0, n))를 신호 슬롯 범위로 덮으면
 * 나머지 인스턴스 `_itype`가 GPU에서 옛 값으로 남아 정점이 퇴화(소품이 사라지거나 다른 종류로) — M07 사전 ⓪(LOD 전환 때 직육면체가 사라짐).
 * 여러 풀이 버퍼 하나를 나눠 쓰면(ADR-0124) region = 그 풀의 구간 [시작, 끝) — 다른 풀의 대기 범위는 따로 둔다(사이 구간까지 올리지 않게).
 */
export function mergeUpdateRange(
  a: InstancedBufferAttribute,
  start: number,
  count: number,
  region: readonly [number, number] = [0, Number.POSITIVE_INFINITY],
): void {
  let lo = start;
  let hi = start + count;
  const others: { start: number; count: number }[] = [];
  for (const r of a.updateRanges) {
    if (r.start < region[0] || r.start >= region[1]) {
      others.push(r);
      continue;
    }
    lo = Math.min(lo, r.start);
    hi = Math.max(hi, r.start + r.count);
  }
  a.clearUpdateRanges();
  for (const r of others) a.addUpdateRange(r.start, r.count);
  a.addUpdateRange(lo, hi - lo);
}
