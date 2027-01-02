// 첫 표시 뒤 적재(world-view에서 분리 — 400줄 한도): 머티리얼·아바타·나무·간판·군중(sim.worker + 군중 팩)·신호 램프. 실패하면 그 요소 없이 계속.
// see docs/modules/game.md §부트 시퀀스

import type { AudioService } from '@sanpo/audio';
import type { GameSystem, GroundQuery, Logger, Vec3d, WorkerSupervisor } from '@sanpo/core';
import type { PhysicsService } from '@sanpo/physics';
import type { AvatarAssetUrls, CrowdAssetUrls, RenderService, SignageAssetUrls, TreeAssetUrls } from '@sanpo/render';
import type { CrowdParams, SimService, TrafficParams } from '@sanpo/sim';
import type { StreamingService } from '@sanpo/streaming';
/** 월드 로드 뒤 생기는 것들(getter로 노출). */
import type { HazardCircle, LandingResult } from '@sanpo/traversal';
import CROWD_PARAMS from '../../../content/sim/crowd.json';
import SIGNAL_PLANS from '../../../content/sim/signal-plans.json';
import TRAFFIC_PARAMS from '../../../content/sim/traffic.json';
import type { BootStage } from './boot-progress.ts';
import type { TrainLcdData } from './train-lcd.ts';
import type { PlayerCars } from './vehicles/player-cars.ts';
import type { StreamingPhysicsWiring } from './wiring/streaming-physics.ts';
import type { StreamingRenderWiring } from './wiring/streaming-render.ts';
import type { StreamingSimWiring } from './wiring/streaming-sim.ts';
import type { LoadedWorld } from './world-load.ts';

export interface LateState {
  streaming?: StreamingService;
  wiring?: StreamingRenderWiring;
  /** 첫 표시(commitStaged) 뒤 풀림 — 첫 표시 선컴파일과 다투는 일(플레이어 탈것 셰이더 등)을 미룬다. */
  shown?: Promise<void>;
  /** 오디오(M09-T04, world-audio.ts). */
  audio?: AudioService | undefined;
  physics?: PhysicsService;
  physicsWiring?: StreamingPhysicsWiring;
  materialsSettled: boolean;
  avatarSettled: boolean;
  treesSettled: boolean;
  signsSettled: boolean;
  /** 군중 팩 적재가 끝났거나(성공·실패) 군중 없음(골든뷰 안정 조건, M06-T07). */
  crowdSettled: boolean;
  /** 철도 적재·열차 선컴파일 끝(성공·실패·없음 — M07-T03). */
  trainsSettled: boolean;
  /** 적재된 철도(M07-T05 차내 안내 화면 — 역·노선 이름). */
  rail?: TrainLcdData;
  /** streaming → sim nav(M06-T03). 군중 off면 없음. */
  simWiring?: StreamingSimWiring;
  /** startStreaming이 만든 워커 감독자(sim.worker도 같이 — M06-T01). */
  supervisor?: WorkerSupervisor;
  /** 부팅 준비 단계(bootProgress): 선컴파일 글·스폰 셀 목록·끝남. */
  boot: BootStage;
  /** freecam G 카메라 아래 내리기(ADR-0083 — world-extras가 물리·역 격자·차선으로). */
  landing?: (cameraWF: Readonly<Vec3d>) => Promise<LandingResult>;
  /** 플레이어 차(M08-T01 — world-extras). traversal `vehicles`가 읽는다. */
  cars?: PlayerCars;
  /** 이 위치에 상세(L0) 셀이 있는가(cells.idx — showWorld 때). traversal `detailAt`이 읽는다. */
  detailAt?: (x: number, z: number) => boolean;
  /** AEB 위험물(M08-T02 — world-extras 차량 배선). */
  hazards?: (center: Readonly<Vec3d>, radiusM: number) => HazardCircle[];
}

/** 텍스처는 첫 표시 뒤(초기 다운로드 예산 밖, 14 §2). 실패하면 평균색으로 계속. */
export function loadMaterialsLater(
  render: RenderService,
  url: string | undefined,
  late: LateState,
  log: Logger,
  landcoverUrl?: string,
): void {
  // 원경 지면 분류(M12-T04)도 같은 "머티리얼 안정" 조건 — 골든뷰가 단색 원경 지면으로 찍히지 않게.
  const jobs: Promise<unknown>[] = [];
  if (url !== undefined) jobs.push(render.loadMaterials(url).catch((e: unknown) => log.warn('materials', e)));
  if (landcoverUrl !== undefined)
    jobs.push(render.loadLandcover(landcoverUrl).catch((e: unknown) => log.warn('landcover', e)));
  void Promise.allSettled(jobs).then(() => {
    late.materialsSettled = true;
  });
}

