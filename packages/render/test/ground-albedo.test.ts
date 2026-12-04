// 지면 알베도 보정(ADR-0116): 레이어 평균(선형) → 그룹 목표 배율(범위 0.2–5), 목표 없는 그룹(벽 재질) = 1. 값은 2026-12 매니페스트 실측 평균.
import { describe, expect, it } from 'vitest';
import { GROUND_TARGET, groundScaleOf, linearLuma } from '../src/internal/materials/ground-albedo.ts';

const srgb = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const lin = (r: number, g: number, b: number) => [srgb(r), srgb(g), srgb(b)];

describe('ground albedo calibration', () => {
  it('brings terrain layers to the measured target luminance', () => {
    const cases: [string, number[]][] = [
      ['asphalt', lin(0.17, 0.17, 0.16)], // asphalt_fine 0.024 → ×4.2
      ['sidewalk', lin(0.63, 0.6, 0.55)], // sidewalk_interlock 0.33
      ['concrete', lin(0.72, 0.72, 0.72)], // concrete_smooth 0.48
      ['gravel', lin(0.85, 0.84, 0.81)], // gravel_fine 0.68
      ['grass', lin(0.38, 0.43, 0.19)],
    ];
    for (const [group, avg] of cases) {
      const k = groundScaleOf(avg, group);
      expect(linearLuma(avg) * k).toBeCloseTo(GROUND_TARGET[group] as number, 6);
    }
    expect(groundScaleOf(lin(0.85, 0.84, 0.81), 'gravel')).toBeLessThan(0.3);
  });

  it('leaves facade groups and degenerate averages alone and clamps the scale', () => {
    expect(groundScaleOf(lin(0.97, 0.97, 0.97), 'tile')).toBe(1);
    expect(groundScaleOf(lin(0.58, 0.59, 0.6), 'metal')).toBe(1);
    expect(groundScaleOf([0, 0, 0], 'asphalt')).toBe(1);
    expect(groundScaleOf([0.001, 0.001, 0.001], 'asphalt')).toBe(5);
    expect(groundScaleOf([1, 1, 1], 'soil')).toBe(0.2);
  });
});
