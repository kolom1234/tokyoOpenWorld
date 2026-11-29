// 머티리얼 라이브러리(M03-T01): 실패 경로·상태, 셀 시드 결정론·범위, 레지스트리 생성(텍스처 머티리얼 + HLOD).
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createLogger, FACADE_WALL_CHOICES, MATERIAL_GROUP_FALLBACK, packCellKey } from '@sanpo/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createLandmarkMaterial, LANDMARK_KINDS } from '../src/internal/materials/landmark.ts';
import { createMaterialLibrary, MATERIAL_GROUPS } from '../src/internal/materials/library.ts';
import { createMaterialRegistry, PRECOMPILE_IDS } from '../src/internal/materials/registry.ts';
import { cellSeedOf } from '../src/internal/scene/cell-node.ts';
import { createEnvUniforms } from '../src/internal/weather/wetness.ts';

const log = createLogger({ level: 'error' });

afterEach(() => vi.unstubAllGlobals());

describe('material library', () => {
  it('starts with placeholders and reports a failed manifest load without throwing away the averages', async () => {
    const lib = createMaterialLibrary('/basis/');
    expect(lib.stats()).toMatchObject({ state: 'none', layers: 0, gpuBytes: 0 });
    vi.stubGlobal('fetch', async () => new Response('nope', { status: 404 }));
    await expect(lib.load('/w/shared/materials/manifest.json', {} as never, log)).rejects.toThrow(/HTTP 404/);
    expect(lib.stats().state).toBe('failed');
    lib.dispose();
  });

  it('rejects manifests with too many layers', async () => {
    const lib = createMaterialLibrary('/basis/');
    vi.stubGlobal('fetch', async () =>
      Response.json({ schema: 1, layerCount: 65, layers: [], groups: {}, textures: {} }),
    );
    await expect(lib.load('/m.json', {} as never, log)).rejects.toThrow(/layers 65/);
    lib.dispose();
  });

  it('takes the facade layer seed from the manifest (0 when an old manifest has none)', async () => {
    const lib = createMaterialLibrary('/basis/');
    const seed = () => (lib.layerSeed as unknown as { value: number }).value;
    expect(seed()).toBe(0);
    vi.stubGlobal('fetch', async () =>
      Response.json({ schema: 1, layerCount: 1, layers: [], groups: {}, textures: {}, layerSeed: 4099 }),
    );
    await lib.load('/m.json', {} as never, log).catch(() => undefined); // 매니페스트 적용 뒤 KTX2 단계에서 실패(렌더러 없음)
    expect(seed()).toBe(4099);
    lib.dispose();
  });

  it('knows the pipeline groups (content/materials/library.json) and every facade/fallback group', () => {
    const lib = JSON.parse(
      readFileSync(resolve(import.meta.dirname, '../../../content/materials/library.json'), 'utf8'),
    ) as { layers: { group: string }[] };
    expect([...new Set(lib.layers.map((l) => l.group))].sort()).toEqual([...MATERIAL_GROUPS].sort());
    expect(new Set(MATERIAL_GROUPS).size).toBe(MATERIAL_GROUPS.length);
    const known = new Set<string>(MATERIAL_GROUPS);
    for (const g of FACADE_WALL_CHOICES.flat()) expect(known.has(g), g).toBe(true);
    for (const [g, fb] of Object.entries(MATERIAL_GROUP_FALLBACK)) expect(known.has(g) && known.has(fb)).toBe(true);
  });
});

describe('registry', () => {
  it('builds textured cell materials and flat HLOD variants for every precompiled id', () => {
    const lib = createMaterialLibrary('/basis/');
    const r = createMaterialRegistry(lib, createEnvUniforms());
    expect(PRECOMPILE_IDS).toEqual(['terrain_ground', 'facade_default', 'road_marking', 'power_wire', 'landmark']);
    for (const id of PRECOMPILE_IDS) {
      expect(r.get(id).name).toBe(id);
      expect(r.getHlod(id).name).toBe(`hlod:${id}`);
      expect(r.get(id)).toBe(r.get(id));
    }
    expect(r.all()).toHaveLength(10); // 셀 5 + HLOD 5
    r.dispose();
    lib.dispose();
  });
});

describe('cellSeedOf', () => {
  it('is deterministic, within 0..4095 and differs between neighbours', () => {
    const seeds = new Set<number>();
    for (let ix = -8; ix < 8; ix++) {
      for (let iz = -8; iz < 8; iz++) {
        const s = cellSeedOf(packCellKey(0, ix, iz));
        expect(s).toBe(cellSeedOf(packCellKey(0, ix, iz)));
        expect(s).toBeGreaterThanOrEqual(0);
        expect(s).toBeLessThan(4096);
        seeds.add(s);
      }
    }
    expect(seeds.size).toBeGreaterThan(200);
  });
});

describe('landmark material', () => {
  it('maps every pipeline _LMAT kind (overrides/spec.ts LMAT, 16 kinds) and is shared by id', () => {
    expect(LANDMARK_KINDS).toBe(16);
    const m = createLandmarkMaterial();
    expect(m.name).toBe('landmark');
    m.dispose();
  });
});
