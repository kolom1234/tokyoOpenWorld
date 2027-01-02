// createPhysics(08 §1·§9·§10): 워커(감독자) 또는 주입 전송 → init(앵커·SAB) → ready. 시스템 'physics'(phase 30)가 프레임마다
// step(메인 시계 targetS + 명령 묶음)을 보내고 스냅샷을 읽는다. pose()는 렌더 시각(지금 − 지연)으로 보간.
import type { CellKey, GameSystem, Vec3d, WorkerSupervisor } from '@sanpo/core';
import type {
  JoltBuild,
  PhysicsConfig,
  PhysicsDeps,
  PhysicsIsolation,
  PhysicsService,
  PhysicsTransport,
  Pose,
  RayHit,
} from '../api.ts';
import { cellApi, createTracking, type Tracking } from './host/cells-rays.ts';
import { type CommandQueue, createCommandQueue } from './host/command-queue.ts';
import { createHandles, type Handles } from './host/handles.ts';
import { createRecovery, emptyPose, type Recovery } from './host/recovery.ts';
import { createSnapshotHistory, readSab, type SnapshotHistory } from './host/snapshot-reader.ts';
import { createVehicleReader } from './host/vehicle-reader.ts';
import { type Command, FRAME_F64, type FromWorker, isIsolated, SNAPSHOT_BYTES, slotOf } from './protocol.ts';
import { sabViews } from './worker/snapshot-writer.ts';
import { PHYSICS_WORKER_URL } from './worker/url.ts';

/** 01-architecture §5 phase 표: physics = 30(traversal 20 뒤, traversalPost 35 앞). */
export const PHYSICS_PHASE = 30;

export const DEFAULT_PHYSICS_CONFIG: PhysicsConfig = {
  stepHz: 120,
  maxStepsPerTick: 4,
  interpolationDelayS: 1 / 60 + 1 / 120,
  isolation: 'auto',
  anchorGridM: 1024,
  rebaseDistanceM: 4096,
  cellBudgetMs: 3,
};

/** 08 §2: 앵커 = 첫 위치의 격자점(y = 0 — 도쿄 표고 < 100 m). */
export function anchorOf(p: Readonly<Vec3d>, gridM: number): Vec3d {
  // + 0: −0 → 0(격자점 비교·로그가 흔들리지 않게).
  return { x: Math.round(p.x / gridM) * gridM + 0, y: 0, z: Math.round(p.z / gridM) * gridM + 0 };
}

function workerTransport(supervisor: WorkerSupervisor): PhysicsTransport {
  const w = supervisor.spawn(
    'physics',
    // URL = Vite `?worker&url`(worker/url.ts) — apps/game이 부팅 때 같은 URL을 선로딩해 캐시에서 바로 뜬다(ADR-0120).
    () => new Worker(PHYSICS_WORKER_URL, { type: 'module', name: 'sanpo-physics' }),
  );
  return {
    post: (m, t) => void w.post(m, t),
    onMessage: (h) => w.onMessage(h),
    onRestart: (h) => void w.onRestart(h),
    terminate: () => w.terminate(),
  };
}

function isolationOf(mode: PhysicsConfig['isolation']): PhysicsIsolation {
  if (mode === 'shared') return typeof SharedArrayBuffer === 'function' ? 'shared' : 'degraded';
  return mode === 'auto' && isIsolated() ? 'shared' : 'degraded';
}

interface Link {
  readonly st: { ready: boolean; build: JoltBuild | null; initMs: number; seq: number };
  readonly ready: Promise<void>;
  off(): void;
}

/** 전송 메시지 처리. restarted = 워커가 다시 떴다(init을 보낸 직후 — 여기서 상태를 다시 넣는다). */
interface Handlers {
  restarted(): void;
  snapshot(f: Float64Array): void;
  cellLoaded(key: CellKey): void;
  rayHit(id: number, hit: RayHit | null): void;
}

function connect(
  transport: PhysicsTransport,
  init: () => void,
  on: Handlers,
  log: PhysicsDeps['log'],
  isolation: PhysicsIsolation,
): Link {
  const st = { ready: false, build: null as JoltBuild | null, initMs: 0, seq: 0 };
  let resolveReady: () => void = () => undefined;
  const ready = new Promise<void>((r) => {
    resolveReady = r;
  });
  const off = transport.onMessage((data) => {
    const m = data as FromWorker;
    if (m.t === 'ready') {
      Object.assign(st, { ready: true, build: m.build, initMs: m.initMs });
      log.info(`jolt ${m.build} ready in ${Math.round(m.initMs)} ms (${isolation})`);
      resolveReady();
    } else if (m.t === 'snapshot') on.snapshot(m.frame);
    else if (m.t === 'cellLoaded') on.cellLoaded(m.key);
    else if (m.t === 'rayHit') on.rayHit(m.id, m.hit);
    else if (m.t === 'warn') log.warn(m.message);
  });
  transport.onRestart?.(() => {
    st.ready = false;
    log.warn('physics worker restarted — re-init, restoring bodies and colliders');
    init();
    on.restarted();
  });
  init();
  return { st, ready, off };
}

