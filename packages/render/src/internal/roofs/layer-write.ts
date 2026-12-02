// 지붕 사진 배열 층 쓰기(M12-T11, ADR-0114 Amendment 3): 셀 밉을 배열 GPU 텍스처 층에 writeTexture로 — 한 층(0.7 MB)을 한 번에 쓰면
// GPU 프로세스가 바쁜 프레임에 밉 0(512 KB) writeTexture가 1.4–3.2 ms 막혔다(PR 프리뷰 실측). 그래서 블록 행 띠로 나눠
// 한 걸음 ≤ STEP_BYTES, 프레임마다 한 걸음(1024² BC1 = 밉 0 띠 4 + 밉 1 + 나머지 밉 = 6걸음). 띠는 블록 행 단위라 원점·크기가 블록 정렬이다.
import type { CompressedArrayTexture, CompressedTexture, WebGPURenderer } from 'three/webgpu';

/** 블록 압축 한 변(텍셀) — 2×2·1×1 밉도 쓰기는 물리 크기(4×4)로. */
const BLOCK = 4;
/** 한 걸음(한 프레임) 최대 바이트. */
export const STEP_BYTES = 128 * 1024;

export interface MipLevel {
  data: Uint8Array;
  width: number;
  height: number;
}

/** writeTexture 한 번: 밉 l의 블록 행 [y, y + rows) — data는 그 행들만(subarray, 복사 없음). */
export interface StripWrite {
  mip: number;
  y: number;
  rows: number;
  bytesPerRow: number;
  /** 블록 정렬 너비(텍셀). */
  width: number;
  data: Uint8Array;
}

/** 진행 중인 층 쓰기: 걸음(프레임)마다 writeTexture 묶음. */
export interface LayerWrite {
  slot: number;
  steps: StripWrite[][];
  next: number;
}

/** 셀 밉 → 띠 쓰기 걸음들(순수 — 각 걸음 ≤ budget, 한 행이 budget보다 크면 그 행 하나). */
export function planLayerWrite(mips: readonly MipLevel[], slot: number, budget = STEP_BYTES): LayerWrite {
  const steps: StripWrite[][] = [];
  let cur: StripWrite[] = [];
  let curBytes = 0;
  for (const [mip, m] of mips.entries()) {
    const bh = Math.ceil(m.height / BLOCK);
    const bytesPerRow = m.data.byteLength / bh;
    const per = Math.max(1, Math.floor(budget / bytesPerRow));
    const width = Math.ceil(m.width / BLOCK) * BLOCK;
    for (let y = 0; y < bh; y += per) {
      const rows = Math.min(per, bh - y);
      const bytes = rows * bytesPerRow;
      if (cur.length > 0 && curBytes + bytes > budget) {
        steps.push(cur);
        cur = [];
        curBytes = 0;
      }
      cur.push({ mip, y, rows, bytesPerRow, width, data: m.data.subarray(y * bytesPerRow, (y + rows) * bytesPerRow) });
      curBytes += bytes;
    }
  }
  if (cur.length > 0) steps.push(cur);
  return { slot, steps, next: 0 };
}

/** three WebGPU 백엔드 내부(r186): 장치 큐와 객체별 GPU 자원. 버전을 올리면 WebGPUTextureUtils.createTexture와 대조할 것. */
interface GpuBackend {
  device: {
    queue: {
      writeTexture(
        dst: { texture: unknown; mipLevel: number; origin: { x: number; y: number; z: number } },
        data: Uint8Array,
        layout: { offset: number; bytesPerRow: number; rowsPerImage: number },
        size: { width: number; height: number; depthOrArrayLayers: number },
      ): void;
    };
  };
  get(o: object): { texture?: unknown };
}

/** 배열의 GPU 텍스처(첫 렌더가 만든다 — 그 전엔 undefined). */
export const gpuTextureOf = (renderer: WebGPURenderer, a: CompressedArrayTexture): unknown =>
  (renderer.backend as unknown as GpuBackend).get(a).texture;

/** 셀 텍스처가 배열과 같은 형식·밉 구성인지(층에 그대로 쓸 수 있음). */
export function sameLayout(a: CompressedArrayTexture, tex: CompressedTexture): boolean {
  const src = tex.mipmaps as MipLevel[];
  const have = a.mipmaps as MipLevel[];
  return (
    tex.format === a.format &&
    src.length === have.length &&
    src.every((m, l) => m.width === have[l]?.width && m.height === have[l]?.height)
  );
}

/** 다음 한 걸음 쓰기. 반환 = 가장 느린 writeTexture(ms, 밉) — 계측용. */
export function writeStep(renderer: WebGPURenderer, gpu: unknown, w: LayerWrite): { ms: number; mip: number } {
  const queue = (renderer.backend as unknown as GpuBackend).device.queue;
  const slowest = { ms: 0, mip: -1 };
  for (const s of w.steps[w.next] ?? []) {
    const t0 = performance.now();
    queue.writeTexture(
      { texture: gpu, mipLevel: s.mip, origin: { x: 0, y: s.y * BLOCK, z: w.slot } },
      s.data,
      { offset: 0, bytesPerRow: s.bytesPerRow, rowsPerImage: s.rows },
      { width: s.width, height: s.rows * BLOCK, depthOrArrayLayers: 1 },
    );
    const ms = performance.now() - t0;
    if (ms > slowest.ms) {
      slowest.ms = ms;
      slowest.mip = s.mip;
    }
  }
  w.next++;
  return slowest;
}
