# @sanpo/physics
Layer: L2 | Depends: core, geo, tile-format(JCOL 파서, 워커 내), jolt-physics@1.1.0(single-thread wasm-compat — ADR-0041) | Used by: traversal(api), apps/game

## Purpose
Jolt 기반 물리를 전용 워커에서 실행: 셀 콜라이더, 캐릭터, 승용차, 자전거, 열차·교통 키네마틱, 레이/스피어 캐스트. 메인은 명령 큐 + 보간 스냅샷만.
상세: `docs/08-physics.md` (API 전문 §10).

## Public API (M04-T01–T04 구현분)
```ts
createPhysics(deps: PhysicsDeps): PhysicsService      // PhysicsDeps { bus, log, supervisor? | transport?, originWF, config?, now? }
PhysicsConfig { stepHz 120; maxStepsPerTick 4; interpolationDelayS 1/60+1/120; isolation 'auto'|'degraded'|'shared'(Node 테스트); anchorGridM 1024; rebaseDistanceM 4096; cellBudgetMs 3 }
PhysicsService extends SystemProvider {   // system 'physics', phase 30 — 프레임마다 step(targetS = 메인 시계, 명령 묶음) + 스냅샷 읽기
  readonly ready: Promise<void>; readonly isolation: 'shared' | 'degraded';
  debugSpawnBox(posWF, halfExtentM: Vec3, dynamic: boolean): BodyHandle;   // 수락·테스트용(dynamic = VEHICLE, static = STATIC_WORLD)
  spawnCharacter(posWF 발, yawRad): BodyHandle;   // M04-T03 도보 CharacterVirtual(r 0.25·키 1.70·경사 50°·계단 0.40·바닥 붙기 0.5, 양면) — ADR-0043
  setCharacterInput(h, CharacterInput { moveWF 원하는 수평 속도 m/s; jump?(무시 — 08 §5 기본 OFF); yawRad?; hold?(발밑 셀 미적재 — 제자리 고정) });   // 가속 8·감속 10은 워커, 같은 프레임은 마지막 것만
  setFocus(posWF);                          // 물리 초점(배선 250 ms) — 앵커에서 4096 m 초과면 재설정(08 §2, ADR-0046)
  despawn(h); teleport(h, posWF, yawRad);   // 캐릭터도(속도 0)
  addCell(key, originWF, jcol?: ArrayBuffer, heightfield?: HeightfieldData); removeCell(key); hasCell(key)   // M04-T02 셀 콜라이더(적재 큐, ADR-0042). JCOL 프리미티브 = (층·재질·flags·64 m 블록)별 StaticCompoundShape(작업당 ≤ 24, M05-T03 소품 — ADR-0051)
  raycast(originWF, dir, maxDist): Promise<RayHit | null>   // RayHit { posWF, normal, distance, layer, material } — 삼각형 양면
  sphereCast(originWF, dir, radius, maxDist): Promise<RayHit | null>   // 구 캐스트(3인칭 카메라 충돌, M04-T05) — distance = 구 중심 이동, 시작 겹침 = 0
  pose(h): Readonly<Pose> | undefined;     // Pose { posWF, quat, linVel, grounded, groundMaterial, escalator } — 렌더 시각(지금 − 지연) 보간. 캐릭터 = 발, 지면 재질 = 지면 바디 userData 하위 8비트
  setTrainCars(data: Float64Array);          // M07-T04(ADR-0073): 칸 레코드(core TRAIN_BODY_STRIDE) → TRAIN 키네마틱 합성 바디(바닥·천장·끝벽·옆벽(문 자리 비움)·롱시트·칸막이) + 쪽별 닫힌 문 바디, 스텝마다 직전·이번 레코드 보간 MoveKinematic. 빈 배열 = 모두 제거
  setStaticGroup(name, group: StaticGroupDesc { boxes?: f64 × 8(cx,cy,cz WF, 반변, yaw, 재질); mesh?: {positions WF, indices, material} } | null);   // 승강장 바닥·홈도어(교체·제거)
  connectKinematicSource(port: MessagePort); // M06-T06(ADR-0066): sim 직결 포트(KinematicFrame) → 플레이어 60 m 안 차량 = NPC_KINEMATIC 상자, 스텝마다 외삽 MoveKinematic. 다시 부르면 옛 포트 닫음
  spawnVehicle('sedan', posWF 차체 바닥 중심, yawRad, params: SedanParams): BodyHandle;   // M08-T01(ADR-0087): VEHICLE 동적 강체(하부 상자·무게중심 낮춤, 선형 감쇠 0) + VehicleConstraint(WheeledVehicleController, 원통 캐스트, 앞 조향·앞 굴림, 안티롤). 최대 4대
  setVehicleInput(h, VehicleInput { throttle 0..1; brake 0..1; steer −1(왼)..1(오른); handbrake; reverse });   // 같은 프레임 마지막 것만. 보조(ABS·TCS·속도 감응 조향·속도 제한·공기/구름 저항)는 워커 스텝마다
  vehicleState(h): VehicleState | undefined;   // 최신 스냅샷(보간 없음): speedMs(전방 +)·rpm·gear(−1 R·0 N·1..)·throttle(실제)·abs·tcs·shifting·wheels[{rotationRad, steerRad, suspensionM, slipLong, slipLatDeg, contactMaterial(−1 없음)}]
  setSurfaceWetness(w 0..1);                // 타이어–노면 마찰 = 곡선 × lerp(1, wetFrictionScale, w)
  spawnVehicle('bicycle', posWF, yawRad, params: BicycleParams): BodyHandle;   // M08-T03(ADR-0089): MotorcycleController 2륜(앞 조향·뒤 구동), 페달 = 단일 기어 엔진 스로틀 × clamp(1 − v/vmax), 저속(< 2.2 m/s) 기울기 제어기 끄고 롤 스프링·정지(< 0.4 m/s) 발 딛기, 기울기 상한 35°. 차량 칸 최대 8(MAX_VEHICLES)
  SedanParams = content/vehicles/sedan.json(질량·치수·기울기 상한 35°·엔진 곡선·변속·서스펜션·타이어 곡선·조향·제동 앞/뒤·ABS/TCS·aero·속도 제한)
  setPaused(on: boolean);                   // 메뉴 일시정지(M10 잔여): 물리 시각 정지(스텝 0), 재개 시 건너뜀 없이 이어 감 — 명령·레이·셀 적재는 계속
  onRestart(h): Unsubscribe;                // 워커가 죽었다 다시 떴다(ADR-0130) — 바디·정적 묶음·젖음은 서비스가 같은 핸들로 되살림. 호출 쪽이 다시 할 것 = addCell(셀), connectKinematicSource(sim 포트). 그때까지 hasCell = false, pose = 마지막 자세, 기다리던 레이 = null
  stats(): PhysicsStats;                    // ready, isolation, build, steps, simTimeS, bodies, initMs, tickMs, anchorWF, rebases, colliderCells, colliderPending, loadTickMaxMs, loadTicksOver8Ms, kinematicBodies, kinematicFrames(M06-T06)
  dispose();
}
PhysicsTransport { post; onMessage; onRestart?; terminate }   // 워커 대신 주입
createInlineTransport(): InlineTransport { …PhysicsTransport; flush(); crash(); restart() }   // 같은 스레드 워커 코어(Node 테스트·도구 — 브라우저 게임은 쓰지 않음, ADR-0044)
anchorOf(posWF, gridM) → 앵커(x·z 격자, y 0); PHYSICS_PHASE = 30; DEFAULT_PHYSICS_CONFIG
PHYSICS_WORKER_URL   // Vite `?worker&url` — 워커 생성 URL, game이 부팅 때 같은 URL을 선로딩(ADR-0120)
```
BicycleParams = content/vehicles/bicycle.json(질량 83 kg·휠베이스 1.12·페달 60 Nm/7.4 m/s·기울기·저속 보조·aero).