/** 'physics'(phase 30): 준비되면 프레임마다 step 전송 + (SAB) 새 스냅샷 읽기. */
function createStepSystem(
  transport: PhysicsTransport,
  link: Link,
  queue: CommandQueue,
  beforeStep: () => void,
  now: () => number,
  views: ReturnType<typeof sabViews> | undefined,
  onSnapshot: (f: Float64Array) => void,
): GameSystem {
  const { st } = link;
  const scratch = new Float64Array(FRAME_F64);
  return {
    id: 'physics',
    phase: PHYSICS_PHASE,
    update() {
      if (!st.ready) return;
      beforeStep();
      transport.post({ t: 'step', targetS: now() / 1000, cmds: queue.drain() });
      const seq = views ? readSab(views.header, views.frames, st.seq, scratch) : null;
      if (seq !== null) {
        st.seq = seq;
        onSnapshot(scratch);
      }
    },
    dispose() {
      link.off();
      transport.post({ t: 'dispose' });
      transport.terminate();
    },
  };
}

type BodyApi = Pick<
  PhysicsService,
  'debugSpawnBox' | 'spawnCharacter' | 'setCharacterInput' | 'despawn' | 'teleport' | 'pose'
>;
type VehicleApi = Pick<PhysicsService, 'spawnVehicle' | 'setVehicleInput' | 'vehicleState' | 'setSurfaceWetness'>;

/** 플레이어 차량(M08-T01): 생성·입력 명령, 최신 스냅샷 차량 기록. */
function vehicleApi(queue: CommandQueue, handles: Handles, history: SnapshotHistory): VehicleApi {
  const reader = createVehicleReader(() => history.latest);
  return {
    spawnVehicle(kind, posWF, yaw, params) {
      const h = handles.alloc();
      reader.forget(h);
      queue.push({ c: 'vehicle', h, kind, posWF: { ...posWF }, yaw, params } as Command);
      return h;
    },
    setVehicleInput: (h, i) => queue.push({ c: 'vehInput', h, input: { ...i } }),
    vehicleState: (h) => reader.state(h),
    setSurfaceWetness: (w) => queue.push({ c: 'wetness', w }),
  };
}

function bodyApi(
  queue: CommandQueue,
  handles: Handles,
  history: SnapshotHistory,
  heldPose: Recovery['heldPose'],
  renderTimeS: () => number,
): BodyApi {
  const poses = new Map<number, Pose>();
  return {
    debugSpawnBox(posWF, half, dynamic) {
      const h = handles.alloc();
      queue.push({ c: 'box', h, posWF: { ...posWF }, half: { ...half }, dynamic });
      return h;
    },
    spawnCharacter(posWF, yaw) {
      const h = handles.alloc();
      queue.push({ c: 'character', h, posWF: { ...posWF }, yaw });
      return h;
    },
    setCharacterInput(h, i) {
      const moveWF = { x: i.moveWF.x, y: 0, z: i.moveWF.z };
      queue.push({
        c: 'charInput',
        h,
        moveWF,
        ...(i.yawRad === undefined ? {} : { yaw: i.yawRad }),
        ...(i.hold ? { hold: true } : {}),
      });
    },
    despawn(h) {
      handles.free(h);
      poses.delete(h);
      queue.push({ c: 'despawn', h });
    },
    teleport: (h, posWF, yaw) => queue.push({ c: 'teleport', h, posWF: { ...posWF }, yaw }),
    pose(h) {
      const p = poses.get(h) ?? emptyPose();
      poses.set(h, p);
      return history.sample(slotOf(h), h, renderTimeS(), p) || heldPose(h, p) ? p : undefined;
    },
  };
}

/** 일시정지 시계(M10 잔여): 멈춘 동안 물리 시각이 흐르지 않는다 — step 목표·보간 시각이 그대로라 워커는 스텝 0, 재개하면 멈춘 길이만큼 뒤로 민 시각에서 이어 간다(시간 건너뜀 없음). */
function pausableClock(raw: () => number): { now: () => number; setPaused: (on: boolean) => void } {
  let offset = 0;
  let pausedAt: number | null = null;
  return {
    now: () => (pausedAt ?? raw()) - offset,
    setPaused(on) {
      if (on && pausedAt === null) pausedAt = raw();
      else if (!on && pausedAt !== null) {
        offset += raw() - pausedAt;
        pausedAt = null;
      }
    },
  };
}

