// `?debug=1` 오버레이: FPS·백엔드·깊이·카메라 WF/고도·원점 재설정 횟수 + [O] 원점 재설정 강제 테스트(먼 곳 순간이동 → 복귀). see docs/modules/game.md
import type { GameSystem, GroundQuery, Logger } from '@sanpo/core';
import type { RenderService, RenderStats } from '@sanpo/render';
import type { StreamingStats } from '@sanpo/streaming';
import type { TraversalService } from '@sanpo/traversal';

/** 재설정 거리(2048 m, 01-architecture §7)의 2배 동쪽으로 → 확실히 재설정 2회(갈 때·올 때). */
export const REBASE_TEST_OFFSET_M = 4096;
/** 먼 곳에 머무는 시간(ms) — 빈 화면이 보였다 돌아오는 것을 눈으로 확인할 수 있게. */
export const REBASE_TEST_HOLD_MS = 1000;
export const REBASE_TEST_KEY = 'KeyO';
/** 오버레이 글자 갱신 주기(ms). */
const REFRESH_MS = 250;
/** 01-architecture §5: ui = phase 90. */
const OVERLAY_PHASE = 90;

const BACKEND_LABEL: Readonly<Record<RenderStats['backend'], string>> = { webgpu: 'WebGPU', webgl2: 'WebGL2' };

export interface DebugOverlayDeps {
  parent: HTMLElement;
  render: RenderService;
  /** 월드 로드 뒤에 생긴다(getter). */
  readonly streaming?: { stats(): StreamingStats } | undefined;
  traversal: TraversalService;
  ground: GroundQuery;
  log: Logger;
  /** 추가 안정 조건(머티리얼 적재·첫 품질 티어 결정 — boot가 월드 로드 뒤 채운다). 없으면 true. */
  settledExtra?: () => boolean;
  /** 단조 시계(ms). FPS는 FrameContext.dtReal(0.1 s 상한)이 아닌 실제 경과로 잰다. */
  now?: () => number;
}

export interface DebugOverlay {
  readonly system: GameSystem;
  /** 원점 재설정 강제: +4096 m 순간이동 → 1 s 후 원위치(같은 yaw·pitch). */
  rebaseTest(): Promise<void>;
  dispose(): void;
}

const fmt = (n: number, d = 1): string => n.toFixed(d).replace('-0.0', '0.0');

/** 스트리밍 한 줄: 레벨별 상주(L0/L1/L2/L3)·진행 중·HLOD 페이드. */
export function describeStreaming(st: StreamingStats | undefined, r: RenderStats): string {
  if (!st) return '스트리밍 대기(월드 로드 전)';
  const [l0, l1, l2, l3] = st.residentByLevel;
  return (
    `스트리밍 상주 L0 ${l0} · L1 ${l1} · L2 ${l2} · L3 ${l3} · 대기 ${st.queued} · fetch ${st.fetching} · 디코드 ${st.decoding} · ` +
    `실패 ${st.failures} · HLOD 부모 ${r.hlodParents} · 페이드 ${r.hlodFading}`
  );
}

/** 머티리얼 라이브러리 한 줄(M03-T01). */
export function describeMaterials(m: RenderStats['materials']): string {
  if (m.state === 'none' || m.state === 'failed') return `머티리얼 ${m.state}`;
  return `머티리얼 ${m.state} · ${m.layers}층 · ${fmt(m.downloadBytes / 1e6)} MB → GPU ${fmt(m.gpuBytes / 1e6)} MB · ${m.loadMs} ms`;
}

export function describeDebug(
  s: RenderStats,
  fps: number,
  t: TraversalService,
  groundY: number | undefined,
  st?: StreamingStats,
): string[] {
  const p = t.camera.posWF;
  const agl = groundY === undefined ? '지면 미적재' : `지면 위 ${fmt(p.y - groundY)} m`;
  const o = s.renderOriginWF;
  return [
    `FPS ${fmt(fps)} (${fmt(fps > 0 ? 1000 / fps : 0)} ms)`,
    `백엔드 ${BACKEND_LABEL[s.backend]} · 깊이 ${s.depth}`,
    `카메라 WF x ${fmt(p.x, 2)}  y ${fmt(p.y, 2)}  z ${fmt(p.z, 2)}`,
    `고도 T.P. ${fmt(p.y)} m · ${agl} · ${fmt(t.hud.speedKmh ?? 0)} km/h`,
    `원점 (${o.x}, ${o.y}, ${o.z}) · 재설정 ${s.originRebases}회`,
    `셀 ${s.cells} · draw ${s.drawCalls} · tris ${s.triangles.toLocaleString('en-US')}`,
    describeStreaming(st, s),
    describeMaterials(s.materials),
    `소품 ${s.props.visible}/${s.props.instances} · 풀 ${s.props.pools} · 나무 ${s.trees.visible}/${s.trees.instances} · ${s.trees.pools}${s.trees.ready ? '' : ' (에셋 대기)'} · 간판 ${s.signs.visible}/${s.signs.instances}${s.signs.ready ? '' : ' (대기)'} · 부착물 ${s.attach.visible}/${s.attach.instances}`,
    `날씨 비 ${s.weather.rain.density > 0 ? `${s.weather.rain.snow ? '눈' : '줄기'} ${s.weather.rain.count}·밀도 ${fmt(s.weather.rain.density, 2)}` : '없음'} · 젖음 ${fmt(s.weather.wetness, 2)} · 직사 ${fmt(s.weather.direct, 2)}`,
    `[클릭] 마우스 잠금 · WASD 이동 · E/Q 상승/하강 · 휠 속도 · Shift ×4 · [O] 원점 재설정 테스트`,
  ];
}