/** 군중 팩 뒤에 시작하는 적재(ADR-0121): 머티리얼·지면 분류(≈ 27 MB)·나무(≈ 1.5 MB)·간판. */
export function loadAfterCrowd(
  render: RenderService,
  urls: { materials?: string | undefined; landcover?: string | undefined },
  late: LateState,
  log: Logger,
  o: { trees: boolean },
  gate: Promise<unknown>,
): void {
  if (!o.trees) late.treesSettled = true;
  void gate.then(() => {
    loadMaterialsLater(render, urls.materials, late, log, urls.landcover);
    if (o.trees) loadTreesLater(render, late, log);
    loadSignageLater(render, late, log);
  });
}

/** 군중 팩을 기다리는 최대 시간(ADR-0121) — 넘으면 머티리얼도 함께 받는다. */
export const CROWD_FIRST_MAX_MS = 45_000;

/**
 * 군중 팩(≈ 3.7 MB)이 먼저 — 느린 망에서 배경 셀·머티리얼과 겹치면 사람이 걷기 진입 뒤 1분 넘게 늦게 나왔다(ADR-0121).
 * 군중 팩이 끝나거나 maxMs가 지나면 풀린다.
 */
export function afterCrowdPack(crowdPack: Promise<unknown>, maxMs = CROWD_FIRST_MAX_MS): Promise<void> {
  return Promise.race([crowdPack, new Promise((r) => setTimeout(r, maxMs))]).then(() => undefined);
}

/** 플레이어 아바타(파이프라인 `characters`, Microsoft Rocketbox MIT — ADR-0057). Vite가 해시 에셋으로 만든다(/assets/*, immutable). */
export const AVATAR_URLS: AvatarAssetUrls = {
  glb: new URL('./assets/characters/avatar-rb.glb', import.meta.url).href,
  texture: new URL('./assets/characters/avatar-rb.ktx2', import.meta.url).href,
};

/** 아바타 모델도 첫 표시 뒤(초기 다운로드 예산 밖). 실패하면 절차 마네킹. */
export function loadAvatarLater(render: RenderService, late: LateState, log: Logger): void {
  void render
    .loadAvatar(AVATAR_URLS)
    .catch((e: unknown) => log.warn('avatar', e))
    .finally(() => {
      late.avatarSettled = true;
    });
}

/** 나무 에셋(파이프라인 `trees` — ez-tree 수종·자체 잎·임포스터 아틀라스, ADR-0052). Vite 해시 에셋. */
export const TREE_URLS: TreeAssetUrls = {
  manifest: new URL('./assets/trees/trees.json', import.meta.url).href,
  glb: new URL('./assets/trees/trees.glb', import.meta.url).href,
  leaves: new URL('./assets/trees/leaves.png', import.meta.url).href,
  impostor: new URL('./assets/trees/impostor-color.png', import.meta.url).href,
};

/** 간판 아틀라스(파이프라인 `signage` — 가상 브랜드, ADR-0054). Vite 해시 에셋. */
export const SIGNAGE_URLS: SignageAssetUrls = {
  atlas: new URL('./assets/signage/atlas.png', import.meta.url).href,
};

/** 군중 팩(파이프라인 `characters` 군중 — Rocketbox 베이스 12종, ADR-0057). Vite 해시 에셋. */
export const CROWD_URLS: CrowdAssetUrls = {
  manifest: new URL('./assets/characters/crowd.json', import.meta.url).href,
  bin: new URL('./assets/characters/crowd.bin', import.meta.url).href,
  texture: new URL('./assets/characters/crowd.ktx2', import.meta.url).href,
};

/** 군중 모드(`?crowd=`): agents(기본) | dummy | scramble(agents + 시험 장면) | off. */
export type CrowdMode = 'agents' | 'dummy' | 'scramble' | 'off';

/** 스크램블 시험 장면(M06-T03 수락): 신호 계획 첫 사이트(渋谷スクランブル) 반경 45 m 횡단 대기점에 250명. */
const SCRAMBLE_SCENE = { radius: 45, count: 250 };

/**
 * 군중: 첫 표시 뒤 sim.worker 시작(agents = DetourCrowd tier A, dummy = 원형 걷기) → render.pedestrians 연결 → 군중 팩 적재(≈ 3.9 MB). 실패 = 군중 없이.
 * 교통(M06-T05·T06): 같은 워커 — 차량 SAB → render.vehicles, sim ↔ physics 직결 포트.
 * 돌려주는 약속 = 군중 팩 적재가 끝남(성공·실패 무관, 워커가 없으면 바로) — 머티리얼이 그 뒤에 받는다(ADR-0121).
 */
