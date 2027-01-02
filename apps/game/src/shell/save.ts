// 세이브(M10-T06, 12 §4, ADR-0096): IndexedDB(idb-keyval) `save/v2` = SaveData, `photo/<id>` = 썸네일 Blob. 모음(발견·빠른 이동·사진)은 부팅 때 늘 복원, 이어하기는 위치·시각까지.
// 자동 저장 60 s + 모드 전환 때. 내보내기 = JSON(세이브 + 설정 + 썸네일 data URL), 가져오기 = 크기 상한 → readSaveExport(상한·검사·마이그레이션) → 저장 → 적용.
import type { GameSystem } from '@sanpo/core';
import {
  migrateSave,
  readSaveExport,
  SAVE_LIMITS,
  type SaveData,
  type SaveExport,
  SaveImportError,
  type SettingsModel,
  type Signal,
} from '@sanpo/ui';
import { createStore, del, get, keys, set, type UseStore } from 'idb-keyval';
import type { WorldView } from '../world-view.ts';
import type { PhotoControl } from './photo.ts';
import type { DiscoveryState } from './pois.ts';
import type { TravelState } from './travel.ts';

export const SAVE_KEY = 'save/v2';
/** 상세 구역 밖 걷기 세이브를 자유 비행으로 이어갈 때 띄우는 높이(m) — 카메라가 땅·건물에 묻히지 않게. */
export const RESUME_LIFT_M = 30;

/** 이어하기 목표: 저장한 모드 그대로(자유 비행 = 그 자리 공중), 걷기인데 상세 구역 밖이면 자유 비행. */
export interface ResumeTarget {
  mode: 'walk' | 'freecam';
  posWF: SaveData['posWF'];
  yawRad: number;
}

/** 위치 → 상세(L0) 셀이 있는가(area-edge `detailAreaOf`). 모르면 null. */
export type DetailAt = (x: number, z: number) => boolean;

/**
 * 세이브 → 이어하기 목표(순수). 자유 비행 중 자동 저장(60 s·모드 전환)은 카메라 위치를 남긴다 — 예전엔 모드를 무시하고 그 공중 좌표로 걷기를
 * 요청해, 상세 구역 밖이면 착지 탐색이 끝나지 않아 이동이 영영 막혔다(2026-12-06 사용자 보고).
 */
export function resumeTarget(s: Pick<SaveData, 'posWF' | 'yawRad' | 'mode'>, detailAt: DetailAt | null): ResumeTarget {
  const p = { ...s.posWF };
  if (s.mode === 'freecam') return { mode: 'freecam', posWF: p, yawRad: s.yawRad };
  if (detailAt?.(p.x, p.z) === false)
    return { mode: 'freecam', posWF: { ...p, y: p.y + RESUME_LIFT_M }, yawRad: s.yawRad };
  return { mode: 'walk', posWF: p, yawRad: s.yawRad };
}
const OLD_KEYS = ['save/v1'];
const AUTOSAVE_S = 60;

export interface SaveParts {
  discovery: DiscoveryState;
  travel: TravelState;
  photo: PhotoControl;
  settings: Signal<SettingsModel>;
  /** 누적 걸은 거리(m) — 부팅·가져오기 때 세이브 값에서 이어 간다. */
  walked: { m: number };
}

/** 지금 상태 → SaveData. */
export function snapshotOf(w: WorldView, p: SaveParts): SaveData {
  const t = w.traversal;
  return {
    v: 2,
    savedAt: Date.now(),
    posWF: { ...t.player.posWF },
    yawRad: t.player.yawRad,
    mode: t.mode === 'freecam' ? 'freecam' : 'walk',
    gameTimeMs: w.sim.clock.gameTimeMs,
    discoveries: p.discovery.records().map((r) => ({ ...r, photoIds: [...r.photoIds] })),
    unlocked: [...p.travel.unlocked],
    photos: p.photo.photos().map((ph) => ({ id: ph.id, atMs: ph.atMs, poiId: ph.poiId })),
    stats: { walkedM: Math.round(p.walked.m) },
  };
}

