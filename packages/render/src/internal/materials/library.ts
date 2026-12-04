// 공유 머티리얼 라이브러리(M03-T01, 07 §4): KTX2 텍스처 배열 3장(albedo sRGB·normal·ORM) + 실내 큐브맵 배열(M03-T05) + manifest(그룹·타일 크기·평균색).
// 셰이더는 부팅 때 자리표시 배열(1×1)로 컴파일되고, manifest → 평균색, KTX2 적재 → 텍스처 교체(`TextureNode.value`) + ready = 1.
// 바인딩 형식(texture_2d_array<f32>)이 같아 파이프라인 재컴파일이 없다. see docs/07-rendering.md §4, docs/modules/render.md
import { type Logger, materialGroupRange, type Vec3d } from '@sanpo/core';
import { KTX2Loader } from 'three/examples/jsm/loaders/KTX2Loader.js';
import { float, int, texture, uniform, uniformArray, vec2, vec3 } from 'three/tsl';
import {
  ClampToEdgeWrapping,
  type CompressedArrayTexture,
  DataArrayTexture,
  LinearFilter,
  LinearMipmapLinearFilter,
  NoColorSpace,
  RepeatWrapping,
  SRGBColorSpace,
  type Texture,
  type Node as TslNode,
  type UniformNode,
  Vector2,
  Vector3,
  type WebGPURenderer,
} from 'three/webgpu';
import { groundScaleOf } from './ground-albedo.ts';
import { useBootstrapWorker } from './ktx2-csp.ts';

/** 셰이더가 아는 그룹(파이프라인 content/materials/library.json의 group과 같은 이름). 추가 = 끝에만(옛 manifest에 없으면 core MATERIAL_GROUP_FALLBACK). */
export const MATERIAL_GROUPS = [
  'asphalt',
  'sidewalk',
  'concrete',
  'tile',
  'metal',
  'plaster',
  'siding',
  'alc',
  'brick',
  'roof',
  'grass',
  'soil',
  'gravel',
  'stone',
] as const;
export type MaterialGroup = (typeof MATERIAL_GROUPS)[number];
/** uniform 배열 길이(레이어 상한). */
export const MAX_LAYERS = 64;
/** 실내 방 종류 상한(파이프라인 interior-rooms.ts는 8). */
export const MAX_ROOMS = 16;
/** 텍스처 원점 오프셋 주기(m): 렌더 원점 이동(256 m 격자)과 무관하게 월드 고정 무늬. 모든 tileM의 배수일 필요는 없다(오차 = 주기 경계에서만). */
const WORLD_UV_PERIOD_M = 4096;

export interface MaterialsManifest {
  schema: 1;
  layerCount: number;
  textures: Record<'albedo' | 'normal' | 'orm', { file: string; bytes: number; size: number }>;
  layers: { id: string; group: string; index: number; tileM: number; avgColor: number[]; avgOrm: number[] }[];
  groups: Record<string, number[]>;
  /** 파사드 그룹 안 레이어 해시 오프셋(M12-T09 — core facadeLayerIndex). 옛 빌드엔 없음(0 = 옛 공식). */
  layerSeed?: number;
  /** 실내 큐브맵 배열(M03-T05, 레이어 = 방 × 6 + 면). 옛 빌드엔 없음. */
  interiors?: { file: string; bytes: number; size: number; rooms: { id: string; avgColor: number[] }[] };
  hash: string;
}

export type LibraryState = 'none' | 'manifest' | 'ready' | 'failed';

export interface LibraryStats {
  state: LibraryState;
  layers: number;
  /** 받은 KTX2 바이트. */
  downloadBytes: number;
  /** 트랜스코드 후 GPU 업로드 바이트(밉맵 포함). */
  gpuBytes: number;
  loadMs: number;
}

type F = TslNode<'float'>;
type I = TslNode<'int'>;
type TexNode = ReturnType<typeof texture<'vec4'>>;

