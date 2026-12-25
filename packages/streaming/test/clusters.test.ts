// 공간 조각(ADR-0125): 삼각형 집합·감김 보존, 조각 구간이 빈틈없이 이어짐, 상자가 조각 정점을 덮음, 자식 번호 묶기, 작은 프리미티브는 그대로.
import { describe, expect, it } from 'vitest';
import { clusterTriangles, MIN_CLUSTER_TRIS } from '../src/internal/clusters.ts';

/** n × n 격자(한 변 256 m, 칸마다 삼각형 2개)를 뒤섞인 순서로. */
function grid(n: number) {
  const pos = new Float32Array((n + 1) * (n + 1) * 3);
  for (let i = 0; i < pos.length / 3; i++) {
    pos[i * 3] = ((i % (n + 1)) * 256) / n;
    pos[i * 3 + 1] = i % 7;
    pos[i * 3 + 2] = (Math.floor(i / (n + 1)) * 256) / n;
  }
  const tris: number[][] = [];
  for (let z = 0; z < n; z++)
    for (let x = 0; x < n; x++) {
      const a = z * (n + 1) + x;
      tris.push([a, a + n + 1, a + 1], [a + 1, a + n + 1, a + n + 2]);
    }
  const step = 797; // tris.length와 서로소
  const index = Uint32Array.from(tris.flatMap((_, i) => tris[(i * step) % tris.length] as number[]));
  return { pos, index };
}
const axis = (pos: Float32Array, k: number) => pos.filter((_, i) => i % 3 === k);
const bounds = (pos: Float32Array) => {
  const at = (f: (...v: number[]) => number): [number, number, number] => [
    f(...axis(pos, 0)),
    f(...axis(pos, 1)),
    f(...axis(pos, 2)),
  ];
  return { min: at(Math.min), max: at(Math.max) };
};
const triSet = (index: ArrayLike<number>) =>
  Array.from({ length: index.length / 3 }, (_, t) => `${index[t * 3]},${index[t * 3 + 1]},${index[t * 3 + 2]}`).sort();

describe('clusterTriangles', () => {
  it('keeps the triangle set, covers the index with contiguous ranges and bounds each cluster', () => {
    const { pos, index } = grid(40);
    const r = clusterTriangles(index, pos, bounds(pos));
    if (!r) throw new Error('unreachable');
    expect(triSet(r.index)).toEqual(triSet(index));
    const { ranges, boxes, child } = r.clusters;
    expect([ranges.length, boxes.length, child]).toEqual([32, 96, undefined]);
    let end = 0;
    for (let c = 0; c < 16; c++) {
      expect(ranges[c * 2]).toBe(end);
      end += ranges[c * 2 + 1] as number;
      const box = boxes.subarray(c * 6, c * 6 + 6);
      const seen = [1e9, 1e9, 1e9, -1e9, -1e9, -1e9];
      for (let i = ranges[c * 2] as number; i < end; i++)
        for (let k = 0; k < 3; k++) {
          const p = pos[(r.index[i] as number) * 3 + k] as number;
          seen[k] = Math.min(seen[k] as number, p);
          seen[k + 3] = Math.max(seen[k + 3] as number, p);
        }
      expect(Array.from(box)).toEqual(seen.map((v) => Math.fround(v)));
      // 64 m 칸 + 경계에 걸친 삼각형 한 칸(6.4 m)까지.
      expect((box[3] as number) - (box[0] as number)).toBeLessThanOrEqual(64 + 2 * 6.4 + 1e-3);
      if (c > 0) {
        // 힐베르트 이웃 = 붙어 있는 칸.
        const prev = boxes.subarray((c - 1) * 6, c * 6);
        const mid = (b: Float32Array, k: number) => ((b[k] as number) + (b[k + 3] as number)) / 2;
        expect(Math.abs(mid(box, 0) - mid(prev, 0)) + Math.abs(mid(box, 2) - mid(prev, 2))).toBeLessThan(80);
      }
    }
    expect(end).toBe(index.length);
  });

  it('groups HLOD triangles by their _CHILD and drops empty children', () => {
    const { pos, index } = grid(40);
    // 삼각형을 정점 셋씩 새 정점으로 풀어 자식을 삼각형 단위로 준다(파이프라인 규약: 한 삼각형 = 한 자식).
    const flatPos = new Float32Array(index.length * 3);
    index.forEach((v, i) => {
      flatPos.set(pos.subarray(v * 3, v * 3 + 3), i * 3);
    });
    const flatIndex = Uint32Array.from(index, (_, i) => i);
    const flatChild = Uint8Array.from(index, (_, i) => [2, 5, 9][Math.floor(i / 3) % 3] as number);
    const r = clusterTriangles(flatIndex, flatPos, bounds(flatPos), flatChild);
    const c = r?.clusters;
    if (!r || !c?.child) throw new Error('unreachable');
    expect([...c.child].sort((a, b) => a - b)).toEqual([2, 5, 9]);
    c.child.forEach((id, k) => {
      const s = c.ranges[k * 2] as number;
      for (const v of r.index.subarray(s, s + (c.ranges[k * 2 + 1] as number))) expect(flatChild[v]).toBe(id);
    });
  });

  it('leaves small primitives whole and keeps the index type', () => {
    const { pos, index } = grid(40);
    expect(clusterTriangles(index.subarray(0, (MIN_CLUSTER_TRIS - 1) * 3), pos, bounds(pos))).toBeUndefined();
    expect(clusterTriangles(Uint16Array.from(index), pos, bounds(pos))?.index).toBeInstanceOf(Uint16Array);
  });
});
