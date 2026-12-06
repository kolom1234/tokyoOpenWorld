// @sanpo/traversal 공개 계약: 컨텍스트·모드·서비스. freecam(M01-T06) + walk(M04-T03, physics 필요). see docs/modules/traversal.md, docs/09-traversal.md §6
import type {
  AvatarState,
  CameraState,
  DeepPartial,
  EventBus,
  FrameContext,
  GroundQuery,
  I18nKey,
  InterestPoint,
  Logger,
  ModeId,
  PlayerState,
  SystemProvider,
  TrainCarPose,
  TrainInfo,
  TrainRideInfo,
  Vec3,
  Vec3d,
} from '@sanpo/core';
import type { InputService } from '@sanpo/input';
import type { BodyHandle, PhysicsService } from '@sanpo/physics';

/**
 * 모드 컨텍스트. physics가 없으면 `requires: ['physics']` 모드(walk…) 진입 불가 — freecam만.
 * 요구조건은 전환 요청 때마다 다시 본다(월드 로드 뒤 생기는 physics는 getter로 넘긴다).
 */
export interface TraversalContext {
  input: InputService;
  bus: EventBus;
  log: Logger;
  ground: GroundQuery;
  physics?: PhysicsService | undefined;
  trains?: () => ReadonlyArray<TrainInfo>;
  /** 운행 중 트립 칸 자세(M07-T05 — 탑승 카메라·승차 판정·하차 위치). */
  trainCar?: (tripId: string, car: number) => TrainCarPose | undefined;
  /** 탑승 트립 정보(다음 역·도착 예정·문 쪽·마지막 정차). */
  trainRide?: (tripId: string) => TrainRideInfo | undefined;
  /** 게임 시계 점프(빨리감기 — 열차는 시각의 순수 함수라 바로 재배치된다). */
  jumpClock?: (gameMs: number) => void;
  /**
   * freecam G(ADR-0083): 카메라 위치 아래 걸을 수 있는 안전한 자리(발 WF) 또는 못 내리는 이유. 게임이 물리 레이·승강장·선로·차선·건물 판정으로 구현.
   * 없으면 G = 'not-ready'.
   */
  landing?: (cameraWF: Readonly<Vec3d>) => Promise<LandingResult>;
  /** 탈 수 있는 차(M08-T01 — 카셰어에 세운 차·내린 차): walk 중 운전석 문 앞 + F → drive. 게임 배선이 물리 포즈로. */
  vehicles?: () => ReadonlyArray<EnterableVehicle>;
  /**
   * 주변 위험물(M08-T02 AEB): centerWF 반경 안 보행자(지금 + 0.5·1 s 뒤 예측)·자전거·교통 차(차체를 덮는 원들). 게임이 sim 출력 버퍼로.
   * 없으면 AEB 없음(단위 테스트·물리만).
   */
  hazards?: (centerWF: Readonly<Vec3d>, radiusM: number) => ReadonlyArray<HazardCircle>;
  /**
   * 이 위치(WF m)에 상세(L0) 셀이 있는가 — 게임이 cells.idx로. false인 곳에선 walk가 착지 탐색을 하지 않는다(충돌체가 영영 없어
   * 탐색이 끝나지 않고 입력이 막혔다 — 2026-12-06): 몸이 있으면 몸으로 돌아가고, 없으면 freecam으로 되돌린다. 없으면 판정 안 함.
   */
  detailAt?: (xWF: number, zWF: number) => boolean;
}

/** 위험물 원(WF xz, 반경 m). */
export interface HazardCircle {
  x: number;
  z: number;
  r: number;
  /** ped = 보행자(정지 중 출발도 막는다), 없으면 차·물체(달릴 때만 AEB). */
  kind?: 'ped';
}

/** walk에서 F로 탈 수 있는 차(차체 바닥 중심 WF·방위 — 운전석 문 = driveSide 쪽). */
export interface EnterableVehicle {
  vehicle: BodyHandle;
  kind: 'sedan' | 'bicycle';
  posWF: Vec3d;
  yawRad: number;
  driveSide: 'right' | 'left';
}

/** 카메라 아래 내리기 실패 이유(HUD 문구는 게임). */
export type LandingFailReason = 'not-ready' | 'no-ground' | 'building' | 'track' | 'road' | 'blocked' | 'steep';
export type LandingResult = { ok: true; posWF: Vec3d } | { ok: false; reason: LandingFailReason };
/** HUD: 내리기 진행(seq = 시도 번호 — 배선이 바뀔 때만 알림). */
export interface LandingHud {
  seq: number;
  state: 'searching' | 'failed';
  reason?: LandingFailReason;
}

