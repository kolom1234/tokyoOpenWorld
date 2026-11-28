// 파사드 벽 재질 표(M12-T06·T09): 그룹 범위 대체(옛 manifest에 새 그룹 없음 → 예전 그룹 범위)·클래스 표 형태.
import { describe, expect, it } from 'vitest';
import {
  FACADE_WALL_CHOICES,
  facadeLayerIndex,
  facadeWallGroup,
  MATERIAL_GROUP_FALLBACK,
  materialGroupRange,
} from '../src/index.ts';

describe('materialGroupRange', () => {
  const oldGroups = { concrete: [7, 8, 9, 10], tile: [11, 12] };
  it('reads [start, count] and falls back for groups an old manifest lacks', () => {
    expect(materialGroupRange(oldGroups, 'tile')).toEqual([11, 2]);
    expect(materialGroupRange(oldGroups, 'stone')).toEqual([7, 4]);
    expect(materialGroupRange({ ...oldGroups, stone: [46, 47, 48] }, 'stone')).toEqual([46, 3]);
    expect(materialGroupRange(oldGroups, 'nope')).toEqual([0, 1]);
  });
  it('keeps old-world layer picks when the class table names a new group', () => {
    for (let tint = 0; tint < 64; tint++) {
      expect(facadeLayerIndex(materialGroupRange(oldGroups, 'stone'), tint)).toBe(facadeLayerIndex([7, 4], tint));
    }
  });
});

describe('facadeLayerIndex layerSeed (M12-T09)', () => {
  // 맨션(1) = tile·tile·plaster·concrete. tile 11층(인덱스 11..21).
  const tileLayers = (seed: number) => {
    const used = new Set<number>();
    for (let t = 0; t < 256; t++) if (facadeWallGroup(1, t) === 'tile') used.add(facadeLayerIndex([11, 11], t, seed));
    return used;
  };
  it('seed 0 ties the layer to the group slot (old formula: mansions only reach the first half of the tiles)', () => {
    expect(Math.max(...tileLayers(0))).toBeLessThan(11 + 6);
  });
  it('a layerSeed decorrelates the layer from the group hash', () => {
    expect(tileLayers(4099).size).toBeGreaterThanOrEqual(10);
  });
});

describe('FACADE_WALL_CHOICES', () => {
  it('has 4 slots for each of the 6 classes and every fallback target is a known group', () => {
    expect(FACADE_WALL_CHOICES).toHaveLength(6);
    for (const c of FACADE_WALL_CHOICES) expect(c).toHaveLength(4);
    const named = new Set(FACADE_WALL_CHOICES.flat());
    for (const [g, fb] of Object.entries(MATERIAL_GROUP_FALLBACK)) {
      expect(named.has(g)).toBe(true);
      expect(named.has(fb)).toBe(true);
    }
  });
});