export function startCrowdLater(
  v: { render: RenderService; sim: SimService; ground: GroundQuery; late: LateState },
  world: LoadedWorld,
  o: { mode: Exclude<CrowdMode, 'off'>; traffic: boolean },
  log: Logger,
): Promise<void> {
  const mode = o.mode;
  const s = world.spawnWF;
  const centerWF = { x: s.x, y: v.ground.groundHeightAt(s.x, s.z) ?? s.y, z: s.z };
  const supervisor = v.late.supervisor;
  const crowd = CROWD_PARAMS as unknown as CrowdParams;
  const buf = supervisor
    ? v.sim.startWorker({
        supervisor,
        crowd,
        centerWF,
        mode: mode === 'dummy' ? 'dummy' : 'agents',
        ...(o.traffic ? { traffic: TRAFFIC_PARAMS as unknown as TrafficParams } : {}),
      })
    : undefined;
  if (!buf) {
    v.late.crowdSettled = true;
    return Promise.resolve();
  }
  v.render.pedestrians.bindShared(buf);
  // 차량(M06-T06): 교통 SAB → render 차량 레이어, sim → physics 직결 포트(플레이어 60 m 안 키네마틱 바디).
  const traffic = v.sim.outputs().traffic;
  if (traffic) void v.render.vehicles.bindShared(traffic).catch((e: unknown) => log.warn('vehicles', e));
  const physics = v.late.physics;
  if (physics) {
    const link = (): void => v.sim.connectPhysics((port) => physics.connectKinematicSource(port));
    link();
    // 물리 워커가 다시 뜨면 포트도 새로(옛 포트는 죽은 워커와 함께 사라졌다).
    physics.onRestart(link);
  }
  const pack = v.render
    .loadCrowd(CROWD_URLS)
    .catch((e: unknown) => log.warn('crowd', e))
    .finally(() => {
      v.late.crowdSettled = true;
    });
  const c = SIGNAL_PLANS.sites[0]?.centerWF;
  if (mode === 'scramble' && c?.[0] !== undefined && c[1] !== undefined)
    v.sim.crowdScenario({ x: c[0], y: 0, z: c[1] }, SCRAMBLE_SCENE.radius, SCRAMBLE_SCENE.count);
  return pack;
}

/** 원경 군중 밀도(M06-T04): 1 s마다 sim 군중 수(A + B) ÷ 목표 최대(maxA + maxB) → render 원경 스프라이트(시간대·날씨가 원경에도). */
export function crowdFarDensitySystem(sim: SimService, render: RenderService): GameSystem {
  const a = (CROWD_PARAMS as unknown as CrowdParams).agents;
  const max = a ? a.maxA + a.maxB : 0;
  let acc = 0;
  return {
    id: 'wiring/crowd-far-density',
    phase: 66,
    update(f) {
      acc += f.dtReal;
      if (acc < 1 || max === 0) return;
      acc = 0;
      const c = sim.workerStats()?.crowd;
      if (c) render.pedestrians.setFarDensity((c.agents + c.flow) / max);
    },
    dispose() {},
  };
}

/** 신호 램프(M06-T02): sim 상태 → 램프 값. 보행 녹색 점멸 = 0.5 s 켜짐/꺼짐(실시간 — 정지 시계에서도 깜빡임). */
export function signalLampsOf(sim: SimService): (code: number) => number {
  const VEH = { R: 1, Y: 2, G: 3 } as const;
  return (code) => {
    const s = sim.signalStateAt(code);
    if (code % 4 < 2) return VEH[s.vehicle];
    const blink = Math.floor(performance.now() / 500) % 2 === 0;
    return 4 * (s.ped === 'D' ? 1 : s.ped === 'W' || blink ? 2 : 0);
  };
}

/** 간판도 첫 표시 뒤(≈ 0.25 MB). 실패하면 무지 간판·간판 인스턴스 없이. */
export function loadSignageLater(render: RenderService, late: LateState, log: Logger): void {
  void render
    .loadSignage(SIGNAGE_URLS)
    .catch((e: unknown) => log.warn('signage', e))
    .finally(() => {
      late.signsSettled = true;
    });
}

/** 나무도 첫 표시 뒤(초기 다운로드 밖, ≈ 1.6 MB). 실패하면 나무 없이. */
export function loadTreesLater(render: RenderService, late: LateState, log: Logger): void {
  void render
    .loadTrees(TREE_URLS)
    .catch((e: unknown) => log.warn('trees', e))
    .finally(() => {
      late.treesSettled = true;
    });
}