## Invariants
- Jolt 객체는 워커 밖으로 나가지 않는다. 메인↔워커 좌표는 WF float64, 워커 안에서만 PHYS = WF − 앵커(float32).
- 메인이 스텝을 구동한다(워커 자체 타이머 없음): simT + 1/120 ≤ targetS인 동안, 틱당 최대 4스텝, 초과 시간은 버림.
- 스냅샷: SAB 헤더(writeIndex·seq) + 버퍼 2개, 메인은 seqlock으로 복사. 폴백 = 같은 배치 한 버퍼 postMessage(Transferable).
- 핸들 = 슬롯(0–127) | 세대 << 7, 바디 기록의 handle로 옛 핸들 무시.
- 값 반환 `BodyID`는 바인딩 임시 객체 → 복사해 보관·제거 때 해제. `new Jolt.*` 설정 객체는 `Jolt.destroy`(jolt-mem `using`).
- 셀 콜라이더 userData = 재질 | JCOL flags << 8(캐릭터는 bit 8 = 램프 프록시 위에서만 수평 속력 유지 — ADR-0056). 에스컬레이터(SENSOR 박스 flags bit2)는 바디 없이 OBB 목록, 그 밖의 SENSOR 셰이프는 아직 무시.
- 앵커 재설정: 워커가 적재된 모든 바디·캐릭터·구간을 −Δ, 앵커 객체 제자리 갱신(모듈 공유) → OptimizeBroadPhase. 작업 없는 셀은 enqueue 즉시 적재 완료.
- 키네마틱 차량(M06-T06): 포트 프레임은 받아 두기만(Jolt 변경은 step 안 — `kinematics.sync`), 상자 = 폭 × (높이 − 바닥 틈 0.15 m) × 길이(로컬 −Z 전방), 목표 = 받은 포즈 + 전방 × 속력 × min(받은 뒤 경과 + 전송 지연, 0.25 s),
  스텝 순서 = MoveKinematic → 캐릭터 ExtendedUpdate(접촉 속도로 밀림) → 월드 스텝. 프레임에 없는 차 = 제거, 0.5 s 조용하면 전부 제거, 앵커 재설정 = −Δ. 스냅샷 메타 8·9 = 키네마틱 바디 수·받은 프레임 수(META_STRIDE 10).