/** Blob → data URL(브라우저·Node 공통 — FileReader 없이). */
export async function blobToDataUrl(b: Blob): Promise<string> {
  const bytes = new Uint8Array(await b.arrayBuffer());
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return `data:${b.type || 'application/octet-stream'};base64,${btoa(bin)}`;
}

/** data URL → Blob(fetch 없이 — 배포 CSP `connect-src 'self'`는 data: fetch를 막는다). base64가 아니면 null. */
export function dataUrlToBlob(u: string): Blob | null {
  const m = /^data:([^;,]*);base64,(.*)$/s.exec(u);
  if (!m) return null;
  try {
    const bin = atob(m[2] as string);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new Blob([bytes], { type: m[1] || 'application/octet-stream' });
  } catch {
    return null;
  }
}

export interface SaveStore {
  load(): Promise<SaveData | null>;
  write(s: SaveData, thumbs?: ReadonlyMap<string, Blob>): Promise<void>;
  thumbs(ids: readonly string[]): Promise<Map<string, Blob>>;
}

export function createSaveStore(store: UseStore = createStore('tokyo-sanpo', 'kv')): SaveStore {
  return {
    async load() {
      const cur = await get(SAVE_KEY, store);
      if (cur) return migrateSave(cur);
      for (const k of OLD_KEYS) {
        const old = await get(k, store);
        if (old) return migrateSave(old);
      }
      return null;
    },
    async write(s, thumbs) {
      await set(SAVE_KEY, s, store);
      for (const k of OLD_KEYS) await del(k, store);
      if (thumbs) for (const [id, b] of thumbs) await set(`photo/${id}`, b, store);
      // 사진 상한(200장)으로 목록에서 빠진 썸네일 정리.
      const keep = new Set(s.photos.map((ph) => `photo/${ph.id}`));
      for (const k of await keys(store))
        if (typeof k === 'string' && k.startsWith('photo/') && !keep.has(k)) await del(k, store);
    },
    async thumbs(ids) {
      const out = new Map<string, Blob>();
      for (const id of ids) {
        const b = (await get(`photo/${id}`, store)) as Blob | undefined;
        if (b) out.set(id, b);
      }
      return out;
    },
  };
}

/** 세이브의 모음(발견·빠른 이동·사진)을 셸에 적용. */
export async function applyCollection(s: SaveData, p: SaveParts, store: SaveStore): Promise<void> {
  p.travel.restore(s.unlocked);
  const thumbs = await store.thumbs(s.photos.map((ph) => ph.id));
  p.photo.restore(s.photos.flatMap((ph) => (thumbs.has(ph.id) ? [{ ...ph, thumb: thumbs.get(ph.id) as Blob }] : [])));
  p.discovery.restore(s.discoveries);
  for (const d of s.discoveries) {
    const e = p.discovery.entries.find((x) => x.id === d.id);
    if (e) p.travel.addPoi(e.id, e.name, d.posWF ?? e.posWF);
  }
}

export async function exportBlob(s: SaveData, p: SaveParts, store: SaveStore): Promise<Blob> {
  const thumbs: Record<string, string> = {};
  const fromStore = await store.thumbs(s.photos.map((ph) => ph.id));
  for (const ph of p.photo.photos()) fromStore.set(ph.id, ph.thumb);
  for (const [id, b] of fromStore) thumbs[id] = await blobToDataUrl(b);
  const file: SaveExport = { format: 'tokyo-sanpo-save', save: s, settings: p.settings.peek(), thumbs };
  return new Blob([JSON.stringify(file)], { type: 'application/json' });
}

/**
 * 가져오기: 크기 상한(읽기 전) → 검사(배열·썸네일 상한·형식) → 썸네일·세이브 저장 → 반환(적용은 호출 쪽).
 * 실패 = `SaveImportError`(problem: too_large·too_many·invalid — UI가 사유별 안내, ADR-0103).
 */