/** 열차 탑승 시점(09 §2 train): 서기(문 옆)·좌석·전면 전망(선두 운전실). */
export type TrainView = 'standing' | 'seated' | 'frontView';
/** train 진입: 트립·칸(기본 = 가운데)·시점(기본 standing). */
export interface TrainParams {
  tripId: string;
  car?: number;
  view?: TrainView;
}
/** 열차 HUD·차내 안내 화면(M07-T05): 다음 역·정차 역·문 쪽(진행 방향 왼쪽 −1)·도착까지 s·안내(경계역 하차)·빨리감기 중. */
export interface TrainHud {
  tripId: string;
  lineId: string;
  routeId: string;
  heading: string;
  view: TrainView;
  car: number;
  stoppedAtStationId: string | null;
  nextStationId: string | null;
  doorSide: -1 | 0 | 1;
  arrivalInS: number | null;
  /** mvpEdge = 이 앞 미개방 구역 — 곧 자동 하차. */
  notice: 'mvpEdge' | null;
  skipping: boolean;
}
/** 운전 시점(09 §2 drive): 추적(뒤 5.5 m)·운전석(우핸들 — 오른쪽 좌석 눈높이). V 순환. */
export type DriveView = 'chase' | 'cockpit';
/**
 * drive 진입(M08-T01): 이미 만든 물리 차량(게임이 spawnVehicle — 카셰어·소환)을 운전한다. driveSide = 운전석 쪽(하차 쪽, 기본 right — 우핸들).
 * 다시 진입(freecam C 복귀 등)하면서 params가 없으면 같은 차.
 */
export interface DriveParams {
  vehicle: BodyHandle;
  /** sedan = drive 모드, bicycle = cycle 모드(M08-T03). */
  kind: 'sedan' | 'bicycle';
  driveSide?: 'right' | 'left';
  view?: DriveView;
}
/** 운전 HUD(M08-T01 — 계기판): 기어 = 'R' | 'N' | '1'…, indicator −1 왼·1 오른, exit = 하차 상태(moving = 멈춰야 함, blocked = 내릴 자리 없음). */
export interface DriveHud {
  vehicle: BodyHandle;
  kind: 'sedan' | 'bicycle';
  view: DriveView;
  speedKmh: number;
  rpm: number;
  gear: string;
  lights: boolean;
  indicator: -1 | 0 | 1;
  braking: boolean;
  reversing: boolean;
  abs: boolean;
  tcs: boolean;
  /** 자동 긴급 제동 중(보행자·자전거·차가 진행 통로 안 — M08-T02). */
  aeb: boolean;
  /** 보도 위(바퀴가 보도 재질) — 10 km/h 서행. */
  sidewalk: boolean;
  exit: 'ready' | 'moving' | 'searching' | 'blocked';
  /** 자전거 벨 누른 횟수(B — 바뀌면 울림). */
  bell: number;
}
export interface HudHints {
  promptKey?: I18nKey;
  speedKmh?: number;
  nextStationId?: string;
  gear?: string;
  rpm?: number;
  /** 발밑·앞 셀 콜라이더 적재 대기(이동 멈춤 — 08 §4 groundMissing, M04-T06). */
  groundLoading?: boolean;
  /** 열차 탑승 중(M07-T05). */
  train?: TrainHud;
  /** 화면 페이드 0..1(빨리감기 등 — 게임 배선이 검은 막으로). */
  fade?: number;
  /** freecam G 카메라 아래 내리기(ADR-0083). 성공하면 walk로 바뀌어 사라진다. */
  landing?: LandingHud;
  /** walk: 지금 F로 탈 수 있는 열차(칸 안 또는 문 열린 칸의 문 앞 1.3 m)가 있다(ADR-0084). */
  boardable?: boolean;
  /** drive 중 계기판·등화(M08-T01). */
  drive?: DriveHud;
  /** walk: 지금 F로 탈 수 있는 차(운전석 문 앞 — M08-T01). */
  enterable?: 'sedan' | 'bicycle';
}
/** 플레이어 바디가 있는 모드(walk…)의 출력. 없으면 카메라 위치·방위를 플레이어로 본다(freecam). */
export interface ModePlayer {
  posWF: Vec3d;
  velWF: Vec3;
  yawRad: number;
}
export interface ModeOutput {
  camera: CameraState;
  interest: InterestPoint[];
  hud: HudHints;
  player?: ModePlayer;
  /** 바디가 있는 모드의 아바타(없으면 마지막 아바타를 대기 자세로 유지 — freecam에서 세워 둔 바디). */
  avatar?: AvatarState;
  /** 모드가 스스로 다른 모드로(열차 하차 → walk 등, M07-T05) — 서비스가 이번 프레임 출력 뒤 요청. */
  next?: { mode: ModeId; params?: unknown };
}
export type ModeRequirement = 'physics' | 'trains';
export interface TraversalMode {
  readonly id: ModeId;
  readonly requires: ReadonlyArray<ModeRequirement>;
  enter(ctx: TraversalContext, from: ModeId, params?: unknown): void;
  update(frame: FrameContext, ctx: TraversalContext): ModeOutput;
  exit(ctx: TraversalContext, to: ModeId): void;
  /** 즉시 위치 이동(모드 유지). 없으면 teleport는 이 모드에서 무시된다. */
  teleport?(posWF: Readonly<Vec3d>, yawRad: number): void;
}
/** freecam 진입 파라미터(없으면 직전 포즈 유지). yaw: +Y축 반시계(위에서 봄), 0 = −Z(도북). pitch: 위 +. */
export interface FreecamParams {
  posWF: Vec3d;
  yawRad: number;
  pitchRad: number;
}
export interface FreecamSettings {
  /** 관성 감쇠(1/s) — 목표 속도로 수렴하는 지수 계수(09 §3 FreeRig). */
  dampingPerS: number;
  minSpeedMs: number;
  maxSpeedMs: number;
  startSpeedMs: number;
  /** 휠 1노치당 속도 배율. */
  speedStepPerNotch: number;
  /** Shift(유지) 속도 배율. */
  sprintMultiplier: number;
  /** WF y(T.P. m) 상한. */
  maxAltitudeM: number;
  /** 지면 위 최소 높이(physics 이전 soft 충돌 대용, 지면 모를 때는 미적용). */
  minClearanceM: number;
}
/**
 * walk 진입 파라미터: 도착 기준점(보통 직전 카메라). 바디가 returnToBodyM 안에 있으면 바디로 복귀(09 §1 — freecam C 복귀),
 * 아니면 기준점 아래 가장 가까운 지면(TERRAIN 레이 — 지붕·건물 안 제외)에 캐릭터를 놓는다.
 */