- 캐릭터는 접지 바닥 속도(`UpdateGroundVelocity` — 접점, 회전 포함)를 수평에도 더한다(M07-T04 — 열차 바닥 미끄러짐 0). 이동 입력 = 바닥 기준 상대 속도.
- 캐릭터 = 바디 아님(CharacterVirtual) — 강체와 같은 슬롯·스냅샷 배치, 스텝마다 `ExtendedUpdate`를 물리 스텝 전에. 입력 명령은 핸들당 프레임 마지막 것만.
- 차량(M08-T01, ADR-0087): 바퀴–노면 마찰은 `VehicleConstraintCallbacksJS.GetCombinedFriction` = 타이어 곡선 × 젖음 배율(Jolt 기본 √(타이어 × 바디)는 셀 콜라이더 마찰 0.2에서 접지력 45 %).
  스냅샷 = 바디 기록 뒤 차량 칸 4 × VEH_STRIDE(32: handle·속력·rpm·기어·flags·스로틀·바퀴 수 + 바퀴 4 × 6). 스텝 순서 = 캐릭터 → 차량 보조(preStep) → 월드 스텝(VehicleConstraintStepListener).
- 워커 재시작(ADR-0130, `host/recovery.ts`): 모든 명령은 기억하는 큐를 지난다(바디 생성·순간이동·차량 입력·정적 묶음·젖음). 다시 뜨면 밀린 명령은 버리고 마지막 스냅샷 자리에 같은 핸들로 다시 만든다(속도 0). 캐릭터 = hold로, 차량 = 발밑 L0 셀이 적재된 뒤(허공 낙하 방지). 새 명령 종류를 더하면 `note()`에도 반영.
- 셀 콜라이더 적재: 셀 = [높이장 4×4 타일(65²), JCOL triMesh ≤ 600 삼각형 조각(파이프라인 청크 2500을 워커가 더 자름)] 작업, 조각마다 예산 3 ms 안(예상 비용으로 판단, 최소 1작업) — step 때 + 메시지 사이 빈 시간(setTimeout 조각, 저 FPS에서도 적재 속도 유지) — ADR-0042 부록 A·B. 레이·충돌은 삼각형 양면(PLATEAU 감김 불일치). 보행자·차량 간 물리 충돌 없음(레이어 행렬 08 §3 = worker/layers.ts `COLLISION_PAIRS`).

## Files
api.ts, internal/protocol.ts(메시지·스냅샷 배치·isIsolated), internal/service.ts(createPhysics·연결), internal/inline-transport.ts,
internal/host/(command-queue, handles — 핸들 발급, cells-rays — 셀 적재 상태·레이 대기, recovery — 워커 재시작 복구, snapshot-reader — 기록·보간·readSab, vehicle-reader — 차량 칸 → VehicleState), internal/worker/(physics.worker — 엔트리, core — 메시지·고정 스텝, jolt-init — single 빌드,
jolt-mem — using·스크래치, layers — 레이어·행렬·필터, world — JoltInterface, bodies — 슬롯(강체·캐릭터)·명령·기록, character — CharacterVirtual·가감속·ExtendedUpdate·에스컬레이터 운반·램프 프록시 위 수평 속력 유지(M05-T08), escalators — SENSOR 박스 OBB 구간, primitives — JCOL 박스·캡슐·원기둥, snapshot-writer — SAB·post 싱크, vehicle-common — 탈것 몸체·강체·제약 붙이기·마찰 콜백·저항·바퀴 읽기, vehicle-sedan — 세단 WheeledVehicleController·보조(M08-T01), vehicle-bicycle — 자전거 MotorcycleController·저속 보조(M08-T03), vehicles — 탈것 목록·스냅샷 차량 칸,
cell-colliders — 셀 적재 큐·정적 바디, heightfield — 높이장·메시 셰이프(힙 직접 채움)·워밍업, queries — 레이캐스트·구 캐스트, kinematics — sim 직결 키네마틱 차량(M06-T06), train-bodies — 열차 칸 합성 바디·문·보간(M07-T04), static-groups — 이름 붙인 정적 묶음(M07-T04)).
예정: worker/vehicle-bicycle(M08-T03).