export async function importFile(f: Blob, store: SaveStore): Promise<SaveExport> {
  if (f.size > SAVE_LIMITS.fileBytes) throw new SaveImportError('too_large');
  const r = readSaveExport(await f.text());
  if (!r.ok) throw new SaveImportError(r.error);
  const x = r.value;
  const thumbs = new Map<string, Blob>();
  for (const [id, url] of Object.entries(x.thumbs)) {
    const b = dataUrlToBlob(url);
    if (b) thumbs.set(id, b);
  }
  await store.write(x.save, thumbs);
  return x;
}

/** 자동 저장(60 s·모드 전환) + 걸은 거리 누적. 저장은 비동기(프레임을 막지 않는다). */
export function autosaveSystem(w: WorldView, p: SaveParts, store: SaveStore, enabled: () => boolean): GameSystem {
  let acc = 0;
  let mode = '';
  let last = { ...w.traversal.player.posWF };
  let busy = false;
  const thumbsSaved = new Set<string>();
  return {
    id: 'shell.autosave',
    phase: 97,
    update(f) {
      const pos = w.traversal.player.posWF;
      if (w.traversal.mode === 'walk') p.walked.m += Math.min(20, Math.hypot(pos.x - last.x, pos.z - last.z));
      last = { ...pos };
      acc += f.dtReal;
      const modeChanged = mode !== '' && w.traversal.mode !== mode;
      mode = w.traversal.mode;
      if (!enabled() || busy || (acc < AUTOSAVE_S && !modeChanged)) return;
      acc = 0;
      busy = true;
      const thumbs = new Map(
        p.photo
          .photos()
          .filter((ph) => !thumbsSaved.has(ph.id))
          .map((ph) => [ph.id, ph.thumb] as const),
      );
      void store
        .write(snapshotOf(w, p), thumbs)
        .then(() => {
          for (const id of thumbs.keys()) thumbsSaved.add(id);
        })
        .catch(() => undefined)
        .finally(() => {
          busy = false;
        });
    },
    dispose() {},
  };
}

export interface SaveCommands {
  readonly hasSave: Signal<boolean>;
  /** 부팅 때: 저장된 모음 복원(이어하기 여부와 상관없이). */
  init(): Promise<void>;
  continueGame(): Promise<void>;
  exportSave(): Promise<Blob>;
  importSave(f: Blob): Promise<void>;
}

export function createSaveCommands(
  store: SaveStore | null,
  p: SaveParts,
  world: () => WorldView | undefined,
  resume: (t: ResumeTarget) => Promise<void>,
  hasSave: Signal<boolean>,
  detailAt: () => DetailAt | null = () => null,
): SaveCommands {
  let loaded: SaveData | null = null;
  return {
    hasSave,
    async init() {
      if (!store) return;
      loaded = await store.load().catch(() => null);
      if (!loaded) return;
      hasSave.value = true;
      // 더하기: 불러오는 사이 이미 걸은 만큼을 잃지 않는다(부팅에 한 번).
      p.walked.m += loaded.stats.walkedM;
      await applyCollection(loaded, p, store);
    },
    async continueGame() {
      const s = loaded ?? (await store?.load()) ?? null;
      const w = world();
      if (!s || !w) return;
      const c = w.sim.clock;
      if (c.mode === 'custom') c.setMode({ kind: 'custom', startMs: s.gameTimeMs, scale: c.timeScale as 1 });
      await resume(resumeTarget(s, detailAt()));
    },
    async exportSave() {
      const w = world();
      if (!w || !store) throw new Error('save: not ready');
      return exportBlob(snapshotOf(w, p), p, store);
    },
    async importSave(f) {
      if (!store) throw new Error('save: disabled in this mode');
      const x = await importFile(f, store);
      loaded = x.save;
      p.walked.m = x.save.stats.walkedM;
      await applyCollection(x.save, p, store);
      p.settings.value = x.settings;
      hasSave.value = true;
    },
  };
}
