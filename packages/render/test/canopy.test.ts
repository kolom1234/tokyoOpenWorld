// 수관 아래 지면 그늘(ADR-0118): 덮임 격자 = 수관 원 넓이 ÷ 칸 넓이를 쌍선형으로 4칸에 나눔, 가장자리 줄 제외, 셀 변경·창 이동 때만 다시 칠함.
import { describe, expect, it } from 'vitest';
import { type CanopySource, createCanopyLayer, splatCanopy } from '../src/internal/materials/canopy.ts';

describe('canopy coverage', () => {
  it('puts a crown at a cell centre wholly in that cell and conserves area between cells', () => {
    const out = new Float32Array(16 * 16);
    // 칸 (5, 7)의 중심 = (5.5·8, 7.5·8).
    splatCanopy(out, 16, 8, 0, 0, [{ x: 44, z: 60, r: 4 }]);
    const a = (Math.PI * 16) / 64;
    expect(out[7 * 16 + 5]).toBeCloseTo(a, 6);
    expect(out.reduce((s, v) => s + v, 0)).toBeCloseTo(a, 6);
    // 칸 경계(가로 반 칸 어긋남) → 두 칸에 반씩, 합은 같다.
    splatCanopy(out, 16, 8, 0, 0, [{ x: 48, z: 60, r: 4 }]);
    expect(out[7 * 16 + 5]).toBeCloseTo(a / 2, 6);
    expect(out[7 * 16 + 6]).toBeCloseTo(a / 2, 6);
  });

  it('skips crowns on the border rows so clamp-to-edge sampling never smears outside the window', () => {
    const out = new Float32Array(16 * 16);
    splatCanopy(out, 16, 8, 0, 0, [
      { x: 4, z: 60, r: 4 },
      { x: 124, z: 60, r: 4 },
    ]);
    expect(out.every((v) => v === 0)).toBe(true);
  });

  it('repaints only when the tree cells change or the camera leaves the window, spreading work over calls', () => {
    let reads = 0;
    const slice = { ox: 10, oz: 10, n: 1, ipos: new Float32Array([0, 0, 0, 0]), iext: new Float32Array([10, 0, 1, 0]) };
    const src = {
      version: 0,
      *canopySlices() {
        reads++;
        yield slice;
        yield slice;
      },
    } satisfies CanopySource;
    const layer = createCanopyLayer(src);
    expect(layer.update(0, 0, [0.6, 0.6], 1e9, 0)).toBe(true);
    expect(layer.update(100, -200, [0.6, 0.6], 1e9, 10)).toBe(false);
    src.version++;
    expect(layer.update(100, -200, [0.6, 0.6], 1e9, 500)).toBe(false); // 최소 간격(1 s) 안 — 비행 중 셀 들고 남마다 다시 하지 않는다
    expect(layer.update(100, -200, [0.6, 0.6], 1e9, 1200)).toBe(true);
    // 예산 0 → 한 호출에 조각 하나만, 다 읽고 나서 행 묶음으로 나눠 올린다 → 여러 번 불러야 끝난다.
    let calls = 0;
    let done = false;
    while (!done && calls < 100) {
      done = layer.update(5000, 0, [0.6, 0.6], 0, 1300); // 창 이동은 간격과 무관
      calls++;
    }
    expect(done).toBe(true);
    expect(calls).toBeGreaterThan(2);
    expect(reads).toBe(3);
  });
});
