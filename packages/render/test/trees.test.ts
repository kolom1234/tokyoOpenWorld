// M05-T04 나무 렌더: 계절 표(07 §8 날짜), LOD 띠 히스테리시스, 블록 조각(셀 로컬·yaw·수종), 풀 채우기(렌더 원점 평행이동·용량 절단).
import { packCellKey } from '@sanpo/core';
import { parseTrees, TREE_SPECIES, writeTrees } from '@sanpo/tile-format';
import { BufferAttribute, BufferGeometry, MeshStandardNodeMaterial } from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import { stablePartPrefix } from '../src/internal/scene/stable-prefix.ts';
import { TREE_EDGES, treeBandOf, treeBlocksOf } from '../src/internal/trees/blocks.ts';
import { createTreeField } from '../src/internal/trees/field.ts';
import { impostorQuad, makeTreePool, writeTreePool } from '../src/internal/trees/pools.ts';
import { seasonTable } from '../src/internal/trees/season.ts';

const at = (day: number, species: number) => Array.from(seasonTable(day).subarray(species * 4, species * 4 + 4));
const day = (m: number, d: number) => Math.floor((Date.UTC(2026, m - 1, d) - Date.UTC(2026, 0, 1)) / 86_400_000) + 1;

describe('seasonTable', () => {
  it('turns ginkgo yellow from mid November and bare in winter', () => {
    const summer = at(day(7, 15), TREE_SPECIES.ginkgo);
    const autumn = at(day(11, 25), TREE_SPECIES.ginkgo);
    expect(summer[3]).toBe(1);
    expect(autumn[0] as number).toBeGreaterThan((summer[0] as number) * 2); // 노랑 = 빨강 성분 ↑
    expect(at(day(1, 15), TREE_SPECIES.ginkgo)[3]).toBe(0);
  });

  it('blooms cherries pink around early April and keeps evergreens dense', () => {
    const bloom = at(day(4, 2), TREE_SPECIES.cherry);
    expect(bloom[0] as number).toBeGreaterThan(bloom[1] as number);
    expect(bloom[3] as number).toBeGreaterThan(0.8);
    for (const d of [day(1, 10), day(4, 2), day(8, 1), day(11, 20)]) {
      expect(at(d, TREE_SPECIES.camphor)[3]).toBe(1);
      expect(at(d, TREE_SPECIES.pine)[3]).toBe(1);
    }
    expect(at(day(11, 15), TREE_SPECIES.zelkova)[0] as number).toBeGreaterThan(
      at(day(7, 1), TREE_SPECIES.zelkova)[0] as number,
    );
  });
});

describe('treeBandOf', () => {
  it('maps distance to detail/simple/impostor with a 3 m hysteresis', () => {
    expect(TREE_EDGES).toEqual([30, 60, 2000]);
    expect(treeBandOf(10, TREE_EDGES, -1)).toBe(0);
    expect(treeBandOf(50, TREE_EDGES, -1)).toBe(1);
    expect(treeBandOf(500, TREE_EDGES, -1)).toBe(2);
    expect(treeBandOf(2500, TREE_EDGES, 2)).toBe(-1);
    expect(treeBandOf(31, TREE_EDGES, 0)).toBe(0);
    expect(treeBandOf(28, TREE_EDGES, 1)).toBe(1);
  });
});

const batch = (pts: [number, number, number][]) => {
  const bytes = writeTrees(
    pts.map(([x, z, s], i) => ({ species: s, seed: i * 40, x, y: 10, z, height: 12, crownR: 4 })),
  );
  const n = new DataView(bytes.buffer).getUint32(0, true);
  return { count: n, records: bytes.slice(4).buffer };
};

