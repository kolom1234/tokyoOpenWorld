// render 기본 설정(07 §1 깊이·원평면, 01-architecture §7 원점 재설정). 오버라이드는 createRender deps.config → mergeConfig.
import type { RenderConfig } from '../api.ts';

export const DEFAULT_RENDER_CONFIG: RenderConfig = {
  backend: 'auto',
  farM: 60_000,
  maxPixelRatio: 2,
  rebaseDistanceM: 2048,
  rebaseGridM: 256,
  basisPath: '/basis/',
  exposure: 3,
  gpuTiming: false,
  shadows: true,
  nightLights: true,
  facade: 'procedural',
  quality: 'high',
  post: {},
  dynamicResolution: true,
  gpuBenchmarksPath: '/detect-gpu/',
  debugGpuLoad: 0,
  debugForcePost: false,
  cellBatching: true,
};