/** 워커 메시지 → 스냅샷·셀·레이 기록. 다시 떴으면 기록을 비우고 상태를 되살린 뒤 구독자(셀·직결 포트 배선)에게 알린다. */
function messageHandlers(
  history: SnapshotHistory,
  track: Tracking,
  recovery: Recovery,
): Handlers & Pick<PhysicsService, 'onRestart'> {
  const subs = new Set<() => void>();
  return {
    snapshot: (f) => history.push(f),
    cellLoaded: track.cellLoaded,
    rayHit: track.rayHit,
    restarted() {
      track.reset();
      recovery.restore();
      for (const h of subs) h();
    },
    onRestart(h) {
      subs.add(h);
      return () => void subs.delete(h);
    },
  };
}

export function createPhysics(deps: PhysicsDeps): PhysicsService {
  const cfg: PhysicsConfig = { ...DEFAULT_PHYSICS_CONFIG, ...deps.config };
  const clock = pausableClock(deps.now ?? (() => performance.now()));
  const now = clock.now;
  const isolation = isolationOf(cfg.isolation);
  const anchorWF = anchorOf(deps.originWF, cfg.anchorGridM);
  const rebase = { count: 0 };
  const sab = isolation === 'shared' ? new SharedArrayBuffer(SNAPSHOT_BYTES) : null;
  const transport = deps.transport ?? (deps.supervisor ? workerTransport(deps.supervisor) : undefined);
  if (!transport) throw new Error('physics: supervisor or transport required');
  const history = createSnapshotHistory();
  // 명령은 모두 복구 기억을 거친다 — 워커가 다시 뜨면 바디·정적 묶음·젖음을 같은 핸들로 되살린다(host/recovery.ts).
  const recovery = createRecovery(createCommandQueue(), history, () => now() / 1000);
  const queue = recovery.queue;
  const handles = createHandles();
  const track = createTracking();
  const init = (): void =>
    transport.post({
      t: 'init',
      sab,
      anchorWF,
      stepHz: cfg.stepHz,
      maxSteps: cfg.maxStepsPerTick,
      cellBudgetMs: cfg.cellBudgetMs,
    });
  const handlers = messageHandlers(history, track, recovery);
  const link = connect(transport, init, handlers, deps.log.child('physics'), isolation);
  const views = sab ? sabViews(sab) : undefined;
  const release = (): void => recovery.release(track.loaded);
  const system = createStepSystem(transport, link, queue, release, now, views, (f) => history.push(f));
  return {
    ready: link.ready,
    isolation,
    ...bodyApi(queue, handles, history, recovery.heldPose, () => now() / 1000 - cfg.interpolationDelayS),
    ...cellApi(transport, queue, track),
    ...vehicleApi(queue, handles, history),
    setFocus(p) {
      const d = Math.hypot(p.x - anchorWF.x, p.y - anchorWF.y, p.z - anchorWF.z);
      if (d <= cfg.rebaseDistanceM) return;
      Object.assign(anchorWF, anchorOf(p, cfg.anchorGridM));
      rebase.count++;
      queue.push({ c: 'rebase', anchorWF: { ...anchorWF } });
      deps.log.child('physics').info('anchor rebase', anchorWF);
    },
    connectKinematicSource: (port) => transport.post({ t: 'kinematicPort', port }, [port]),
    setTrainCars: (data) => queue.push({ c: 'trains', data }),
    setStaticGroup: (name, group) => queue.push({ c: 'statics', name, group }),
    setPaused: clock.setPaused,
    onRestart: handlers.onRestart,
    stats: () => ({ ...statsOf(history.latest, link.st, isolation, handles.count, anchorWF), rebases: rebase.count }),
    systems: () => [system],
    dispose: () => system.dispose(),
  };
}

function statsOf(
  f: Float64Array | undefined,
  st: Link['st'],
  isolation: PhysicsIsolation,
  bodies: number,
  anchorWF: Vec3d,
): ReturnType<PhysicsService['stats']> {
  return {
    ready: st.ready,
    isolation,
    build: st.build,
    steps: f?.[1] ?? 0,
    simTimeS: f?.[0] ?? 0,
    bodies,
    initMs: st.initMs,
    tickMs: f?.[3] ?? 0,
    anchorWF: { ...anchorWF },
    rebases: 0,
    colliderPending: f?.[4] ?? 0,
    colliderCells: f?.[5] ?? 0,
    loadTickMaxMs: f?.[6] ?? 0,
    loadTicksOver8Ms: f?.[7] ?? 0,
    kinematicBodies: f?.[8] ?? 0,
    kinematicFrames: f?.[9] ?? 0,
    trainBodies: f?.[10] ?? 0,
    staticGroups: f?.[11] ?? 0,
  };
}