describe('tree blocks and pools', () => {
  it('splits records into 64 m blocks per species with yaw from the seed', () => {
    const b = treeBlocksOf(
      { x: 256, y: 0, z: 0 },
      batch([
        [10, 10, 1],
        [20, 12, 1],
        [200, 200, 2],
        [5, 5, 99],
      ]),
    );
    expect(b).toHaveLength(2);
    const near = b.find((x) => x.min[0] === 0);
    expect(near?.species.get(1)?.n).toBe(2);
    expect(near?.species.get(1)?.ipos[3]).toBeCloseTo(0, 6);
    expect(near?.species.get(1)?.ipos[7]).toBeCloseTo((40 / 256) * 2 * Math.PI, 6);
    expect(near?.max[1]).toBe(22);
  });

  it('writes instances relative to the render origin and truncates at capacity', () => {
    const base = new BufferGeometry();
    base.setAttribute('position', new BufferAttribute(new Float32Array(9), 3));
    base.setAttribute('normal', new BufferAttribute(new Float32Array(9), 3));
    base.setAttribute('uv', new BufferAttribute(new Float32Array(6), 2));
    const pool = makeTreePool(
      't',
      2,
      [
        { base, material: new MeshStandardNodeMaterial() },
        { base: impostorQuad(), material: new MeshStandardNodeMaterial() },
      ],
      true,
    );
    const blocks = treeBlocksOf(
      { x: 256, y: 0, z: 0 },
      batch([
        [10, 10, 1],
        [20, 12, 1],
        [30, 14, 1],
      ]),
    );
    const s = blocks[0]?.species.get(1);
    if (!s || !blocks[0]) throw new Error('slice');
    expect(writeTreePool(pool, [{ s, b: blocks[0] }], { x: 0, y: 0, z: 0 })).toBe(1);
    expect(pool.geos.map((g) => g.instanceCount)).toEqual([2, 2]);
    expect((pool.ipos.array as Float32Array)[0]).toBeCloseTo(266, 5);
    expect(pool.geos[0]?.getAttribute('_ipos')).toBe(pool.geos[1]?.getAttribute('_ipos'));
  });

  it('rewrites and uploads only after the unchanged leading slices (stable prefix, ADR-0117)', () => {
    const base = new BufferGeometry();
    base.setAttribute('position', new BufferAttribute(new Float32Array(9), 3));
    base.setAttribute('normal', new BufferAttribute(new Float32Array(9), 3));
    base.setAttribute('uv', new BufferAttribute(new Float32Array(6), 2));
    const pool = makeTreePool('t', 16, [{ base, material: new MeshStandardNodeMaterial() }], false);
    const blocks = treeBlocksOf(
      { x: 0, y: 0, z: 0 },
      batch([
        [10, 10, 1],
        [12, 10, 1],
        [100, 10, 1],
        [200, 10, 1],
      ]),
    );
    const [a, b, c] = blocks.map((x) => ({ s: x.species.get(1), b: x }));
    if (!a?.s || !b?.s || !c?.s) throw new Error('slices');
    const o = { x: 0, y: 0, z: 0 };
    const first = [a, b].map((p) => ({ s: p.s as NonNullable<typeof p.s>, b: p.b }));
    writeTreePool(pool, first, o);
    // 아직 안 올라간 채움이 있으면 다음 부분 채움은 그 범위와 합친다(숨김·로딩 중 두 번 채우면 앞 범위가 사라져 나무가 빠졌다).
    expect(pool.ipos.updateRanges).toEqual([{ start: 0, count: (a.s.n + b.s.n) * 4 }]);
    pool.ipos.clearUpdateRanges(); // three가 올린 뒤 비운다
    const written = { slices: first.map((p) => p.s), origin: o };
    const ipos = pool.ipos.array as Float32Array;
    ipos[0] = -1; // 앞 조각(a)이 다시 쓰이면 지워진다
    const next = [a, c].map((p) => ({ s: p.s as NonNullable<typeof p.s>, b: p.b }));
    const from = stablePartPrefix(
      written,
      next.map((p) => p.s),
      o,
    );
    expect(from).toBe(1);
    writeTreePool(pool, next, o, from);
    expect(ipos[0]).toBe(-1);
    expect(pool.ipos.updateRanges).toEqual([{ start: a.s.n * 4, count: c.s.n * 4 }]);
    expect(pool.geos[0]?.instanceCount).toBe(a.s.n + c.s.n);
    writeTreePool(pool, [...next, ...next.slice(1)], o, 2); // 올리기 전에 한 번 더: 대기 범위 [a, a+c)와 합쳐야 한다
    expect(pool.ipos.updateRanges).toEqual([{ start: a.s.n * 4, count: 2 * c.s.n * 4 }]);
    expect(
      stablePartPrefix(
        written,
        next.map((p) => p.s),
        { x: 256, y: 0, z: 0 },
      ),
    ).toBe(0); // 원점이 바뀌면 처음부터
    expect(
      stablePartPrefix(
        undefined,
        next.map((p) => p.s),
        o,
      ),
    ).toBe(0);
  });

  it('refills pools after the compile priming is restored (static camera)', () => {
    const geo = () => {
      const g = new BufferGeometry();
      g.setAttribute('position', new BufferAttribute(new Float32Array(9), 3));
      g.setAttribute('normal', new BufferAttribute(new Float32Array(9), 3));
      g.setAttribute('uv', new BufferAttribute(new Float32Array(6), 2));
      return g;
    };
    const parts = new Map<string, BufferGeometry>();
    for (const lod of [0, 1]) for (const part of ['bark', 'leaf']) parts.set(`1:${lod}:${part}`, geo());
    const mat = new MeshStandardNodeMaterial();
    const f = createTreeField();
    f.addCell(
      packCellKey(0, 0, 0),
      { x: 0, y: 0, z: 0 },
      batch([
        [10, 10, 1],
        [20, 12, 1],
      ]),
    );
    const cam = { x: 10, y: 12, z: 10 };
    f.update(cam, { x: 0, y: 0, z: 0 }, false);
    f.attach(
      { manifest: {} as never, parts, leaves: {} as never, impostor: {} as never },
      { bark: mat, leaf: mat, impostor: mat },
    );
    const restore = f.primeForCompile();
    f.update(cam, { x: 0, y: 0, z: 0 }, false);
    expect(f.stats().visible).toBe(2);
    restore();
    f.update(cam, { x: 0, y: 0, z: 0 }, false);
    expect(f.stats()).toMatchObject({ visible: 2, ready: true });
    f.dispose();
  });

  it('remembers cells before assets arrive and reports stats', () => {
    const f = createTreeField();
    f.addCell(packCellKey(0, 0, 0), { x: 0, y: 0, z: 0 }, batch([[10, 10, 1]]));
    expect(f.update({ x: 0, y: 2, z: 0 }, { x: 0, y: 0, z: 0 }, false)).toBe(false);
    expect(f.stats()).toMatchObject({ instances: 1, visible: 0, ready: false });
    f.dispose();
  });
});

