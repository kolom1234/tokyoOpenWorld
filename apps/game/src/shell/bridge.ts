// UiBridge 구현(M10-T01): 시그널(HUD 10 Hz·로딩·설정) + 명령(일시정지·시작·빠른 이동) + @sanpo/ui 마운트. 월드는 attach 뒤에 붙는다(그 전 명령은 무시).
// 게임 로직 없음 — traversal·sim·input 상태를 모으고 명령을 서비스 호출로 옮긴다. see docs/modules/game.md
import { type CellKey, type GameSystem, unpackCellKey, type Vec3d } from '@sanpo/core';
import { cellOf } from '@sanpo/geo';
import {
  type CreditsModel,
  type DiscoveryModel,
  effect,
  type HudModel,
  type LoadingModel,
  mountUi,
  type SettingsModel,
  type Signal,
  signal,
  type TravelPlace,
  type UiBridge,
  type UiHandle,
} from '@sanpo/ui';
import { creditText } from '../credits.ts';
import type { WorldView } from '../world-view.ts';
import { createAreaEdge, detailAreaOf } from './area-edge.ts';
import { createCommands, resumeAt, startPoints } from './commands.ts';
import { loadCredits } from './credits.ts';
import { hudStateOf, pushNotice, topPrompt } from './hud-state.ts';
import { INITIAL_LOADING, isEndStage, loadingOfBoot } from './loading.ts';
import { createMapSource, worldToMerc } from './map-source.ts';
import { createPause } from './pause.ts';
import { createPhoto, type PhotoControl } from './photo.ts';
import { createPlaceIndex, type PlaceIndex } from './places.ts';
import { createDiscovery, type DiscoveryState } from './pois.ts';
import {
  autosaveSystem,
  createSaveCommands,
  createSaveStore,
  type ResumeTarget,
  type SaveCommands,
  type SaveParts,
  type SaveStore,
} from './save.ts';
import { applySettings, loadSettings, saveSettings } from './settings.ts';
import { createTravelState, type TravelState } from './travel.ts';

const HUD_INTERVAL_S = 0.1;
const GROUND_SHOW_S = 0.2;
/** L0 셀 크기(m — 05 §1). */
const L0_CELL_M = 256;

export interface ShellOptions {
  menus: boolean;
  /** IndexedDB 세이브(자동 저장·이어하기 — 메뉴 모드). */
  save: boolean;
  storage: Storage | undefined;
  /** `?quality=`·골든뷰 = 티어 고정. */
  fixedQuality: boolean;
  fixedFov: boolean;
}

export interface Shell {
  readonly bridge: UiBridge;
  readonly ui: UiHandle;
  readonly loading: Signal<LoadingModel>;
  readonly settings: Signal<SettingsModel>;
  /** createWorldView 직후: 설정 적용·HUD·열기 단축키 배선. 반환 = 등록할 시스템. */
  attach(world: WorldView): GameSystem[];
  /** 월드 로드 뒤: 빌드 루트(지도 global/map.pmtiles·크레딧), 상세 구역 판정용 cells.idx(L0 셀 — shell/area-edge). */
  setWorld(baseUrl: string, buildId: string, cells?: ReadonlyMap<CellKey, unknown>): void;
  /** setWorld로 받은 빌드 id(오류 보고 — M11-T03), 전에는 null. */
  readonly buildId: string | null;
  readonly travel: TravelState;
  readonly discovery: DiscoveryState;
  readonly photo: PhotoControl;
  readonly save: SaveCommands;
  dispose(): void;
}

const EMPTY_HUD: HudModel = {
  mode: 'idle',
  place: null,
  timeMs: 0,
  weather: 'clear',
  tempC: null,
  prompt: null,
  notice: null,
  noticeSeq: 0,
  caption: null,
  captionSeq: 0,
  guide: null,
  drive: null,
  train: null,
  groundLoading: false,
  fade: 0,
  posWF: { x: 0, y: 0, z: 0 },
  yawRad: 0,
  gamepad: false,
  outsideArea: false,
};

function hudOf(doc: Document, w: WorldView, groundS: number, places: PlaceIndex, outside: boolean): HudModel {
  const s = hudStateOf(doc);
  const t = w.traversal;
  const p = t.player.posWF;
  return {
    ...EMPTY_HUD,
    mode: t.mode,
    place: places.at(p.x, p.z),
    tempC: w.sim.weather.params.temperatureC ?? null,
    drive: s.drive,
    train: s.train,
    timeMs: w.sim.clock.gameTimeMs,
    weather: w.sim.weather.stateId,
    prompt: topPrompt(s),
    notice: s.notice,
    noticeSeq: s.noticeSeq,
    caption: s.caption,
    captionSeq: s.captionSeq,
    guide: s.guide,
    groundLoading: groundS >= GROUND_SHOW_S,
    fade: s.fade ? 1 : 0,
    posWF: { x: p.x, y: p.y, z: p.z },
    yawRad: t.player.yawRad,
    gamepad: w.input.gamepadConnected,
    outsideArea: outside,
  };
}

