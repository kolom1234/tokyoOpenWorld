// 골든뷰(M03-T10): 실제 GPU Chrome(`channel: 'chrome'` — WebGPU 하드웨어 어댑터) 2560×1440, DPR 1. CI에서는 돌리지 않는다(GPU 없음).
// 기본 headless(2026-12-04 — 창이 떠서 같은 노트북 작업을 막았다. headless도 하드웨어 WebGPU·High, headed와 SSIM 0.997). 창이 필요하면 GOLDEN_HEADED=1.
// 서버: 기본 vite dev(`?world=local` → data/build 최신), `GOLDEN_BASE_URL`이면 그 주소(예: staging + GOLDEN_WORLD=api). see tests/golden/README.md
import { defineConfig } from '@playwright/test';

const PORT = 5199;
const BASE = process.env.GOLDEN_BASE_URL;

export default defineConfig({
  testDir: '.',
  // golden.spec.ts(`pnpm golden`) + 성능 perf.spec.ts(`pnpm perf` — M11-T01)·소크 soak.spec.ts(`pnpm soak` — M11-T02) + 역 동선 stations.spec.ts·하라주쿠→신주쿠 route.spec.ts(`pnpm stations` — ADR-0082) + 차량 주행 drive.spec.ts(`pnpm drive` — M08).
  testMatch: ['golden.spec.ts', 'stations.spec.ts', 'route.spec.ts', 'drive.spec.ts', 'perf.spec.ts', 'soak.spec.ts'],
  timeout: 600_000,
  workers: 1,
  reporter: 'list',
  outputDir: '../../test-results/golden-pw',
  use: {
    baseURL: BASE ?? `http://localhost:${PORT}`,
    channel: 'chrome',
    headless: process.env.GOLDEN_HEADED !== '1',
    viewport: { width: 2560, height: 1440 },
    deviceScaleFactor: 1,
    launchOptions: {
      // developer-features: GPU 타임스탬프 쿼리 100 µs 양자화 해제(성능 표). ignore-gpu-blocklist: 노트북 GPU 드라이버 차단 회피.
      args: ['--enable-webgpu-developer-features', '--ignore-gpu-blocklist', '--window-size=1280,760'],
    },
  },
  ...(BASE
    ? {}
    : {
        webServer: {
          command: `pnpm --filter @sanpo/game exec vite --port ${PORT} --strictPort`,
          url: `http://localhost:${PORT}`,
          reuseExistingServer: true,
          timeout: 120_000,
        },
      }),
});