describe('L1 far trees (M12-T07)', () => {
  const batchOf = (trees: { x: number; z: number }[]) => {
    const r = parseTrees(
      writeTrees(
        trees.map((t, i) => ({ species: TREE_SPECIES.zelkova, seed: i, x: t.x, y: 30, z: t.z, height: 10, crownR: 3 })),
      ),
    );
    if (!r.ok) throw new Error('trees');
    return r.value;
  };

  it('hides L1 blocks where the L0 cell has its own trees, and shows them again when it leaves', () => {
    const f = createTreeField();
    // L1 (0, 0): 나무 하나는 L0 (0, 0) 자리(10, 10), 하나는 L0 (2, 1) 자리(600, 300).
    f.addCell(
      packCellKey(1, 0, 0),
      { x: 0, y: 0, z: 0 },
      batchOf([
        { x: 10, z: 10 },
        { x: 600, z: 300 },
      ]),
    );
    expect(f.stats().instances).toBe(2);
    f.addCell(
      packCellKey(0, 0, 0),
      { x: 0, y: 0, z: 0 },
      batchOf([
        { x: 12, z: 11 },
        { x: 40, z: 40 },
      ]),
    );
    expect(f.stats().instances).toBe(3); // L0 2 + L1 남은 1
    f.removeCell(packCellKey(0, 0, 0));
    expect(f.stats().instances).toBe(2);
  });
});