/** 셀 meta.json → 지명 색인(이미 있으면 생략). */
function loadPlaces(w: WorldView, places: PlaceIndex, key: CellKey): void {
  const s = w.streaming;
  if (!s || places.has(key)) return;
  const { ix, iz } = unpackCellKey(key);
  // 빈 항목으로 먼저 표시(요청 중 중복 방지) → 메타가 오면 교체.
  places.add(key, ix * L0_CELL_M, iz * L0_CELL_M, { placeNames: [] });
  void s
    .requestSections(key, ['meta.json'])
    .then((r) => {
      if (r.meta) places.add(key, ix * L0_CELL_M, iz * L0_CELL_M, r.meta);
    })
    .catch(() => undefined);
}

/** live L0 셀 → meta.json placeNames 색인(해제되면 뺀다). 구독 전에 붙은 셀은 발밑 셀 보충(placesFallback)이 채운다. */
function watchPlaces(w: WorldView, places: PlaceIndex): true {
  w.wiring?.onCell((p) => {
    if (p.level === 0) loadPlaces(w, places, p.key);
  });
  w.streaming?.onEvicted((key) => places.remove(key));
  return true;
}

/** HUD 시그널을 10 Hz로(바뀐 값만) + 로딩 단계 + 열기 단축키(지도·포토·일시정지). */
/** setWorld로 받은 월드 정보(크레딧·오류 보고·상세 구역 판정). */
interface LoadedRefs {
  buildId: string | null;
  base: string | null;
  /** 이 위치(WF m)에 상세(L0) 셀이 있는가 — setWorld 전에는 null(구역 밖 안내 없음). */
  detailAt: ((x: number, z: number) => boolean) | null;
}

function hudSystem(
  doc: Document,
  w: WorldView,
  shell: Shell,
  hud: Signal<HudModel>,
  detailAt: () => LoadedRefs['detailAt'],
): GameSystem {
  let acc = HUD_INTERVAL_S;
  let groundS = 0;
  let prevTop = '';
  let sig = '';
  const places = createPlaceIndex();
  const edge = createAreaEdge();
  let clockMs = 0;
  let watching = false;
  return {
    id: 'shell.hud',
    phase: 96,
    update(f) {
      clockMs += f.dtReal * 1000;
      groundS = w.traversal.hud.groundLoading ? groundS + f.dtReal : 0;
      if (!watching && w.wiring && w.streaming) watching = watchPlaces(w, places);
      const p = w.traversal.player.posWF;
      if (watching && acc === 0) loadPlaces(w, places, cellOf(0, p.x, p.z));
      if (!isEndStage(shell.loading.peek().stage)) {
        const st = w.bootStage();
        shell.loading.value = { ...shell.loading.peek(), ...loadingOfBoot(st.boot, st.live) };
      }
      // HUD로 막 돌아온 프레임은 건너뛴다 — 포토 모드(입력 켜짐)를 닫은 Esc가 같은 프레임 일시정지로 새지 않게.
      const top = shell.ui.screen.peek();
      const settled = top === 'hud' && prevTop === 'hud';
      prevTop = top;
      if (settled && w.input.enabled) {
        const a = w.input.state;
        if (a.justPressed('pause')) shell.ui.open('pause');
        else if (a.justPressed('map')) shell.ui.open('map');
        else if (a.justPressed('photo')) shell.ui.open('photo');
      }
      acc += f.dtReal;
      if (acc < HUD_INTERVAL_S) return;
      acc = 0;
      // 상세 구역 밖(L0 셀 없음 — 원경 단순 모델만): 나가는 순간 알림 1번, 밖에 있는 동안 미니맵 표식(shell/area-edge).
      const outside = detailAt()?.(p.x, p.z) === false;
      if (edge.update(outside, clockMs)) pushNotice(doc, { key: 'hud.notice.outsideArea' });
      const h = hudOf(doc, w, groundS, places, outside);
      // 위치·시각은 매번 바뀐다 — 미니맵용 0.1 m·0.01 rad·1분 단위만 비교(움직이면 10 Hz, 멈추면 갱신 없음).
      const key = JSON.stringify({
        ...h,
        posWF: [Math.round(h.posWF.x * 10), Math.round(h.posWF.z * 10)],
        yawRad: Math.round(h.yawRad * 100),
        timeMs: Math.floor(h.timeMs / 60_000),
      });
      if (key === sig) return;
      sig = key;
      hud.value = h;
    },
    dispose() {},
  };
}

/** 설정이 바뀔 때마다 서비스에 적용하고 저장(첫 적용은 저장 안 함). */
function settingsEffect(w: WorldView, settings: Signal<SettingsModel>, opts: ShellOptions): () => void {
  let prev: SettingsModel | undefined;
  const targets = {
    render: w.render,
    traversal: w.traversal,
    input: w.input,
    audio: () => w.audio,
    fixedQuality: opts.fixedQuality,
    fixedFov: opts.fixedFov,
  };
  return effect(() => {
    const s = settings.value;
    applySettings(targets, s, prev);
    if (prev) saveSettings(opts.storage, s);
    prev = s;
  });
}

