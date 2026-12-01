// 지붕 사진 지도 관리(M12-T11, ADR-0114): 셀 roofs.map KTX2 → 전용 KTX2Loader(워커 1개, BC7 끔 → ETC1S가 BC1·ETC2 = 0.5 B/px로)
// → CompressedArrayTexture(ROOF_LAYERS층 × 1024² + 밉, 첫 설치 때 만들어 nodes.roofTexture 값 교체) 층에 복사(addLayerUpdate — 그 층만 업로드).
// 층 배정 = slots.planRoofSlots(가까운 셀 우선, 프레임당 설치 1개 — 메인 스레드 복사 ≈ 0.7 MB). 건물 메시 userData.roofMap = 셀 Vector4(층, x0, z0, 1/한 변).
import type { CellKey, Logger, Vec3d } from '@sanpo/core';
import type { RoofMapData } from '@sanpo/tile-format';
import { KTX2Loader } from 'three/examples/jsm/loaders/KTX2Loader.js';
import {
  ClampToEdgeWrapping,
  CompressedArrayTexture,
  type CompressedTexture,
  LinearFilter,
  LinearMipmapLinearFilter,
  type Mesh,
  RGB_ETC1_Format,
  RGB_ETC2_Format,
  RGB_S3TC_DXT1_Format,
  RGBA_S3TC_DXT1_Format,
  Vector4,
  type WebGPURenderer,
} from 'three/webgpu';
import { useBootstrapWorker } from '../materials/ktx2-csp.ts';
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

type MipLevel = { data: Uint8Array; width: number; height: number };

interface Entry {
  key: CellKey;
  map: RoofMapData;
  /** 지도 중심(WF). */
  cx: number;
  cz: number;
  vec: Vector4;
  meshes: Mesh[];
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
  /** 메인 스레드 한 번 최대(ms): 트랜스코드 요청(KTX2 머리 읽기) 또는 층 복사. */
  mainMs: number;
}

export interface RoofMaps {
  /** 셀 추가: 지도가 있으면 건물 메시에 userData.roofMap(층 −1로 시작)을 달고 등록. */
  attach(key: CellKey, map: RoofMapData | undefined, originWF: Readonly<Vec3d>, meshes: readonly Mesh[]): void;
  detach(key: CellKey): void;
  /** renderPrep: 층 계획 → 트랜스코드 시작·설치(≤ 1). 반환 = 설치 수. */
  update(cameraWF: Readonly<Vec3d>): number;
  stats(): RoofMapStats;
  dispose(): void;
}

function arrayFrom(tex: CompressedTexture): CompressedArrayTexture {
  const mips = (tex.mipmaps as MipLevel[]).map((m) => ({
    data: new Uint8Array(m.data.byteLength * ROOF_LAYERS),
    width: m.width,
    height: m.height,
  }));
  const a = new CompressedArrayTexture(mips, tex.image.width, tex.image.height, ROOF_LAYERS, tex.format, tex.type);
  a.colorSpace = tex.colorSpace;
  a.wrapS = ClampToEdgeWrapping;
  a.wrapT = ClampToEdgeWrapping;
  a.magFilter = LinearFilter;
  a.minFilter = LinearMipmapLinearFilter;
  a.anisotropy = ANISOTROPY;
  a.generateMipmaps = false;
  return a;
}

const bytesOf = (a: CompressedArrayTexture | null): number =>
  a ? (a.mipmaps as MipLevel[]).reduce((s, m) => s + m.data.byteLength, 0) : 0;

interface State {
  renderer: WebGPURenderer;
  basisPath: string;
  log: Logger;
  entries: Map<CellKey, Entry>;
  /** 빈 층(pop = 작은 번호부터). */
  free: number[];
  loader: KTX2Loader | null;
  array: CompressedArrayTexture | null;
  /** 형식 불가 등으로 지붕 사진을 끔. */
  off: boolean;
  mainMs: number;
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

/** 첫 설치 = 배열 생성(형식 검사). 실패 = null(지붕 사진 끔). */
function ensureArray(s: State, tex: CompressedTexture): CompressedArrayTexture | null {
  if (s.array) return s.array;
  if (!FORMATS.has(tex.format)) {
    s.off = true;
    s.log.warn(`roof maps off: transcoded format ${tex.format} is not 0.5 B/px`);
    return null;
  }
  s.array = arrayFrom(tex);
  roofTexture.value = s.array;
  s.log.info(`roof maps: ${ROOF_LAYERS} × ${tex.image.width}² = ${(bytesOf(s.array) / 1048576).toFixed(1)} MB`);
  return s.array;
}

/** 트랜스코드 결과 → 배열 층(그 층만 업로드). */
function install(s: State, e: Entry, slot: number): boolean {
  const tex = e.result as CompressedTexture;
  e.result = null;
  const array = ensureArray(s, tex);
  const dst = (array?.mipmaps ?? []) as MipLevel[];
  const src = tex.mipmaps as MipLevel[];
  const same =
    !!array &&
    tex.format === array.format &&
    src.length === dst.length &&
    src.every((m, l) => m.data.byteLength * ROOF_LAYERS === dst[l]?.data.byteLength);
  if (same) for (const [l, m] of src.entries()) (dst[l] as MipLevel).data.set(m.data, slot * m.data.byteLength);
  tex.dispose();
  if (!same || !array) {
    e.failed = true;
    return false;
  }
  array.addLayerUpdate(slot);
  array.needsUpdate = true;
  e.slot = slot;
  e.vec.x = slot;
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
  meshes: readonly Mesh[],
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
  if (s.off || s.entries.size === 0) return 0;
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
  for (const k of plan.transcode) timed(s, () => transcode(s, s.entries.get(k) as Entry));
  if (plan.install === null) return 0;
  if (plan.evict !== null) release(s, s.entries.get(plan.evict) as Entry);
  const slot = s.free.pop();
  if (slot === undefined) return 0;
  if (timed(s, () => install(s, s.entries.get(plan.install as CellKey) as Entry, slot))) return 1;
  s.free.push(slot);
  return 0;
}

function timed<T>(s: State, fn: () => T): T {
  const t0 = performance.now();
  const r = fn();
  s.mainMs = Math.max(s.mainMs, performance.now() - t0);
  return r;
}

function stats(s: State): RoofMapStats {
  let slots = 0;
  let pending = 0;
  for (const e of s.entries.values()) {
    if (e.slot >= 0) slots++;
    if (e.busy || e.result) pending++;
  }
  const gpuMB = Math.round(bytesOf(s.array) / 104857.6) / 10;
  return { cells: s.entries.size, slots, pending, gpuMB, mainMs: Math.round(s.mainMs * 100) / 100 };
}

export function createRoofMaps(renderer: WebGPURenderer, basisPath: string, log: Logger): RoofMaps {
  const s: State = {
    renderer,
    basisPath,
    log,
    entries: new Map(),
    free: Array.from({ length: ROOF_LAYERS }, (_, i) => ROOF_LAYERS - 1 - i),
    loader: null,
    array: null,
    off: false,
    mainMs: 0,
  };
  return {
    attach: (key, map, originWF, meshes) => attach(s, key, map, originWF, meshes),
    detach: (key) => detach(s, key),
    update: (cam) => update(s, cam),
    stats: () => stats(s),
    dispose() {
      for (const k of [...s.entries.keys()]) detach(s, k);
      s.loader?.dispose();
      s.array?.dispose();
      s.array = null;
    },
  };
}