## Tests
test/layers-snapshot.test.ts(충돌 행렬·브로드페이즈 매핑·보간·같은 시각 교체·순간이동 스냅·SAB seqlock),
test/worker-integration.test.ts(같은 스레드 워커 코어 + 실제 Jolt: SAB·폴백 낙하 — 스냅샷 시각 보간 = 워커 값, 사이 = 선형, 바닥 정지, 슬롯 재사용),
test/character.test.ts(실제 Jolt: 평지 1.35 m/s·접지, 0.15 m 연석 오르기, 벽 앞 정지·관통 없음, 감속 정지, 순간이동·무지면 낙하, sphereCast 벽 − 반경·하늘 미스·시작 겹침 0),
test/stairs-escalator.test.ts(JCOL 합성 장면: 챌면 0.18 m 계단 오르내림 1/6 s 창 ≥ 0.9 m/s·접지, 램프 프록시 매끈·재질 tile, 30° 램프 프록시 오르내림 1/6 s 창 수평 > 1.2 m/s(ADR-0056), 에스컬레이터 0.5 m/s 운반·떠오름 없음·걷기 +0.6 한도·재질 metal),
test/rebase-hold.test.ts(4096 m 넘는 걷기 중 재설정 — 프레임 이동 연속·높이·정적 레이 WF 동일, hold 제자리 → 해제 낙하),
test/kinematic-vehicles.test.ts(M06-T06 수락: 포트 프레임 차량 8 m/s가 선 캐릭터를 밀어냄 — 같은 시각 침투 ≤ 0(최소 간격 0.136 m), 정지 차에 걸어 들어가면 옆에서 멈춤(0.020 m), 빠진 차·조용한 소스 제거),
test/train-bodies.test.ts(M07-T04 수락: 가속·곡선 주행 중 선 승객 미끄러짐 1.75 cm < 5 cm, 닫힌 문·끝벽 관통 0(간격 0.020·0.117 m), 열린 문으로 승강장 → 차내 승차·닫힌 문 차단),
test/vehicle-sedan.test.ts(M08-T01 수락: 평지 0→100 km/h 12.4 s(10–13), 60 km/h 급제동 건조 18.8 m(14–20)·젖음 27.4 m, 조향 +1 = 오른쪽·후진 기어 −1),
test/vehicle-bicycle.test.ts(M08-T03 수락: 평지 최고 23.5 km/h(22–26)·롤 ≤ 0.1°, 1 m/s 20 s 조향 흔들기 롤 ≤ 0.2°·정지 롤 0°),
test/cell-colliders.test.ts(world-mini 4셀 적재 — 8 ms 초과 틱 ≤ 1(Node GC), 지면 레이 = 높이장 ±5 cm, 벽 레이 = JCOL CPU 교차 ±5 cm, 제거 후 미스).
test/worker-restart.test.ts(ADR-0130: 죽은 뒤 빈 워커 → 캐릭터·차량·정적 묶음 같은 핸들·자리, 차량은 셀 뒤, 레이 null, 죽은 동안의 삭제·순간이동·생성, 두 번 재시작).
E2E tests/e2e/physics.spec.ts(`?probe=physics`, 프로덕션 preview 격리: shared·degraded; world-mini 부트 → 셀 콜라이더 적재·지면/벽 레이; 워커를 죽여 재시작 → 셀·플레이어 복귀·계속 걷기).

## Status
M04-T01 워커 부트스트랩, T02 셀 콜라이더(ADR-0042), T03 캐릭터(ADR-0043), T04 계단·에스컬레이터·지면 재질 엔진(ADR-0044 — 육교·연석 데이터는 M05-T01/T08) T05 sphereCast(ADR-0045), T06 앵커 재설정·hold(ADR-0046) → M05(차량·소품 콜라이더). M06-T06 키네마틱 차량(sim 직결, ADR-0066). M08-T01 승용차(ADR-0087).

## Gotchas
- multithread 빌드 금지(ADR-0041): Vite가 pthread 워커를 iife로 중첩 번들 → 최상위 await 빌드 실패. `apps/game` vite `worker.format = 'es'`.
- jolt wasm-compat은 `node:module`을 참조(emscripten Node 경로) → Vite가 브라우저용으로 외부화 경고만.
- SAB 모드 통계·포즈는 워커보다 한 프레임 늦다(읽기 = step 전송 직후).
- 재시작을 부르는 원인이 되살린 상태 자체면(예: 특정 셀·차량) 죽고 뜨기를 되풀이한다 — 감독자의 연속 재시작 한도는 `ready`를 받을 때마다 풀린다(sim 워커도 같음).
- 차량 파라미터는 코드 상수 금지 → `content/vehicles/*.json`.
