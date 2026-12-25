// 셀 정적 메시 배치(렌더 CPU 3차, ADR-0122): 구간 할당기(재사용·병합), 페이지 복사·색인 오프셋·행렬, 새 페이지·빈 페이지 정리, 부팅 대기, cell-node 연결.
import { packCellKey } from '@sanpo/core';
import { type BufferAttribute, Group, Matrix4, Vector3 } from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import { createMaterialLibrary } from '../src/internal/materials/library.ts';
import { createMaterialRegistry } from '../src/internal/materials/registry.ts';
import { layoutKey } from '../src/internal/scene/batch-layout.ts';
import { type BatchKind, batchKindOf, batchKinds, createCellBatches } from '../src/internal/scene/cell-batch.ts';
import { buildGeometry, createCellNode, disposeCellNode, placeCellNode } from '../src/internal/scene/cell-node.ts';
import { createRangeAllocator } from '../src/internal/scene/range-alloc.ts';
import type { LayerRoot } from '../src/internal/scene/scene-graph.ts';
import { createEnvUniforms } from '../src/internal/weather/wetness.ts';

describe('range allocator', () => {
  it('reuses freed ranges first-fit and merges neighbours on free', () => {
    const a = createRangeAllocator(100);
    expect([a.alloc(30), a.alloc(30), a.alloc(30)]).toEqual([0, 30, 60]);
    expect(a.alloc(20)).toBe(-1);
    a.free(30, 30);
    expect(a.alloc(10)).toBe(30); // 빈 가운데 자리 재사용
    a.free(30, 10);
    a.free(0, 30); // 앞 + 가운데 병합 → 0..60
    expect(a.largestFree).toBe(60);
    expect(a.alloc(60)).toBe(0);
    expect(a.used).toBe(90);
  });

  it('rounds to the alignment and rejects double frees', () => {
    const a = createRangeAllocator(256, 64);
    expect(a.alloc(1)).toBe(0);
    expect(a.alloc(65)).toBe(64);
    expect(a.used).toBe(192);
    a.free(64, 65);
    expect(() => a.free(64, 65)).toThrow();
    expect(a.alloc(0)).toBe(-1);
  });
});

/** 디코더 규약 L0 지면 프리미티브(정점 n개, 색인 = 0..n−1 반복). */
function groundPrim(n: number, sky = true) {
  const pos = new Float32Array(n * 3).map((_, i) => i);
  const nrm = new Int8Array(n * 3).map((_, i) => (i % 3 === 1 ? 127 : 0));
  return {
    materialId: 'terrain_ground',
    attributes: {
      POSITION: { array: pos, itemSize: 3, normalized: false },
      NORMAL: { array: nrm, itemSize: 3, normalized: true },
      _SURF: { array: new Uint8Array(n), itemSize: 1, normalized: false },
      ...(sky ? { _SKY: { array: new Uint8Array(n).fill(200), itemSize: 1, normalized: false } } : {}),
    },
    index: new Uint32Array(n * 2).map((_, i) => i % n),
    boundsLocal: { min: [0, 0, 0] as [number, number, number], max: [10, 1, 10] as [number, number, number] },
  };
}

function setup(size = { instances: 4, vertices: 1024, indices: 2048 }) {
  const reg = createMaterialRegistry(createMaterialLibrary('/basis/'), createEnvUniforms());
  const roots = Object.fromEntries(
    ['terrain', 'road', 'building', 'override', 'prop', 'vegetation', 'dynamic', 'light'].map((k) => [k, new Group()]),
  ) as Record<LayerRoot, Group>;
  const kinds = batchKinds(reg, roots).map((k): BatchKind => ({ ...k, size }));
  return { reg, roots, batches: createCellBatches(kinds) };
}

const O = { x: 0, y: 0, z: 0 };

