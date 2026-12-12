// 지붕 사진 지도 관리(M12-T11, ADR-0114): 셀 roofs.map KTX2 → 전용 KTX2Loader(워커 1개, BC7 끔 → ETC1S가 BC1·ETC2 = 0.5 B/px로)
// → GPU 배열 텍스처(ROOF_LAYERS층 × 1024² + 밉) 층. CPU 쪽 전체 배열은 두지 않는다(Amendment 2 — 21 MB 할당이 메인 스레드 3–6 ms):
// 첫 설치 = 그 셀의 밉 데이터(한 층 크기)로 배열을 만들고 0층만 올린다(layerUpdates — 업로드는 다음 렌더), 이후 = 셀 밉을 배열 GPU 텍스처의
// 층에 바로 writeTexture(three 백엔드 핸들 — 임시 텍스처·복사 인코더 없음), 128 KB 띠로 나눠 프레임마다 한 걸음(layer-write — Amendment 3).
// WebGPU 전용 — WebGL2 폴백은 끈다(절차 지붕).
// 모든 작업은 setReady(늦은 선컴파일 뒤 — 부착물과 같은 때) 뒤에: 부팅 컴파일 중엔 GPU 프로세스가 밀려 writeTexture가 수 ms–2 s 막혔고(실측),
// 트랜스코더 다운로드(0.27 MB)도 첫 표시 전 전송에서 빠진다. setReady가 로더를 만들고 init(트랜스코더 받기)을 시작한다 — 첫 요청이 프레임에서 2–4 ms이던 몫.
// 층 배정 = slots.planRoofSlots(가까운 셀 우선, 프레임당 설치 1개). 건물 메시 userData.roofMap = 셀 Vector4(층, x0, z0, 1/한 변).
import type { CellKey, Logger, Vec3d } from '@sanpo/core';
import type { RoofMapData } from '@sanpo/tile-format';
import { KTX2Loader } from 'three/examples/jsm/loaders/KTX2Loader.js';
import {
  ClampToEdgeWrapping,
  CompressedArrayTexture,
  type CompressedTexture,
  LinearFilter,
  LinearMipmapLinearFilter,
  RGB_ETC1_Format,
  RGB_ETC2_Format,
  RGB_S3TC_DXT1_Format,
  RGBA_S3TC_DXT1_Format,
  Vector4,
  type WebGPURenderer,
} from 'three/webgpu';
import { useBootstrapWorker } from '../materials/ktx2-csp.ts';
import { gpuTextureOf, type LayerWrite, type MipLevel, planLayerWrite, sameLayout, writeStep } from './layer-write.ts';
import { roofTexture } from './nodes.ts';
import { planRoofSlots } from './slots.ts';

/** 배열 층 수 — L0 상주(도보 16–22, 비행 ≈ 30)를 덮고 GPU ≈ 21 MB(1024² BC1 + 밉 × 32). */
export const ROOF_LAYERS = 32;
/** 동시 트랜스코드 수. */
const MAX_BUSY = 2;
/** 0.5 B/px 블록 형식만 받는다(BC1 — KTX2Loader는 RGBA_S3TC_DXT1로 표시·ETC2 RGB·ETC1). 다른 형식이면 지붕 사진을 끈다(GPU 2–8배). */
const FORMATS: ReadonlySet<number> = new Set([
  RGBA_S3TC_DXT1_Format,
  RGB_S3TC_DXT1_Format,
  RGB_ETC2_Format,
  RGB_ETC1_Format,
]);
const ANISOTROPY = 4;
/** 이 이상 걸린 한 번은 단계·세부를 로그로 남긴다(T11 수락 2 ms — staging·production에서만 드물게 2.5–4.8 ms, 원인 계측). */
const SLOW_MS = 2;

/** 지도 대상: 건물 메시 또는 배치 핸들(ADR-0122 — 페이지가 userData.roofMap을 인스턴스 데이터로 옮긴다). */
export interface RoofTarget {
  readonly userData: Record<string, unknown>;
}

/** 메인 스레드 단계: 트랜스코드 요청 · 첫 설치(배열 생성) · 층 쓰기 한 걸음. */
type Phase = 'request' | 'create' | 'write';

interface Entry {
  key: CellKey;
  map: RoofMapData;
  /** 지도 중심(WF). */
  cx: number;
  cz: number;
  vec: Vector4;
  meshes: RoofTarget[];
  slot: number;
  busy: boolean;
  failed: boolean;
  result: CompressedTexture | null;
}