/**
 * e2e용 `data-*`. settled = HLOD 페이드 0 + 스트리밍 대기·받기·디코드·적용 대기 0 + extra(머티리얼·첫 품질 티어 — 화면 비교·입력 전 안정 조건).
 * mode = traversal 모드.
 */
function writeDataset(
  el: HTMLElement,
  s: RenderStats,
  st: StreamingStats | undefined,
  extra: boolean,
  mode: string,
): void {
  el.dataset.backend = s.backend;
  el.dataset.depth = s.depth;
  el.dataset.cells = String(s.cells);
  el.dataset.frames = String(s.frames);
  el.dataset.rebases = String(s.originRebases);
  el.dataset.mode = mode;
  const pending = st ? st.queued + st.fetching + st.decoding + st.pendingReady : 0;
  el.dataset.settled = String(s.hlodFading === 0 && pending === 0 && extra);
}

/** originRebases가 target에 닿을 때까지(프레임마다 확인, 최대 30 s) + 그 뒤 minMs만큼 더. */
async function untilRebases(render: DebugOverlayDeps['render'], target: number, minMs: number): Promise<void> {
  const t0 = performance.now();
  while (render.stats().originRebases < target && performance.now() - t0 < 30_000) {
    await new Promise((r) => requestAnimationFrame(r));
  }
  const left = minMs - (performance.now() - t0);
  if (left > 0) await new Promise((r) => setTimeout(r, left));
}

export function createDebugOverlay(deps: DebugOverlayDeps): DebugOverlay {
  const { render, traversal } = deps;
  const log = deps.log.child('debug');
  const el = deps.parent.ownerDocument.createElement('pre');
  el.className = 'debug-overlay';
  deps.parent.append(el);
  const now = deps.now ?? (() => performance.now());
  let windowStart = now();
  let frames = 0;
  let fps = 0;
  let busy = false;

  const refresh = (): void => {
    const s = render.stats();
    const p = traversal.camera.posWF;
    const st = deps.streaming?.stats();
    el.textContent = describeDebug(s, fps, traversal, deps.ground.groundHeightAt(p.x, p.z), st).join('\n');
    writeDataset(el, s, st, deps.settledExtra?.() ?? true, traversal.mode);
  };

  const rebaseTest = async (): Promise<void> => {
    if (busy) return;
    busy = true;
    const home = { ...traversal.camera.posWF };
    const yaw = traversal.player.yawRad;
    const start = render.stats().originRebases;
    log.info('rebase test: away', REBASE_TEST_OFFSET_M, 'm');
    await traversal.teleport({ ...home, x: home.x + REBASE_TEST_OFFSET_M }, yaw);
    // 시간이 아니라 재설정(= 멀리서 그린 프레임)을 기다린다 — 부하로 1 FPS 아래면 1 s 안에 한 프레임도 안 그려져 재설정이 없었다(e2e flaky).
    await untilRebases(render, start + 1, REBASE_TEST_HOLD_MS);
    await traversal.teleport(home, yaw);
    await untilRebases(render, start + 2, 0);
    log.info('rebase test: back', render.stats().originRebases, 'rebases');
    busy = false;
  };

  const win = deps.parent.ownerDocument.defaultView;
  const onKey = (e: KeyboardEvent): void => {
    if (e.code === REBASE_TEST_KEY && !e.repeat) void rebaseTest();
  };
  win?.addEventListener('keydown', onKey);

  const system: GameSystem = {
    id: 'debug/overlay',
    phase: OVERLAY_PHASE,
    update() {
      frames++;
      const t = now();
      if (t - windowStart < REFRESH_MS) return;
      fps = (frames * 1000) / (t - windowStart);
      windowStart = t;
      frames = 0;
      refresh();
    },
    dispose() {
      win?.removeEventListener('keydown', onKey);
      el.remove();
    },
  };
  refresh();
  return { system, rebaseTest, dispose: () => system.dispose() };
}