describe('cell batches', () => {
  it('copies cells into one page with offset indices and a per-cell translation', () => {
    const { roots, batches } = setup();
    const a = batches.add('l0-ground', buildGeometry(groundPrim(100)), { x: 256, y: 0, z: 0 }, O);
    const b = batches.add(
      'l0-ground',
      buildGeometry(groundPrim(100)),
      { x: 0, y: 5, z: -256 },
      { x: 0, y: 0, z: -256 },
    );
    expect(a && b && a.page === b.page).toBe(true);
    expect(roots.terrain.children).toEqual([a?.page]);
    const page = a?.page;
    if (!a || !b || !page) throw new Error('unreachable');
    const index = page.geometry.index as BufferAttribute;
    expect(index.array[0]).toBe(0);
    expect(index.array[256]).toBe(128); // 두 번째 셀: 색인 시작 200 → 256, 정점 시작 100 → 128(64 맞춤)
    expect(page.geometry.getAttribute('_sky').getX(128)).toBe(200);
    // 3성분 Int8 법선은 페이지에서 4성분(three가 갱신마다 전체를 다시 늘리지 않게) — xyz는 그대로.
    const normal = page.geometry.getAttribute('normal') as BufferAttribute;
    expect([normal.itemSize, layoutKey(page.geometry) === page.layout]).toEqual([4, true]);
    expect([normal.getX(129), normal.getY(129), normal.getZ(129)]).toEqual([0, 1, 0]); // 정규화 127 → 1
    const m = new Matrix4();
    page.getMatrixAt(b.instanceId, m);
    expect(new Vector3().setFromMatrixPosition(m).toArray()).toEqual([0, 5, 0]); // originWF − renderOrigin
    expect(a.triangles).toBe(66);
  });

  it('reuses a freed slot, opens a new page when full and refuses cells larger than a page', () => {
    const { batches } = setup();
    const a = batches.add('l0-ground', buildGeometry(groundPrim(600)), O, O);
    const b = batches.add('l0-ground', buildGeometry(groundPrim(600)), O, O);
    expect(b?.page).not.toBe(a?.page); // 640 + 640 정점 > 1024 → 새 페이지
    if (!a) throw new Error('unreachable');
    batches.remove(a);
    const c = batches.add('l0-ground', buildGeometry(groundPrim(400)), O, O);
    expect(c?.page).toBe(a.page); // 빈 자리 재사용
    expect(batches.add('l0-ground', buildGeometry(groundPrim(2000)), O, O)).toBeNull();
    expect(
      batches.add('l0-marking', buildGeometry({ ...groundPrim(10), materialId: 'road_marking' }), O, O),
    ).not.toBeNull();
  });

  it('keeps pages per attribute layout and at most one empty page per kind', () => {
    const { batches } = setup();
    const withSky = batches.add('l0-ground', buildGeometry(groundPrim(10)), O, O);
    const g = buildGeometry(groundPrim(10, false));
    g.deleteAttribute('_sky'); // 옛 빌드처럼 형식이 다른 셀(가정) → 다른 페이지
    const noSky = batches.add('l0-ground', g, O, O);
    expect(layoutKey(g)).not.toBe(withSky?.page.layout);
    expect(noSky?.page).not.toBe(withSky?.page);
    if (!withSky || !noSky) throw new Error('unreachable');
    batches.remove(withSky);
    batches.remove(noSky);
    expect(batches.stats().pages).toBe(1);
    expect(batches.stats().instances).toBe(0);
  });

  it('hides cells added while staging until commit', () => {
    const { batches } = setup();
    batches.setStaging(true);
    const h = batches.add('l0-ground', buildGeometry(groundPrim(10)), O, O);
    if (!h) throw new Error('unreachable');
    expect(h.page.getVisibleAt(h.instanceId)).toBe(false);
    batches.commitStaged();
    expect(h.page.getVisibleAt(h.instanceId)).toBe(true);
    const later = batches.add('l0-ground', buildGeometry(groundPrim(10)), O, O);
    expect(later?.page.getVisibleAt(later.instanceId)).toBe(true);
  });

  it('maps L0 ground, decals, facades, landmarks and HLOD to kinds', () => {
    expect(batchKindOf('terrain', 'terrain_ground')).toBe('l0-ground');
    expect(batchKindOf('roads', 'terrain_ground')).toBe('l0-ground');
    expect(batchKindOf('decals', 'road_marking')).toBe('l0-marking');
    expect(batchKindOf('decals', 'power_wire')).toBe('l0-wire');
    expect(batchKindOf('buildings', 'facade_default')).toBe('l0-facade');
    expect(batchKindOf('overrides', 'landmark')).toBe('l0-landmark');
    expect(batchKindOf('hlod', 'facade_default')).toBe('hlod-facade');
    expect(batchKindOf('hlod', 'terrain_ground')).toBe('hlod-ground');
    expect(batchKindOf('buildings', 'landmark')).toBeUndefined(); // 규약 밖 조합 = 개별 메시
    expect(batchKindOf('hlod', 'landmark')).toBeUndefined();
  });
});

describe('cell node with batches', () => {
  it('batches ground, decals and facades, keeps other primitives as meshes, re-places and removes on dispose', () => {
    const { reg, roots, batches } = setup({ instances: 8, vertices: 4096, indices: 8192 });
    const facade = { ...groundPrim(30), materialId: 'facade_default' };
    const odd = { ...groundPrim(30), materialId: 'landmark' }; // buildings 슬롯의 랜드마크 = 규약 밖 → 메시
    const node = createCellNode(
      {
        key: packCellKey(0, 1, 2),
        id: 'L0_1_2',
        originWF: { x: 256, y: 0, z: 512 },
        meshes: {
          terrain: { primitives: [groundPrim(50)] },
          roads: { primitives: [groundPrim(40)] },
          decals: { primitives: [{ ...groundPrim(20), materialId: 'road_marking' }] },
          buildings: { primitives: [facade, odd] },
        },
      } as never,
      reg,
      roots,
      O,
      batches,
    );
    expect(node.batched.map((h) => h.kind)).toEqual(['l0-ground', 'l0-ground', 'l0-marking', 'l0-facade']);
    expect(node.batched[3]?.userData.roofTarget).toBe(true); // 지붕 사진 지도 대상(roofs.attach)
    expect(node.meshes.map((m) => m.name)).toEqual(['L0_1_2/buildings/landmark']);
    expect(node.groups.map((g) => g.name)).toEqual(['L0_1_2/buildings']); // 비어 있는 슬롯 그룹은 만들지 않는다
    expect(node.triangles).toBe(33 + 26 + 13 + 20 + 20); // 지형·도로·표시·파사드(배치) + 랜드마크(메시)
    placeCellNode(node, { x: 256, y: 0, z: 0 });
    const m = new Matrix4();
    const h = node.batched[0];
    if (!h) throw new Error('unreachable');
    h.page.getMatrixAt(h.instanceId, m);
    expect(new Vector3().setFromMatrixPosition(m).toArray()).toEqual([0, 0, 512]);
    disposeCellNode(node);
    expect(batches.stats().instances).toBe(0);
  });
});