export interface MaterialLibrary {
  readonly maps: { albedo: TexNode; normal: TexNode; orm: TexNode; interiors: TexNode };
  /** 적재 전 0, 텍스처 교체 후 1(평균색 → 텍스처 혼합). */
  readonly ready: F;
  /** 실내 큐브맵 적재 뒤 1(그 전·옛 빌드는 방 평균색). */
  readonly interiorsReady: F;
  /** 방 종류 수(적재 전 8 가정 — 평균색 기본값). */
  readonly roomCount: F;
  /** 방 평균색(선형). */
  roomAvg(room: I): TslNode<'vec3'>;
  /** WF xz를 WORLD_UV_PERIOD_M로 접은 렌더 원점(렌더 좌표 + offset = 월드 고정 UV). */
  readonly worldOffset: TslNode<'vec2'>;
  /** 그룹 안에서 h∈[0,1)로 고른 레이어 인덱스(int). 그룹이 비었으면 0. */
  layerOf(group: MaterialGroup, h: F): I;
  /** 그룹 인덱스(MATERIAL_GROUPS 순서, int 노드)로 고르는 동적 버전. */
  layerOfIndex(groupIndex: I, h: F): I;
  /** manifest layerSeed(없으면 0) — 파사드 레이어 해시 오프셋(walls.ts, M12-T09). */
  readonly layerSeed: F;
  /** 레이어 평균 알베도(선형)·평균 ORM·1/tileM. */
  avgColor(layer: I): TslNode<'vec3'>;
  avgOrm(layer: I): TslNode<'vec3'>;
  /** 지면 용도 알베도 배율(L0 지형·원경 landcover만, ADR-0116 — 적재 전·목표 없는 그룹 1). */
  groundScale(layer: I): F;
  invTile(layer: I): F;
  setOrigin(originWF: Readonly<Vec3d>): void;
  /** manifest URL → 평균값 적용 → KTX2 3장 적재 → 교체. 실패는 reject(평균색 유지). */
  load(manifestUrl: string, renderer: WebGPURenderer, log: Logger): Promise<LibraryStats>;
  /** 공용 KTX2Loader(트랜스코더 워커 1벌 — 아바타·군중 아틀라스도 같이 쓴다, ADR-0057). */
  ktx2(renderer: WebGPURenderer): KTX2Loader;
  stats(): LibraryStats;
  dispose(): void;
}

/** 샘플러는 부팅 때 자리표시 텍스처 기준으로 만들어진다 → 최종 KTX2와 같은 필터(밉맵 선형·이방성)를 미리 준다(아니면 LOD 0 고정 에일리어싱). */
const ANISOTROPY = 4;

function placeholder(rgba: [number, number, number, number], srgb: boolean): DataArrayTexture {
  const t = new DataArrayTexture(new Uint8Array(rgba), 1, 1, 1);
  t.magFilter = LinearFilter;
  t.minFilter = LinearMipmapLinearFilter;
  t.generateMipmaps = false;
  t.anisotropy = ANISOTROPY;
  t.wrapS = RepeatWrapping;
  t.wrapT = RepeatWrapping;
  t.colorSpace = srgb ? SRGBColorSpace : NoColorSpace;
  t.needsUpdate = true;
  return t;
}

const srgbToLinear = (c: number): number => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);

function uploadBytes(t: CompressedArrayTexture): number {
  let n = 0;
  for (const m of t.mipmaps ?? []) n += (m as { data: ArrayBufferView }).data.byteLength;
  return n;
}

/** 레이어·그룹 uniform 배열(MAX_LAYERS 고정 길이 — 셰이더 불변) + manifest 적용. */
function createLayerUniforms() {
  const avgColors = Array.from({ length: MAX_LAYERS }, () => new Vector3(0.6, 0.6, 0.6));
  const avgOrms = Array.from({ length: MAX_LAYERS }, () => new Vector3(1, 0.8, 0));
  const invTiles = new Array<number>(MAX_LAYERS).fill(0.5);
  const groundScales = new Array<number>(MAX_LAYERS).fill(1);
  const ranges = MATERIAL_GROUPS.map(() => new Vector2(0, 1));
  const layerSeed = uniform(0);
  return {
    layerSeed,
    uAvg: uniformArray<'vec3'>(avgColors, 'vec3'),
    uOrm: uniformArray<'vec3'>(avgOrms, 'vec3'),
    uInv: uniformArray<'float'>(invTiles, 'float'),
    uGround: uniformArray<'float'>(groundScales, 'float'),
    uRange: uniformArray<'vec2'>(ranges, 'vec2'),
    apply(m: MaterialsManifest): void {
      if (m.schema !== 1 || m.layerCount > MAX_LAYERS)
        throw new Error(`materials manifest: schema/layers ${m.layerCount}`);
      for (const l of m.layers) {
        const [r = 0.6, g = 0.6, b = 0.6] = l.avgColor;
        avgColors[l.index]?.set(srgbToLinear(r), srgbToLinear(g), srgbToLinear(b));
        const [ao = 1, ro = 0.8, me = 0] = l.avgOrm;
        avgOrms[l.index]?.set(ao, ro, me);
        invTiles[l.index] = 1 / l.tileM;
        groundScales[l.index] = groundScaleOf([srgbToLinear(r), srgbToLinear(g), srgbToLinear(b)], l.group);
      }
      MATERIAL_GROUPS.forEach((g, i) => {
        const [start, count] = materialGroupRange(m.groups, g);
        ranges[i]?.set(start, count);
      });
      layerSeed.value = m.layerSeed ?? 0;
    },
  };
}

