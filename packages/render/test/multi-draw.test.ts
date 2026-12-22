// ADR-0124 합친 그리기: 기하 이어 붙이기(정점 공유·baseVertex), 구간 목록(three 패치 sanpoDraws), 인스턴스 풀 합치기 = 따로 그리기와 같은 인스턴스,
// 나무 풀 구간(공용 버퍼 안 자기 자리만), 대기 업로드 범위는 풀 구간 안에서만 합치기.
import { parseTrees, writeTrees } from '@sanpo/tile-format';
import {
  BufferAttribute,
  BufferGeometry,
  InstancedBufferAttribute,
  type InstancedBufferGeometry,
  type Mesh,
  MeshStandardNodeMaterial,
} from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import { createInstancePools, type PoolSpec } from '../src/internal/scene/instance-pools.ts';
import { createMultiDraw, mergeParts } from '../src/internal/scene/multi-draw.ts';
import { mergeUpdateRange } from '../src/internal/scene/stable-prefix.ts';
import { treeBlocksOf } from '../src/internal/trees/blocks.ts';
import { makeTreePools, writeTreePool } from '../src/internal/trees/pools.ts';

const attrs = (vertices: number, tag: number) => ({
  position: new BufferAttribute(new Float32Array(vertices * 3).fill(tag), 3),
});
const idx = (...v: number[]) => new BufferAttribute(new Uint16Array(v), 1);

interface Draws {
  sanpoDraws: Uint32Array;
  sanpoDrawCount: number;
}
/** 구간 목록 = [색인 수, 인스턴스 수, 첫 색인, 정점 시작, 첫 인스턴스][]. */
function drawsOf(m: Mesh | undefined): number[][] {
  const d = m as unknown as Draws;
  return Array.from({ length: d.sanpoDrawCount }, (_, i) => Array.from(d.sanpoDraws.subarray(i * 5, i * 5 + 5)));
}

describe('mergeParts', () => {
  it('concatenates vertices once per shared attribute set and keeps index values with a base vertex', () => {
    const shared = attrs(4, 1);
    const m = mergeParts([
      { attributes: shared, index: idx(0, 1, 2, 0, 2, 3) },
      { attributes: shared, index: idx(0, 1, 2) }, // 같은 정점의 LOD1
      { attributes: attrs(3, 2), index: idx(2, 1, 0) },
    ]);
    expect(m.attributes.position?.count).toBe(7);
    expect(m.parts).toEqual([
      { firstIndex: 0, indexCount: 6, baseVertex: 0 },
      { firstIndex: 6, indexCount: 3, baseVertex: 0 },
      { firstIndex: 9, indexCount: 3, baseVertex: 4 },
    ]);
    expect(Array.from(m.index.array)).toEqual([0, 1, 2, 0, 2, 3, 0, 1, 2, 2, 1, 0]);
    expect(m.index.array).toBeInstanceOf(Uint16Array);
    expect(m.attributes.position?.getX(4)).toBe(2);
  });

  it('widens the index when one part needs 32 bits and rejects different layouts', () => {
    const wide = { attributes: attrs(3, 0), index: new BufferAttribute(new Uint32Array([0, 1, 70000]), 1) };
    const m = mergeParts([{ attributes: attrs(3, 0), index: idx(0, 1, 2) }, wide]);
    expect(Array.from(m.index.array)).toEqual([0, 1, 2, 0, 1, 70000]);
    const bad = { position: new BufferAttribute(new Float32Array(8), 4) };
    expect(() =>
      mergeParts([
        { attributes: attrs(3, 0), index: idx(0) },
        { attributes: bad, index: idx(0) },
      ]),
    ).toThrow(/layout/);
    expect(() =>
      mergeParts([
        { attributes: attrs(3, 0), index: idx(0) },
        { attributes: {}, index: idx(0) },
      ]),
    ).toThrow(/missing/);
  });
});

describe('createMultiDraw', () => {
  it('lists only non-empty ranges and hides the mesh when nothing is drawn', () => {
    const merged = mergeParts([
      { attributes: attrs(3, 0), index: idx(0, 1, 2) },
      { attributes: attrs(3, 1), index: idx(0, 2, 1) },
    ]);
    const d = createMultiDraw({
      name: 'x',
      material: new MeshStandardNodeMaterial(),
      merged,
      instanced: { _i: new InstancedBufferAttribute(new Float32Array(40), 4) },
      maxDraws: 2,
      castShadow: true,
      receiveShadow: false,
    });
    expect(d.mesh.visible).toBe(false);
    d.begin();
    for (const [i, p] of merged.parts.entries()) d.add(p, i * 4, 3);
    d.end();
    expect(drawsOf(d.mesh)).toEqual([[3, 4, 3, 3, 3]]);
    expect((d.mesh.geometry as InstancedBufferGeometry).instanceCount).toBe(4);
    expect(d.mesh.visible).toBe(true);
    d.begin();
    d.end();
    expect(d.mesh.visible).toBe(false);
  });
});

