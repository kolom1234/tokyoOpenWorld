// 지붕 배열 층 띠 쓰기(M12-T11, ADR-0114 Amendment 3): 1024² BC1 + 밉 → 걸음 ≤ 128 KB(6걸음), 밉마다 블록 행을 빠짐없이 한 번씩,
// 띠 데이터 = 원본 밉의 이어진 구간(복사 없음), writeTexture 원점·크기 블록 정렬(작은 밉은 물리 4×4), 층 = z.
import type { WebGPURenderer } from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import { type MipLevel, planLayerWrite, STEP_BYTES, writeStep } from '../src/internal/roofs/layer-write.ts';

/** BC1(8 B/블록) 밉 사슬. */
function bc1Mips(size: number): MipLevel[] {
  const out: MipLevel[] = [];
  for (let w = size; w >= 1; w = Math.floor(w / 2)) {
    const blocks = Math.ceil(w / 4) ** 2;
    out.push({ data: new Uint8Array(blocks * 8).map((_, i) => i % 251), width: w, height: w });
  }
  return out;
}

describe('roof layer strip writes (M12-T11)', () => {
  it('splits a 1024² BC1 layer into six steps of at most 128 KB, covering every block row once', () => {
    const mips = bc1Mips(1024);
    const w = planLayerWrite(mips, 7);
    expect(w.slot).toBe(7);
    expect(w.next).toBe(0);
    expect(w.steps.length).toBe(6); // 밉 0 띠 4 + 밉 1 + 밉 2–10
    for (const step of w.steps) {
      expect(step.reduce((n, s) => n + s.data.byteLength, 0)).toBeLessThanOrEqual(STEP_BYTES);
    }
    const writes = w.steps.flat();
    for (const [l, m] of mips.entries()) {
      const strips = writes.filter((s) => s.mip === l);
      const bh = Math.ceil(m.height / 4);
      let y = 0;
      for (const s of strips) {
        expect(s.y).toBe(y);
        expect(s.data.buffer).toBe(m.data.buffer);
        expect(s.data.byteOffset).toBe(m.data.byteOffset + y * s.bytesPerRow);
        y += s.rows;
      }
      expect(y).toBe(bh);
    }
  });

  it('keeps a row larger than the budget as its own step', () => {
    const w = planLayerWrite([{ data: new Uint8Array(64 * 8 * 2), width: 256, height: 8 }], 0, 100);
    expect(w.steps.map((s) => s.map((x) => x.rows))).toEqual([[1], [1]]);
  });

  it('writes one step per call with block-aligned origins and sizes into the layer', () => {
    const calls: { mip: number; y: number; z: number; w: number; h: number; bytes: number; bpr: number }[] = [];
    const renderer = {
      backend: {
        device: {
          queue: {
            writeTexture(
              dst: { mipLevel: number; origin: { y: number; z: number } },
              data: Uint8Array,
              layout: { bytesPerRow: number },
              size: { width: number; height: number },
            ) {
              calls.push({
                mip: dst.mipLevel,
                y: dst.origin.y,
                z: dst.origin.z,
                w: size.width,
                h: size.height,
                bytes: data.byteLength,
                bpr: layout.bytesPerRow,
              });
            },
          },
        },
      },
    } as unknown as WebGPURenderer;
    const w = planLayerWrite(bc1Mips(1024), 3);
    writeStep(renderer, {}, w);
    expect(w.next).toBe(1);
    expect(calls).toEqual([{ mip: 0, y: 0, z: 3, w: 1024, h: 256, bytes: 131072, bpr: 2048 }]);
    while (w.next < w.steps.length) writeStep(renderer, {}, w);
    expect(calls.slice(1, 4).map((c) => c.y)).toEqual([256, 512, 768]);
    const last = calls.at(-1);
    expect(last).toMatchObject({ mip: 10, y: 0, w: 4, h: 4, bytes: 8 }); // 1×1 밉 = 물리 4×4 블록 하나
  });
});