export interface RoofMapStats {
  cells: number;
  slots: number;
  pending: number;
  gpuMB: number;
  /** 메인 스레드 한 번 최대(ms): 트랜스코드 요청(KTX2 머리 읽기)·첫 설치(배열 생성)·층 쓰기 한 걸음(띠 writeTexture ≤ 128 KB). */
  mainMs: number;
  /** 원하는 셀(가까운 ROOF_LAYERS개)이 모두 층에 있음(꺼짐·지도 없음 = true) — 골든뷰 안정 조건. */
  settled: boolean;
}

export interface RoofMaps {
  /** 셀 추가: 지도가 있으면 건물 메시에 userData.roofMap(층 −1로 시작)을 달고 등록. */
  attach(key: CellKey, map: RoofMapData | undefined, originWF: Readonly<Vec3d>, meshes: readonly RoofTarget[]): void;
  detach(key: CellKey): void;
  /** renderPrep(setReady 뒤): 층 계획 → 트랜스코드 시작·층 쓰기 한 걸음 또는 설치 시작(≤ 1). 반환 = 그 수(0|1). */
  update(cameraWF: Readonly<Vec3d>): number;
  /** 시작(늦은 선컴파일 뒤): 로더 생성·트랜스코더 받기, 이후 update가 트랜스코드·설치. */
  setReady(): void;
  stats(): RoofMapStats;
  dispose(): void;
}

interface State {
  renderer: WebGPURenderer;
  basisPath: string;
  log: Logger;
  entries: Map<CellKey, Entry>;
  /** 빈 층(pop = 작은 번호부터 — 첫 설치는 0층). */
  free: number[];
  loader: KTX2Loader | null;
  array: CompressedArrayTexture | null;
  /** 한 층(밉 포함) 바이트. */
  layerBytes: number;
  /** WebGL2·형식 불가 등으로 지붕 사진을 끔. */
  off: boolean;
  /** setReady 뒤. */
  ready: boolean;
  mainMs: number;
  /** 진행 중인 층 쓰기(셀·트랜스코드 결과·남은 걸음) — 끝나야 셀이 그 층을 쓴다(vec.x). */
  write: { e: Entry; tex: CompressedTexture; w: LayerWrite } | null;
  /** 느린 한 번 계측: setReady 시각·직전 update 시각과 간격(ms)·설치 수·이번 걸음(k/n)·가장 느린 writeTexture(ms, 밉). */
  probe: {
    readyAt: number;
    lastUpdate: number;
    gap: number;
    installs: number;
    step: string;
    mipMs: number;
    mip: number;
  };
}

function loaderOf(s: State): KTX2Loader {
  if (!s.loader) {
    const l = useBootstrapWorker(new KTX2Loader().setTranscoderPath(s.basisPath), s.basisPath).detectSupport(
      s.renderer,
    );
    l.setWorkerLimit(1);
    // ETC1S → BC1(0.5 B/px): BC7(1 B/px)이 우선이면 층 32개가 43 MB — 화질은 ETC1S 원본이 상한이라 같다.
    (l as unknown as { workerConfig: { bptcSupported: boolean } }).workerConfig.bptcSupported = false;
    s.loader = l;
  }
  return s.loader;
}

/** 로더 생성·트랜스코더 받기 시작(setReady — 프레임 밖 한 번) — 첫 트랜스코드 요청이 프레임에서 2–4 ms 걸리던 몫(재질 라이브러리와 같은 다운로드). */
function prewarm(s: State): void {
  const l = loaderOf(s) as unknown as { init(): Promise<void> };
  l.init().catch(() => undefined); // 실패는 첫 트랜스코드가 다시 받아 경고한다.
}

function transcode(s: State, e: Entry): void {
  e.busy = true;
  loaderOf(s).parse(
    e.map.ktx2.slice().buffer,
    (tex) => {
      e.busy = false;
      if (s.entries.get(e.key) !== e) tex.dispose();
      else e.result = tex as CompressedTexture;
    },
    (err) => {
      e.busy = false;
      e.failed = true;
      s.log.warn(`roof map ${e.key}: ${String(err)}`);
    },
  );
}

/** 첫 설치(0층): 셀 밉 데이터(한 층)로 배열을 만들고 0층만 올린다 — three는 layerUpdates의 층 구간만 읽는다(WebGPU writeTexture 오프셋 = 층 × 층 크기). */
function createArray(s: State, tex: CompressedTexture, slot: number): boolean {
  if (!FORMATS.has(tex.format)) {
    s.off = true;
    s.log.warn(`roof maps off: transcoded format ${tex.format} is not 0.5 B/px`);
    return false;
  }
  if (slot !== 0) return false;
  const mips = (tex.mipmaps as MipLevel[]).map((m) => ({ data: m.data, width: m.width, height: m.height }));
  const a = new CompressedArrayTexture(mips, tex.image.width, tex.image.height, ROOF_LAYERS, tex.format, tex.type);
  a.colorSpace = tex.colorSpace;
  a.wrapS = ClampToEdgeWrapping;
  a.wrapT = ClampToEdgeWrapping;
  a.magFilter = LinearFilter;
  a.minFilter = LinearMipmapLinearFilter;
  a.anisotropy = ANISOTROPY;
  a.generateMipmaps = false;
  a.addLayerUpdate(0);
  a.needsUpdate = true; // 이후 needsUpdate 금지 — 전체 층 업로드는 한 층 크기 데이터로 실패한다.
  s.array = a;
  s.layerBytes = mips.reduce((n, m) => n + m.data.byteLength, 0);
  roofTexture.value = a;
  return true;
}