/** KTX2 배열 1장 적재(반복 래핑·이방성·밉맵 필터, 법선·ORM은 선형). */
async function loadArray(loader: KTX2Loader, url: string, linear: boolean): Promise<CompressedArrayTexture> {
  const t = (await loader.loadAsync(url)) as CompressedArrayTexture;
  t.wrapS = RepeatWrapping;
  t.wrapT = RepeatWrapping;
  t.anisotropy = ANISOTROPY;
  if (t.mipmaps && t.mipmaps.length > 1) t.minFilter = LinearMipmapLinearFilter;
  if (linear) t.colorSpace = NoColorSpace;
  return t;
}

/** manifest → onManifest(평균값 먼저) → KTX2 3장 병렬 적재. 로더는 manifest 뒤에 만든다(실패한 manifest는 트랜스코더를 띄우지 않음). */
async function fetchLibrary(
  manifestUrl: string,
  loaderOf: () => KTX2Loader,
  onManifest: (m: MaterialsManifest) => void,
) {
  const res = await fetch(manifestUrl);
  if (!res.ok) throw new Error(`materials manifest HTTP ${res.status}`);
  const m = (await res.json()) as MaterialsManifest;
  onManifest(m);
  const loader = loaderOf();
  const base = manifestUrl.slice(0, manifestUrl.lastIndexOf('/') + 1);
  const [albedo, normal, orm] = await Promise.all([
    loadArray(loader, base + m.textures.albedo.file, false),
    loadArray(loader, base + m.textures.normal.file, true),
    loadArray(loader, base + m.textures.orm.file, true),
  ]);
  const interiors = m.interiors ? await loadArray(loader, base + m.interiors.file, false) : undefined;
  if (interiors) {
    interiors.wrapS = ClampToEdgeWrapping;
    interiors.wrapT = ClampToEdgeWrapping;
  }
  const bytes = m.textures.albedo.bytes + m.textures.normal.bytes + m.textures.orm.bytes + (m.interiors?.bytes ?? 0);
  return { albedo, normal, orm, interiors, bytes };
}

function createMaps() {
  const holders = {
    albedo: placeholder([200, 200, 200, 255], true),
    normal: placeholder([128, 128, 255, 255], false),
    orm: placeholder([255, 204, 0, 255], false),
    interiors: placeholder([90, 88, 84, 255], true),
  };
  const maps = {
    albedo: texture<'vec4'>(holders.albedo),
    normal: texture<'vec4'>(holders.normal),
    orm: texture<'vec4'>(holders.orm),
    interiors: texture<'vec4'>(holders.interiors),
  };
  return { holders, maps };
}

/** 방 평균색 uniform(기본 = 중간 회색) + manifest 적용. */
function createRoomUniforms() {
  const avg = Array.from({ length: MAX_ROOMS }, () => new Vector3(0.1, 0.1, 0.1));
  const count = uniform(8);
  return {
    uAvg: uniformArray<'vec3'>(avg, 'vec3'),
    count,
    apply(m: MaterialsManifest): void {
      const rooms = m.interiors?.rooms ?? [];
      if (rooms.length === 0) return;
      rooms.slice(0, MAX_ROOMS).forEach((r, i) => {
        const [a = 0.3, b = 0.3, c = 0.3] = r.avgColor;
        avg[i]?.set(srgbToLinear(a), srgbToLinear(b), srgbToLinear(c));
      });
      count.value = Math.min(rooms.length, MAX_ROOMS);
    },
  };
}