/** 셸 부품(일시정지·빠른 이동·지도·도감·포토) — 월드는 getter(attach 뒤). */
function createParts(doc: Document, settings: Signal<SettingsModel>, world: () => WorldView | undefined) {
  const places = signal<readonly TravelPlace[]>([]);
  const travel = createTravelState(places);
  const discoveries = signal<readonly DiscoveryModel[]>([]);
  // 빠른 이동 목표 = 발견한 자리(명소 좌표는 건물 한가운데일 수 있다 — 도쿄 체육관 실측).
  const discovery = createDiscovery(doc, discoveries, (e, at) => travel.addPoi(e.id, e.name, at));
  return {
    pause: createPause(doc, world),
    places,
    travel,
    map: createMapSource(),
    discoveries,
    discovery,
    photo: createPhoto(doc, world, discovery, () => settings.peek().fovDeg),
  };
}

/** attach 때 등록하는 시스템(HUD·빠른 이동 발견·명소 발견). */
function systemsOf(
  doc: Document,
  w: WorldView,
  shell: Shell,
  hud: Signal<HudModel>,
  detailAt: () => LoadedRefs['detailAt'],
): GameSystem[] {
  return [
    hudSystem(doc, w, shell, hud, detailAt),
    shell.travel.system(() => w.traversal.player.posWF),
    shell.discovery.system({
      player: () => w.traversal.player.posWF,
      mode: () => w.traversal.mode,
      timeMs: () => w.sim.clock.gameTimeMs,
      weather: () => w.sim.weather.stateId,
    }),
  ];
}

/** 저장된 설정 또는 기본(브라우저 언어·OS 모션 줄이기). */
function initialSettings(doc: Document, storage: Storage | undefined): SettingsModel {
  const win = doc.defaultView;
  return loadSettings(storage, win?.navigator.languages, win?.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
}

/** 세이브 명령 — 이어하기 = 저장 모드 그대로, 구역 판정(cells.idx)은 월드 적재 뒤. */
function saveCommandsOf(
  doc: Document,
  store: SaveStore | null,
  parts: SaveParts,
  world: () => WorldView | undefined,
  loaded: LoadedRefs,
): SaveCommands {
  const resume = (t: ResumeTarget) => resumeAt(doc, world(), t, loaded.detailAt);
  return createSaveCommands(store, parts, world, resume, signal(false), () => loaded.detailAt);
}

export function createShell(doc: Document, root: HTMLElement, opts: ShellOptions): Shell {
  const settings = signal(initialSettings(doc, opts.storage));
  const loading = signal<LoadingModel>(INITIAL_LOADING);
  const hud = signal<HudModel>(EMPTY_HUD);
  let world: WorldView | undefined;
  const { pause, places, travel, map, discoveries, discovery, photo } = createParts(doc, settings, () => world);
  const store = opts.save ? createSaveStore() : null;
  const parts: SaveParts = { discovery, travel, photo, settings, walked: { m: 0 } };
  const loaded: LoadedRefs = { buildId: null, base: null, detailAt: null };
  const save = saveCommandsOf(doc, store, parts, () => world, loaded);
  void save.init();
  const bridge: UiBridge = {
    hud,
    loading,
    discoveries,
    places,
    settings,
    hasSave: save.hasSave,
    startPoints: startPoints(),
    credits: (): Promise<CreditsModel> => loadCredits(loaded.buildId, loaded.base),
    photoCredit: creditText(),
    worldToMap: (p: Vec3d) => worldToMerc(p),
    map,
    photoUrl: (id) => photo.photoUrl(id),
    commands: createCommands({ doc, world: () => world, pause, travel, photo, save }),
  };
  const ui = mountUi(root, bridge, { menus: opts.menus });
  const offs: (() => void)[] = [];
  const shell: Shell = {
    bridge,
    ui,
    loading,
    settings,
    travel,
    discovery,
    photo,
    save,
    get buildId() {
      return loaded.buildId;
    },
    attach(w) {
      world = w;
      offs.push(settingsEffect(w, settings, opts), pause.autoPause(ui, opts.menus));
      const extra = store ? [autosaveSystem(w, parts, store, () => ui.screen.peek() === 'hud')] : [];
      return [...systemsOf(doc, w, shell, hud, () => loaded.detailAt), ...extra];
    },
    setWorld(baseUrl, id, cells) {
      Object.assign(loaded, { buildId: id, base: baseUrl, detailAt: cells ? detailAreaOf(cells) : null });
      map.setBase(baseUrl);
    },
    dispose() {
      for (const off of offs) off();
      ui.dispose();
    },
  };
  return shell;
}