/** 트랜스코드 결과 → 층. 첫 설치 = 배열 생성(0층 업로드는 다음 렌더), 이후 = 층을 차지하고 띠 쓰기 시작(첫 걸음은 이번 프레임). */
function install(s: State, e: Entry, slot: number): boolean {
  const tex = e.result as CompressedTexture;
  e.result = null;
  s.probe.installs++;
  if (s.array && sameLayout(s.array, tex)) {
    e.slot = slot; // 계획·비우기 기준은 차지한 층, 보이기(vec.x)는 마지막 걸음 뒤
    s.write = { e, tex, w: planLayerWrite(tex.mipmaps as MipLevel[], slot) };
    stepWrite(s);
    return true;
  }
  const ok = !s.array && createArray(s, tex, slot);
  // 셀 텍스처는 GPU에 올린 적이 없다(dispose = 이벤트뿐). 첫 설치의 밉 데이터는 배열이 계속 참조한다.
  tex.dispose();
  if (!ok) {
    e.failed = true;
    return false;
  }
  e.slot = slot;
  e.vec.x = slot;
  return true;
}

/** 층 쓰기 한 걸음. 셀이 떨어졌거나 층을 잃었으면(release가 층을 돌려놨다) 버린다. 반환 = 이번에 썼음. */
function stepWrite(s: State): boolean {
  const p = s.write;
  if (!p) return false;
  const { e, w } = p;
  const gpu = s.array ? gpuTextureOf(s.renderer, s.array) : undefined;
  if (s.entries.get(e.key) !== e || e.slot !== w.slot || !gpu) {
    p.tex.dispose();
    s.write = null;
    return false;
  }
  s.probe.step = `${w.next + 1}/${w.steps.length}`;
  const slowest = writeStep(s.renderer, gpu, w);
  s.probe.mipMs = slowest.ms;
  s.probe.mip = slowest.mip;
  if (w.next >= w.steps.length) {
    p.tex.dispose();
    s.write = null;
    e.vec.x = w.slot;
  }
  return true;
}

function release(s: State, e: Entry): void {
  if (e.slot >= 0) s.free.push(e.slot);
  e.slot = -1;
  e.vec.x = -1;
}

function detach(s: State, key: CellKey): void {
  const e = s.entries.get(key);
  if (!e) return;
  s.entries.delete(key);
  release(s, e);
  e.result?.dispose();
  e.result = null;
  for (const m of e.meshes) delete m.userData.roofMap;
}

function attach(
  s: State,
  key: CellKey,
  map: RoofMapData | undefined,
  o: Readonly<Vec3d>,
  meshes: readonly RoofTarget[],
): void {
  detach(s, key);
  if (!map || s.off || meshes.length === 0) return;
  const vec = new Vector4(-1, map.x0, map.z0, 1 / map.side);
  for (const m of meshes) m.userData.roofMap = vec;
  const cx = o.x + map.x0 + map.side / 2;
  const cz = o.z + map.z0 + map.side / 2;
  s.entries.set(key, {
    key,
    map,
    cx,
    cz,
    vec,
    meshes: [...meshes],
    slot: -1,
    busy: false,
    failed: false,
    result: null,
  });
}