export interface WalkParams {
  posWF: Vec3d;
  yawRad: number;
  pitchRad?: number;
  /** true = 바디를 posWF에 바로(지면 탐색·바디 복귀 없이 — 열차 하차 승강장, M07-T05). */
  exact?: boolean;
}
export type WalkView = 'first' | 'third';
export interface WalkSettings {
  /** X(Pace) 순환 걸음 단계(m/s): 걷기·빠른 걸음·조깅(08 §5). */
  paceSpeedsMs: readonly number[];
  /** Shift(유지) 달리기(m/s). */
  sprintMs: number;
  /** 눈높이(m, 발 기준). */
  eyeHeightM: number;
  headBob: boolean;
  /** 헤드밥 진폭(m, 걷기 1.35 m/s 기준 — 속도에 비례, 최대 1.5배). */
  bobVerticalM: number;
  bobLateralM: number;
  /** 시선 스무딩 시간 상수(s). */
  lookSmoothingS: number;
  /** 발 높이 변화(연석·계단) 카메라 스무딩 — 임계 감쇠 스프링 각진동수(rad/s). 0.6 m 넘는 변화·공중은 즉시(ADR-0044). */
  eyeFollowPerS: number;
  thirdPerson: {
    shoulderM: number;
    distanceM: number;
    minDistanceM: number;
    maxDistanceM: number;
    pivotHeightM: number;
  };
  /** freecam → walk 복귀 때 바디가 이 수평 거리 안이면 바디로, 아니면 카메라 아래에 새로 놓는다. */
  returnToBodyM: number;
  view: WalkView;
}
export interface TraversalSettings {
  /** 마우스 감도(rad/CSS px). */
  lookRadPerPx: number;
  fovDeg: number;
  nearM: number;
  /** 속도 FOV 넓힘(추적 카메라)·열차 미세 진동. false = 모션 민감 모드(M10-T01). */
  motionEffects: boolean;
  freecam: FreecamSettings;
  walk: WalkSettings;
}
export interface TraversalOptions {
  settings?: DeepPartial<TraversalSettings>;
  /** 시작 모드(physics가 없으면 'freecam'만 가능). */
  initial?: { mode: ModeId; params?: unknown };
}
export interface TraversalService extends SystemProvider {
  readonly mode: ModeId;
  readonly player: Readonly<PlayerState>;
  /** 이번 프레임 카메라(WF float64). phase 20 이후 확정. */
  readonly camera: Readonly<CameraState>;
  readonly hud: Readonly<HudHints>;
  readonly interest: ReadonlyArray<InterestPoint>;
  /** walk 시점(1인칭·3인칭 — V). */
  readonly view: WalkView;
  /** 플레이어 아바타(참조 고정 — 배선이 render.setAvatar로 넘긴다, M04-T05). */
  readonly avatar: Readonly<AvatarState>;
  /** requires 미충족·미등록 모드는 false. */
  request(to: ModeId, params?: unknown): boolean;
  /** M02 이전: 즉시 이동 후 resolve(스트리밍 대기·transition 모드는 M02-T05 이후). */
  teleport(posWF: Readonly<Vec3d>, yawRad: number): Promise<void>;
  register(mode: TraversalMode): void;
  /** 실행 중 설정 바꾸기(설정 화면 — FOV·감도·헤드밥·모션 효과). 다음 프레임부터 모든 모드에 적용(M10-T01). */
  configure(patch: DeepPartial<TraversalSettings>): void;
}