/** 소요 시간 기록 + 실패 상태·경고 + 완료 로그. */
async function timed(st: LibraryStats, log: Logger, fn: () => Promise<void>): Promise<LibraryStats> {
  const t0 = performance.now();
  try {
    await fn();
  } catch (e) {
    st.state = 'failed';
    log.warn('material library', e);
    throw e;
  } finally {
    st.loadMs = Math.round(performance.now() - t0);
  }
  const mb = (b: number): string => (b / 1e6).toFixed(1);
  log.info(`materials ${st.layers} layers: ${mb(st.downloadBytes)} MB → GPU ${mb(st.gpuBytes)} MB in ${st.loadMs} ms`);
  return { ...st };
}

type Fetched = Awaited<ReturnType<typeof fetchLibrary>>;

/** 적재 결과 → 텍스처 노드 교체·준비 플래그·통계(바이트). */
function applyFetched(
  r: Fetched,
  maps: MaterialLibrary['maps'],
  flags: { ready: UniformNode<'float', number>; interiorsReady: UniformNode<'float', number> },
  loaded: Texture[],
  st: LibraryStats,
): void {
  loaded.push(r.albedo, r.normal, r.orm);
  maps.albedo.value = r.albedo;
  maps.normal.value = r.normal;
  maps.orm.value = r.orm;
  flags.ready.value = 1;
  if (r.interiors) {
    loaded.push(r.interiors);
    maps.interiors.value = r.interiors;
    flags.interiorsReady.value = 1;
  }
  st.gpuBytes = [r.albedo, r.normal, r.orm, r.interiors].reduce((n, t) => n + (t ? uploadBytes(t) : 0), 0);
  st.downloadBytes = r.bytes;
}

export function createMaterialLibrary(basisPath: string): MaterialLibrary {
  const { holders, maps } = createMaps();
  const u = createLayerUniforms();
  const rooms = createRoomUniforms();
  const ready = uniform(0);
  const interiorsReady = uniform(0);
  const offset = new Vector2(0, 0);
  const loaded: Texture[] = [];
  let loader: KTX2Loader | undefined;
  const st: LibraryStats = { state: 'none', layers: 0, downloadBytes: 0, gpuBytes: 0, loadMs: 0 };

  const layerOfIndex = (groupIndex: I, h: F): I => {
    const r = vec2(u.uRange.element(groupIndex));
    return int(r.x.add(h.mul(r.y).floor().min(r.y.sub(1))));
  };

  const ktx2 = (renderer: WebGPURenderer): KTX2Loader => {
    loader ??= useBootstrapWorker(new KTX2Loader().setTranscoderPath(basisPath), basisPath).detectSupport(renderer);
    return loader;
  };

  const loadAll = async (manifestUrl: string, renderer: WebGPURenderer): Promise<void> => {
    const r = await fetchLibrary(
      manifestUrl,
      () => ktx2(renderer),
      (m) => {
        u.apply(m);
        rooms.apply(m);
        st.layers = m.layerCount;
        st.state = 'manifest';
      },
    );
    applyFetched(r, maps, { ready, interiorsReady }, loaded, st);
    st.state = 'ready';
  };

  return {
    maps,
    ready,
    interiorsReady,
    roomCount: rooms.count,
    roomAvg: (room) => vec3(rooms.uAvg.element(room)),
    worldOffset: uniform(offset),
    layerOf: (group, h) => layerOfIndex(int(MATERIAL_GROUPS.indexOf(group)), h),
    layerOfIndex,
    layerSeed: u.layerSeed,
    avgColor: (layer) => vec3(u.uAvg.element(layer)),
    avgOrm: (layer) => vec3(u.uOrm.element(layer)),
    invTile: (layer) => float(u.uInv.element(layer)),
    groundScale: (layer) => float(u.uGround.element(layer)),
    setOrigin(o) {
      offset.set(o.x % WORLD_UV_PERIOD_M, o.z % WORLD_UV_PERIOD_M);
    },
    load: (manifestUrl, renderer, log) => timed(st, log, () => loadAll(manifestUrl, renderer)),
    ktx2,
    stats: () => ({ ...st }),
    dispose() {
      for (const t of [...Object.values(holders), ...loaded]) t.dispose();
      loader?.dispose();
    },
  };
}