function update(s: State, cam: Readonly<Vec3d>): number {
  if (s.off || !s.ready || s.entries.size === 0) return 0;
  const now = performance.now();
  s.probe.gap = now - s.probe.lastUpdate;
  s.probe.lastUpdate = now;
  const live = [...s.entries.values()].filter((e) => !e.failed);
  const plan = planRoofSlots(
    live.map((e) => ({
      key: e.key,
      d2: (e.cx - cam.x) ** 2 + (e.cz - cam.z) ** 2,
      slot: e.slot,
      ready: !!e.result,
      busy: e.busy,
    })),
    ROOF_LAYERS,
    s.free.length,
    MAX_BUSY,
  );
  for (const k of plan.discard) {
    const e = s.entries.get(k);
    e?.result?.dispose();
    if (e) e.result = null;
  }
  for (const k of plan.transcode) timed(s, 'request', () => transcode(s, s.entries.get(k) as Entry));
  // 층 쓰기 중이면 그 한 걸음만(새 설치 없음 — 프레임당 쓰기 ≤ 128 KB). 버려졌으면 이어서 새 설치.
  if (s.write && timed(s, 'write', () => stepWrite(s))) return 1;
  // 설치: 배열이 있으면 GPU 텍스처가 생긴 뒤(첫 설치 다음 렌더).
  if (plan.install === null || (s.array && !gpuTextureOf(s.renderer, s.array))) return 0;
  if (plan.evict !== null) release(s, s.entries.get(plan.evict) as Entry);
  const slot = s.free.pop();
  if (slot === undefined) return 0;
  const e = s.entries.get(plan.install) as Entry;
  const create = !s.array;
  if (timed(s, create ? 'create' : 'write', () => install(s, e, slot))) {
    // 배열 크기 로그는 측정 구간 밖 — CDP가 콘솔을 들을 때 info 한 줄이 0.4–0.6 ms(첫 설치 0.7–1.0 ms의 대부분, 로컬 실측).
    if (create && s.array) s.log.info(`roof maps: ${ROOF_LAYERS} × ${s.array.image.width}² = ${gpuMBOf(s)} MB GPU`);
    return 1;
  }
  s.free.push(slot);
  return 0;
}

function timed<T>(s: State, phase: Phase, fn: () => T): T {
  s.probe.mipMs = 0;
  s.probe.mip = -1;
  const t0 = performance.now();
  const r = fn();
  const ms = performance.now() - t0;
  s.mainMs = Math.max(s.mainMs, ms);
  if (ms >= SLOW_MS) logSlow(s, phase, ms, t0);
  return r;
}

/** 느린 한 번(측정 구간 밖에서 출력): 단계·준비 뒤 시각·직전 프레임 간격·설치 순번·층 쓰기면 걸음과 가장 느린 writeTexture. */
function logSlow(s: State, phase: Phase, ms: number, t0: number): void {
  const p = s.probe;
  const mip = phase === 'write' ? ` step ${p.step}, writeTexture max ${p.mipMs.toFixed(2)} ms (mip ${p.mip})` : '';
  s.log.info(
    `roof maps slow: ${phase} ${ms.toFixed(2)} ms at +${((t0 - p.readyAt) / 1000).toFixed(1)} s, ` +
      `frame gap ${p.gap.toFixed(1)} ms, install #${p.installs}${mip}`,
  );
}

/** 배열 GPU(MB, 소수 1자리). */
const gpuMBOf = (s: State): number => (s.array ? Math.round((s.layerBytes * ROOF_LAYERS) / 104857.6) / 10 : 0);

function stats(s: State): RoofMapStats {
  let slots = 0;
  let pending = 0;
  let live = 0;
  for (const e of s.entries.values()) {
    if (e.slot >= 0) slots++;
    if (e.busy || e.result) pending++;
    if (!e.failed) live++;
  }
  if (s.write) pending++;
  const settled = s.off || live === 0 || (s.ready && pending === 0 && slots === Math.min(live, ROOF_LAYERS));
  return {
    cells: s.entries.size,
    slots,
    pending,
    gpuMB: gpuMBOf(s),
    mainMs: Math.round(s.mainMs * 100) / 100,
    settled,
  };
}

/** `enabled` = WebGPU 백엔드(WebGL2 폴백은 지붕 사진 끔). */
export function createRoofMaps(renderer: WebGPURenderer, basisPath: string, log: Logger, enabled: boolean): RoofMaps {
  const s: State = {
    renderer,
    basisPath,
    log,
    entries: new Map(),
    free: Array.from({ length: ROOF_LAYERS }, (_, i) => ROOF_LAYERS - 1 - i),
    loader: null,
    array: null,
    layerBytes: 0,
    off: !enabled,
    ready: false,
    mainMs: 0,
    write: null,
    probe: { readyAt: 0, lastUpdate: 0, gap: 0, installs: 0, step: '', mipMs: 0, mip: -1 },
  };
  return {
    attach: (key, map, originWF, meshes) => attach(s, key, map, originWF, meshes),
    detach: (key) => detach(s, key),
    update: (cam) => update(s, cam),
    stats: () => stats(s),
    setReady() {
      if (s.off || s.ready) return;
      s.ready = true;
      s.probe.readyAt = performance.now();
      s.probe.lastUpdate = s.probe.readyAt;
      prewarm(s);
    },
    dispose() {
      for (const k of [...s.entries.keys()]) detach(s, k);
      s.write?.tex.dispose();
      s.write = null;
      s.loader?.dispose();
      s.array?.dispose();
      s.array = null;
    },
  };
}