describe('createInstancePools', () => {
  const specs = (): PoolSpec[] =>
    [4, 2, 3].map((cap, i) => ({
      name: `p${i}`,
      attributes: attrs(3, i),
      index: idx(0, 1, 2),
      cap,
      castShadow: i !== 1,
    }));
  const build = (merged: boolean) =>
    createInstancePools({
      name: 'crowd',
      specs: specs(),
      instanced: ['_a', '_b'],
      material: new MeshStandardNodeMaterial(),
      merged,
    });
  const fill = (p: ReturnType<typeof build>, counts: number[]) => {
    for (const [i, n] of counts.entries()) {
      const pool = p.pools[i];
      if (!pool) throw new Error('pool');
      pool.n = n;
      for (const [k, d] of pool.data.entries()) d.fill(i * 10 + k + 1, 0, n * 4);
    }
    return p.flush();
  };

  it('merged pools draw the same instances with two meshes and one tight upload per attribute', () => {
    const p = build(true);
    expect(p.meshes.map((m) => [m.name, m.castShadow])).toEqual([
      ['crowd/near', true],
      ['crowd/far', false],
    ]);
    expect(fill(p, [2, 1, 3])).toBe(3);
    expect(drawsOf(p.meshes[0])).toEqual([
      [3, 2, 0, 0, 0],
      [3, 3, 6, 6, 3],
    ]);
    expect(drawsOf(p.meshes[1])).toEqual([[3, 1, 3, 3, 2]]);
    const a = p.meshes[0]?.geometry.getAttribute('_a') as InstancedBufferAttribute;
    expect(p.meshes[1]?.geometry.getAttribute('_a')).toBe(a);
    expect(Array.from({ length: 6 }, (_, i) => a.getX(i))).toEqual([1, 1, 11, 21, 21, 21]);
    expect(a.updateRanges).toEqual([{ start: 0, count: 24 }]);
    // 빈 풀은 구간을 만들지 않고 뒤 풀이 앞으로 당겨진다.
    expect(fill(p, [0, 0, 1])).toBe(1);
    expect(drawsOf(p.meshes[0])).toEqual([[3, 1, 6, 6, 0]]);
    expect(p.meshes[1]?.visible).toBe(false);
  });

  it('separate pools (WebGL2, ?batch=0) keep one mesh per pool without the draw list', () => {
    const p = build(false);
    expect(fill(p, [2, 0, 3])).toBe(2);
    expect(p.meshes.map((m) => [m.name, m.visible, (m.geometry as InstancedBufferGeometry).instanceCount])).toEqual([
      ['p0', true, 2],
      ['p1', false, 0],
      ['p2', true, 3],
    ]);
    expect(p.meshes.every((m) => (m as unknown as Partial<Draws>).sanpoDraws === undefined)).toBe(true);
  });
});

describe('merged tree pools', () => {
  const geo = (tag: number): BufferGeometry => {
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(new Float32Array(9).fill(tag), 3));
    g.setAttribute('normal', new BufferAttribute(new Float32Array(9), 3));
    g.setAttribute('uv', new BufferAttribute(new Float32Array(6), 2));
    g.setIndex(idx(0, 1, 2));
    return g;
  };

  it('writes each species into its own region and uploads only that region', () => {
    const [bark, leaf] = [new MeshStandardNodeMaterial(), new MeshStandardNodeMaterial()];
    bark.name = 'tree_bark';
    leaf.name = 'tree_leaf';
    const specs = [0, 1].map((i) => ({ name: `s${i}`, bark: geo(i), leaf: geo(i + 10) }));
    const { pools, meshes } = makeTreePools('trees/lod0', 8, specs, { bark, leaf }, true, true);
    expect(meshes.map((m) => m.name)).toEqual(['trees/lod0/tree_bark', 'trees/lod0/tree_leaf']);
    const rec = (x: number, species: number) => ({ species, seed: 0, x, y: 0, z: 10, height: 8, crownR: 3 });
    const recs = parseTrees(writeTrees([rec(10, 1), rec(12, 1), rec(14, 2)]));
    if (!recs.ok) throw new Error('trees');
    const b = treeBlocksOf({ x: 0, y: 0, z: 0 }, recs.value)[0];
    const [s1, s2] = [b?.species.get(1), b?.species.get(2)];
    const [p0, p1] = pools;
    if (!b || !s1 || !s2 || !p0 || !p1) throw new Error('setup');
    const o = { x: 0, y: 0, z: 0 };
    writeTreePool(p1, [{ s: s2, b }], o);
    writeTreePool(p0, [{ s: s1, b }], o);
    expect([p0.base, p1.base]).toEqual([0, 8]);
    expect(p0.ipos).toBe(p1.ipos);
    expect([p0.ipos.getX(0), p0.ipos.getX(1), p0.ipos.getX(8)].map(Math.round)).toEqual([10, 12, 14]);
    expect([...p0.ipos.updateRanges].sort((x, y) => x.start - y.start)).toEqual([
      { start: 0, count: 8 },
      { start: 32, count: 4 },
    ]);
    for (const m of meshes)
      expect(drawsOf(m)).toEqual([
        [3, 2, 0, 0, 0],
        [3, 1, 3, 3, 8],
      ]);
    p0.setCount(0);
    expect(drawsOf(meshes[0])).toEqual([[3, 1, 3, 3, 8]]);
  });

  it('merges pending ranges only inside the region', () => {
    const a = new InstancedBufferAttribute(new Float32Array(64), 4);
    mergeUpdateRange(a, 0, 8, [0, 32]);
    mergeUpdateRange(a, 40, 4, [32, 64]);
    mergeUpdateRange(a, 16, 4, [0, 32]);
    expect([...a.updateRanges].sort((x, y) => x.start - y.start)).toEqual([
      { start: 0, count: 20 },
      { start: 40, count: 4 },
    ]);
  });
});
