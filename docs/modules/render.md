# @sanpo/render
Layer: L3 | Depends: core, geo, tile-format(타입), three@0.186.1, @takram/three-atmosphere@0.19.1 + three-geospatial@0.9.1(/webgpu, r186 패치 — ADR-0028), meshoptimizer | Used by: apps/game

## Purpose
WebGPU(폴백 WebGL2) 렌더링 전부: 씬 그래프·원점 재설정, 셀 메시화, 고정 머티리얼 클래스(TSL), 대기·태양·그림자·야간 광원, 후처리, 인스턴스 레이어(보행자·교통·열차), 품질 티어, 스크린샷.
상세: `docs/07-rendering.md` (API 전문 §11, 파일 구성 §12).

## Public API (M01-T06 구현분 — 07 §11의 부분집합)
```ts
createRender(deps: { canvas: HTMLCanvasElement; bus: EventBus; log: Logger; config?: DeepPartial<RenderConfig> }): Promise<RenderService>
RenderConfig { backend: 'auto' | 'webgl'; farM (60 km); maxPixelRatio (2); rebaseDistanceM (2048); rebaseGridM (256); basisPath ('/basis/'); exposure (3); gpuTiming (false); shadows (true); facade ('procedural' | 'flat'); quality (QualityTier 'high'); post (Partial<PostEffects> 덮어쓰기) }  // M03-T07
QualityTier = 'low'|'medium'|'high'|'ultra'; PostEffects { ao: 'none'|'gtao'|'ssgi'; aoScale; ssr; bloom; autoExposure; taa; lut; sharpen; renderScale; fixedExposure? }  // WebGL2: autoExposure 끔 + fixedExposure 1.25 (M03-T09)
RenderStats += post: PostEffects | null, exposure: { lum, scale } | null, quality: { tier, renderScale, dynamic, frameMs }
RenderConfig += dynamicResolution (true), gpuBenchmarksPath ('/detect-gpu/'), debugGpuLoad (0)  // M03-T08
RenderConfig += debugForcePost (false)  // 소프트웨어 래스터에서도 후처리 체인(CI 정지 떨림 e2e, ADR-0038)
RenderConfig += nightLights (true)  // M09-T03 야간 실제 광원(ClusteredLighting 풀 1024, WebGPU만) — false = 스프라이트만(`?nightLights=0` 비용 A/B), ADR-0078
RenderConfig += cellBatching (true); RenderStats += batches: { pages, instances, capacityMB, usedMB }  // ADR-0122 셀 정적 메시 배치(L0 지형·도로·노면 표시·전선·파사드·랜드마크 + HLOD → BatchedMesh 페이지) — false = 셀마다 개별 메시(`?batch=0` 렌더 CPU A/B)
PostEffects += aerial: 'full' | 'half'   // 공중원근 해상도(Low–High half, Ultra full, `?post=aerial:full`) — ADR-0039
RenderStats += shadows: { cascades, mapSize, maxFarM /* 지금 쓰는 거리 — 상공이면 늘어난 값(M12-T13) */, updated } | null;  gpu.passes: GpuPassTime[] { index, label, ms }  // ADR-0039
RenderStats += props: { instances, visible, pools, rebuilds, dropped }  // M05-T03 거리 소품: LOD당 InstancedMesh 1개(전 종류 합친 기하) → pools = 소품 드로우콜 ≤ 3, dropped = 고정 용량 초과, ADR-0051
RenderStats += trees: { instances, visible, pools, dropped, ready }; RenderService += loadTrees(urls: TreeAssetUrls{manifest, glb, leaves, impostor}): Promise<void>  // M05-T04 ADR-0052 — 첫 표시 뒤
RenderStats += weather: { rain: { count, density, snow }, wetness, direct }  // M09-T01 빗줄기 층·젖음·직사광 배율(구름), ADR-0076
setStationFixtures(f: StationFixtures { boxes: f64 × 8(cx,cy,cz,hx,hy,hz,yaw,색 번호); flaps: f64 × 8(…, 접힘 쪽 ±1); signs?: StationSign[] { posWF, yawRad, widthM, heightM, icon: gate|stairs|exit|station, title, sub } — 가상 디자인 글자 판(stations/signs.ts 아틀라스 1장·메시 1개, ADR-0084) } | null); setGateFlaps(open: Float32Array /* 통로별 0..1 */)  // M07-T06 역 시설(개찰구·울타리·계단 표식, WF — stations/fixtures.ts), ADR-0081
RenderStats += night: { level, cells, lights, active, sprites }  // M09-T03 밤 정도·lights.bin 셀·광원 수·켠 클러스터 광원(풀 1024)·발광 스프라이트, ADR-0078
RenderStats += signs: { instances, visible, pools, ready }; RenderService += loadSignage(urls: SignageAssetUrls{atlas}): Promise<void>  // M05-T06 ADR-0054 — 첫 표시 뒤, 파사드 간판 띠도 같은 아틀라스
RenderStats += attach: { instances, visible, pools, ready }  // M12-T10 ADR-0113 파사드 부착물(props.inst 19–21 실외기·배관 커버·선홈통) — 종류별 풀 ≤ 3, ready = precompileLate 컴파일 뒤(그 전엔 숨김)
RenderStats += roofs: { cells, slots, pending, gpuMB, mainMs, settled }  // M12-T11 ADR-0114 지붕 사진 지도 — roofs/(nodes 배열 텍스처·객체 uniform, slots 층 계획, roof-maps 전용 KTX2Loader(setReady 때 생성·트랜스코더 받기)·CompressedArrayTexture 32층 GPU 전용(CPU 사본 없음 — 첫 셀 = 0층 layerUpdates, 이후 백엔드 GPU 텍스처 층에 writeTexture — layer-write 128 KB 띠, 프레임당 한 걸음·마지막 걸음 뒤 보임)·프레임당 설치 1·모든 작업은 precompileLate 뒤(setReady)·settled = 골든 안정 조건, WebGPU만 — ADR-0114 Amendment 2; 한 번 ≥ 2 ms면 단계·세부 info 로그 `roof maps slow:` — Amendment 3)
RenderService += setPhoto(PhotoSettings{exposureEv, dof: {focusM, rangeM, bokeh}|null} | null), screenshot(ScreenshotOptions{scale 1|2, settleFrames 8}): Promise<Blob>  // M10-T05(ADR-0095): 노출 유니폼·DOF는 포토 모드에서만 출력 노드 교체(post `setDof` — 같은 씬 패스·TAAU, 처음 켤 때 DOF 출력 생성·재사용, 전체 재구성 없음 — M11 세션), 캡처 = 픽셀 비율 × scale로 수렴 프레임 뒤 toBlob
RenderService += setColorVision(ColorVision 'off'|'protan'|'deutan'|'tritan')  // M11-T04: 출력 단 색 행렬 유니폼(post/color-vision.ts — Machado 2009 + daltonize), 직접 렌더 제외
RenderService += setQuality(tier), detectQuality(): Promise<QualityTier>  // 버스 'quality/changed'도 적용(되먹임 없음), 자기 변경은 방출. 소프트웨어 래스터 = detect-gpu 생략 → low
QualityTier = @sanpo/core 재수출
RenderService extends SystemProvider {            // systems: renderPrep(70), render(80)
  readonly renderOriginWF: Readonly<Vec3d>;
  readonly backend: 'webgpu' | 'webgl2';           // 초기화 후 실제 백엔드
  readonly depth: 'reversed-z' | 'logarithmic' | 'standard';   // ADR-0006
  addCell(p: CellPayload): void;                   // 배치 대상(ADR-0122) = 페이지로 복사, 나머지 = 소유권 이전(배열 그대로 GPU 버퍼), 같은 키면 교체. hlod.mesh → 셀당 draw 2(`_CHILD` → f32 `_child`)
  removeCell(key: CellKey): void;
  setHlodChildVisible(parent: CellKey, child: number /*0..15*/, visible: boolean): void;  // false = 0.3 s 디더 페이드, true = 즉시(M02-T05)
  loadMaterials(manifestUrl): Promise<MaterialLibraryStats>;  // M03-T01: manifest → 평균색 → KTX2 배열 3장 교체(재컴파일 없음), 첫 표시 뒤 호출
  precompile(onProgress?: (p: PrecompileProgress) => void): Promise<void>;   // 첫 표시 전: 대기 LUT(+ 장면 컴파일) ∥ 셀 머티리얼 기본 변형(precompileBase) → 아바타 (M06, PrecompileProgress{stage,done,total}, ADR-0086)
  precompileLate(onProgress?): Promise<void>;   // 첫 표시 뒤: 머티리얼 ID 묶음마다 1프레임 양보(소품 풀 priming), 소프트웨어 래스터는 생략(ADR-0085)
  stageCells(on); compileStaged(): Promise<void>; commitStaged();
  setSignalLamps(lamp: ((code) => number) | null): void;   // M06-T02(ADR-0062): props 신호 기둥 현시 코드 → 램프 값(차량 1–3 + 4 × 보행 1–2), 보이는 슬롯만·바뀐 범위만 업로드. 소품 풀 정점 버퍼 ≤ 8(_ptype·_itype = vec2). 램프 범위는 같은 프레임 풀 재작성 범위와 **합친다**(지우면 다른 소품 `_itype`가 GPU에 안 가 사라짐 — ADR-0068)
  debugLayerVisible(layer: RenderDebugLayer /* 'props'|'signs'|'attach'|'trees'|'crowd'|'farCrowd'|'vehicles'|'trains'|'nightLights'(M09-T03: 켠 광원 0·스프라이트 숨김) */, visible): void;   // 디버그(ADR-0068): 인스턴스 레이어 숨김/보임 — e2e lod-continuity·실제 GPU 진단의 보임/숨김 픽셀 차
  readonly vehicles: VehicleLayer { bindShared(buf): Promise<void>; preparePlayers(): Promise<void>; setPlayers(list: PlayerVehicleDraw[]) };   // M08-T01: 플레이어 차 = 같은 머티리얼·LOD0 단일 인스턴스 메시(메시 변환 = 차체 자세 — 경사·기울기), PlayerVehicleDraw { id, posWF, quat, type, paint, accent, wheelTurns, flags(bit0 제동·1·2 깜빡이·3 전조등) }, 처음 쓰기 전 장면 밖 선컴파일. 차량 머티리얼 1개를 교통과 공유(vehicle-layer.ts)
  readonly trains: TrainLayer { bindShared(buf): Promise<void>; setStations(d: TrainStationsData | null) /* M07-T04: 승강장 삼각형·홈도어 판·문(f64 × 5)·문 열림 배열·띠 색 — 열차 머티리얼 재사용 */ };   // M07-T03(ADR-0072): sim 열차 칸 버퍼(메인 스레드 — 프레임마다 정확) → 가상 통근형 전동차 절차 모델(20 m 4문·16 m 3문 × 중간·팬터그래프·앞/뒤 운전실 × LOD 45/300/1600 m, LOD0 = 창 구멍 + 차내), 노선색 띠·문 미닫이·등화. stats.trains{cars, visible, pools, dropped, lods[3], ready}, debugLayerVisible('trains')   // M06-T06(ADR-0066): sim 교통 SAB → 가상 차종 7 절차 모델 × LOD 3, 처음 bind 때 풀·머티리얼 → compileAsync 뒤 그림. stats.vehicles{instances, visible, pools, dropped, casters, lods[3], ready}
  loadLandcover(url: string): Promise<void>;     // M12-T04(ADR-0109): world.json files.landcover → 토지피복 텍스처(데이터 — 색공간·뒤집기 없음, 밉맵) → HLOD 지형 색. 실패·없음 = 단색
  loadCrowd(urls: CrowdAssetUrls { manifest, bin, texture }): Promise<void>; readonly pedestrians: InstanceLayer { bindShared(buf), setFarDensity(k) /* M06-T04 원경 스프라이트 밀도 0..1, 기본 0 */ };   // M06-T01(ADR-0061): crowd/{assets,material,field} — 뼈 팔레트 스키닝, (베이스 × LOD) 48풀, 틱 사이 외삽, stats.crowd   // M06 사전 4(ADR-0060): 부팅 스폰 셀을 장면 밖 대기 그룹 → compileAsync(선컴파일과 겹침) → 붙이기                     // 대기 LUT 계산(await) + 고정 머티리얼 × {기본, HLOD} compileAsync
  setCamera(c: CameraState): void;                 // WF float64 — 다음 renderPrep에서 반영
  setAvatar(a: AvatarState): void;                 // 플레이어 아바타(자체 절차 마네킹, dynamic 루트, 속도 블렌드·근접 디더 페이드 — M04-T05, ADR-0045)
  loadAvatar(urls: AvatarAssetUrls { glb, texture }): Promise<void>;
  // 셀 슬롯 decals(M05-T02): materialId road_marking — materials/decal.ts(`_PAINT` → f32, 알파 테스트 마모, ADR-0050) + power_wire(M05-T03 전선, `_OFF` 거리 비례 최소 폭)
  // addCell의 instances.props(M05-T03) → props/pools(64 m 블록 LOD, 종류 × LOD InstancedMesh), removeCell·원점 재설정 동기                  // Rocketbox GLB + KTX2 아틀라스(library.ktx2 공유 로더) → 선컴파일 → 마네킹 교체(속력 블렌드 idle·walk·jog·sprint, 위상 공유 — ADR-0048·0057). 실패 = 마네킹 유지
  setEnvironment(e: EnvironmentState): void;       // M03-T02: sunDirWF·moonDirWF → 대기(ECEF). 천문 계산은 sim. M03-T06: weather.wetness → EnvUniforms.wetness(0..1 클램프). M09-T01: rainMmH → 빗줄기 층·파문·우산, cloudCover → 직사광 배율
  stats(): RenderStats;                            // backend, depth, frames, drawCalls, triangles, cells, originRebases, renderOriginWF, hlodParents, hlodFading, materials{state,layers,downloadBytes,gpuBytes,loadMs}, gpu{enabled,frameMs,samples}
  dispose(): void;
}
```
미구현(M03~): `layers`, `deps.assets`(머티리얼은 `loadMaterials(url)`로 대체).

## Invariants
- 건물 파사드 메시마다 깊이 프리패스 쌍둥이(같은 지오메트리, renderOrder −1, colorWrite false). HLOD는 페이드 중인 셀만 alphaHash 변형(`syncHlodMaterials`, renderPrep) — ADR-0039.
- 그림자 캐스케이드는 `autoUpdate = false` — renderPrep의 `shadows.schedule()`만 `needsUpdate`를 켠다(카메라·장면 변화, 원점 재설정 = 전부).
- 머티리얼 클래스는 07 §4 고정 목록. 새 클래스 추가 = 문서 갱신 + precompile 목록 추가. (M01: `terrain_ground`·`facade_default` 단색 PBR, 모르는 ID는 마젠타)
- 씬 노드 위치 = (WF − renderOrigin)을 float64로 계산 후 대입. 누적 이동 금지. 재설정·카메라 대입은 같은 renderPrep 안(한 프레임 튐 없음).
- 원점 재설정: 카메라가 renderOrigin에서 ≥ 2048 m(3D) → x·z를 256 m 격자에 스냅(y = 0), `origin/rebased` 발행.
- `DecodedMesh` 속성 이름은 glTF 의미 이름 → render가 three 이름으로 변환(ADR-0020). 경계는 `boundsLocal` 사용(정점 순회 없음).
- 셀 텍스처 없음: 모든 텍스처는 shared 머티리얼 배열(ADR-0027). 그룹 이름 `MATERIAL_GROUPS`는 파이프라인 library.json group과 1:1(추가는 끝에만, 옛 manifest에 없는 그룹은 core `materialGroupRange` 대체 범위 — M12-T09). 파사드 레이어 해시 오프셋 = manifest `layerSeed` → `lib.layerSeed` uniform(walls.ts, 옛 manifest 0).
- 셰이더 해시 입력은 작은 정수만 varying으로(`_bldg` → 반올림 → uint 결합). 큰 float varying 보간 = 픽셀 노이즈(ADR-0027 §5).
- 면·건물 상수 속성(`_facade`, UV1)은 **flat varying**(ADR-0030 §4) — 보간 오차가 정수 경계에서 격자를 뒤집는다.
- 텍스처 교체 대상(자리표시)은 최종 텍스처와 같은 샘플러 필터를 가진다(밉맵 선형·이방성 8).
- 메인 스레드 GPU 업로드는 streaming 적용 예산(2 ms + 4 MiB/프레임, apps/game 배선) 안에서만.
- HLOD 머티리얼은 머티리얼 ID당 1개(셀별 페이드는 per-object uniform `userData.hlodFade` Vector4 × 4) → 셀이 늘어도 파이프라인 불변. 페이드 0 = 정점 붕괴(ADR-0025).
- 자식 표시 상태는 부모 도착 전에도 보관(도착 순서 무관), 보임은 항상 즉시(자식 제거 전 → 구멍 없음).
- 태양·달 방향은 계산하지 않는다(sim의 `EnvironmentState` 소비). 연결 전 기본 = 방위 200°·고도 50°. 광원 = takram `AtmosphereLight` 1개(+ 환경 PMREM), 하늘 = `skyBackground`.
- WF → ECEF(`lighting/atmosphere.ts worldToEcef`)는 원점 재설정마다 다시 계산. 레이마칭 산란은 TAA 전까지 끔(결정론).
- WebGPU = 후처리 파이프라인(`pass().setMRT(mrt({output}))` → aerialPerspective), WebGL2 = 직접 렌더(T08/T09 전 임시, ADR-0028).
- 실존 상표·로고 텍스처 금지(M_SIGN은 가상 브랜드 아틀라스만). 차량 = 실존 차명·엠블럼·번호판 없음(M06-T06).
- positionNode로 인스턴스를 놓는 머티리얼은 `positionPrevious`도 같은 변환(지난 프레임 위치)으로 — 아니면 three 속도 노드가 변환 전 정점을 써서 TAA가 히스토리를 버린다(계단·반짝임). 차량(`_imove`)·군중(`_ivar.zw`) 적용(M06-T06), 나무·간판·원경 스프라이트는 별도 작업.
- 셀 배치(ADR-0122): 배치 종류의 머티리얼은 객체별 값을 `instanceVec4(slot, uniform)`로만 읽는다 — 페이지 하나가 여러 셀이라 onObjectUpdate uniform을 그대로 쓰면 첫 셀 값이 된다(Amendment 1: 파사드 roofMap·HLOD 페이드 = 페이지 인스턴스 데이터 텍스처, 원천 Vector4는 핸들 userData → renderPrep `batches.sync()`). 다른 머티리얼로 같은 기하를 그릴 때는 쌍둥이(BatchTwin — 깊이 선패스 mirror·HLOD 디더 swap), 쌍둥이는 indirect 텍스처를 공유하지 않는다(같은 패스 업로드가 겹친다). 같은 종류 페이지는 노드 빌드 하나를 공유한다(three 패치 — Amendment 2): 배치 머티리얼은 객체별 텍스처를 노드에 굽지 말고 `OnObjectUpdate`로 `.value`를 바꿔 끼운다. 페이지에 넣는 기하는 layoutKey(이름·배열 타입·성분 수·정규화)가 같아야 하고 색인이 있어야 한다(아니면 개별 메시로). 셀 재질은 `positionWorld`·`uv`만 — `positionLocal`은 배치 행렬이 곱해진 값이다. WebGPU 페이지는 GPU 버퍼를 직접 만들고(Amendment 3) 속성 배열은 형식만 담은 작은 배열이다 — 페이지 `geometry` 배열을 읽거나 `needsUpdate`로 올리지 말고 `PageUploader.write`로 쓴다(three가 배열로 다시 올리면 버퍼가 깨진다). 페이지 `geometry.boundingSphere`는 원점 고정(정렬용).
- 배치 컬링·그리기 순서(ADR-0125): 그리기 목록(`_multiDrawStarts`·`_multiDrawCounts`·`_indirectTexture`)은 three가 아니라 `BatchCuller`가 채운다 — 장면용과 그림자용이 따로다(그림자 패스가 장면 패스 첫 객체 도중에 끼어든다). HLOD 셀이 페이드 중(`setAlt`)이면 주 페이지는 페이드 1인 자식만, 디더 쌍둥이는 0 < 페이드 < 1인 자식만 그린다. 그래서 `getVisibleAt`은 `setAlt`와 무관하게 참이다. 정점 셰이더가 정점을 옮기는 배치 머티리얼을 더하면 이동 폭이 상자 여유(`MARGIN_M` 0.5 m) 안인지 확인한다. 새 불투명 장면 객체는 `renderOrder` 0(작고 앞에 있음)이거나 `DRAW_ORDER`에 자리를 정한다.
- 렌더 CPU(ADR-0117): 장면 그리기는 `withFrozenMatrices`(post/pipeline.ts) 안 — 월드 행렬은 프레임당 1회, 그리기 중 변환 변경 금지. 인스턴스 풀 LOD 띠 재평가는 이동 간격마다(소품 4 m·나무 2 m). 풀 재작성은 지난 채움과 같은 앞 조각을 건너뛰고(`scene/stable-prefix.ts`), 올릴 범위는 **대기 범위와 합친다**(`mergeUpdateRange` — 지우면 안 올라간 앞 범위가 GPU에 옛 값으로 남아 나무가 빠진다). 그림자 캐스터의 `alphaTest`(나무·군중 0.5)는 그대로 — 노드로 바꾸면 CPU는 줄지만 기준 노트북 비행 p95가 나빠졌다(ADR-0117 Alternatives).
- 프레임 큐(ADR-0126, `renderer/frame-queue.ts`): `render` 80의 그리기는 `ctx.frameQueue.frame()` 안 — 제출·작은 쓰기를 모아 끝에서 한 번 낸다. 그 안에서 만든 장치 호출 순서는 그대로 보존된다. 장치에 새 쓰기 경로를 더하면(`queue.*`·`mapAsync`) 여기서도 다룬다. `stats` = submits·merged·staged.
- 셰이더 키를 흔들지 않는다(ADR-0126): 장면 광원은 `visible`로 끄지 않고 세기 0으로 둔다. three 노드 하위 클래스의 새 필드는 `_`로 시작한다(아니면 자식 노드로 보고 키에 넣는다) — 어기면 렌더 객체를 전부 다시 만들어 수 초 멈춘다. 화면 픽셀 크기를 셰이더 상수로 넣지 않는다 — 광원 클러스터 격자는 화면 비율 64×36칸 고정(`CLUSTER_GRID`, ADR-0127).
- 선컴파일은 장면 밖에서(ADR-0129): 컴파일할 메시를 장면에 붙인 채 기다리면 일반 프레임이 먼저 그려 동기로 만든다 — `compileDetached`나 떼어 둔 묶음 + `targetScene`. 첫 화면 뒤 그림자 파이프라인은 비동기(`renderer/async-shadows.ts`)라 새 물체의 그림자가 몇 프레임 늦게 나온다.
- 균일 배열(`uniformArray`)은 내용이 바뀔 때만 GPU로 올린다(three 패치, ADR-0119 — 전에는 그리기마다 배열 전체 writeBuffer). 배열 값은 `array`(또는 원소)를 바꾸면 다음 렌더에 비교·반영된다. `buffer()` 노드는 패치 밖(늘 올림).
- 수관 아래 지면 그늘(ADR-0118): `materials/canopy.ts` 덮임 텍스처(R8 512², 8 m, 카메라 주변 4 km, 1 km 격자로 창 이동) — L0 지형·HLOD 지형 알베도 × `canopyShade()`. 다시 칠하기는 `TreeField.version`(셀 들고 남, 최소 간격 1 s — 시작한 일은 끝까지)·창 이동 때만, 한 호출 1 ms 예산으로 나눠서(4 ms 규칙). 텍스처는 밉맵. 나무 에셋 attach 뒤에만 켠다.
- WebGPU 정점 버퍼 ≤ 8: 차량 = 위치·법선·색·`_vpart` + `_ipos`·`_ivar`·`_imove` = 7(단위 테스트).

## Files
context(초기화·씬·머티리얼·대기·후처리 묶음), frame(renderPrep 70·render 80), renderer/(init — WebGPURenderer·깊이 전략·trackTimestamp, frame-queue — 프레임당 제출 1회(ADR-0126), async-shadows — 첫 화면 뒤 그림자 파이프라인 비동기(ADR-0129), backend-caps — WebGPU 어댑터·EXT_clip_control·소프트웨어 래스터 판정(M03-T09), gpu-timer — timestamp 평균 + 패스별 순번 분해(ADR-0039)), lighting/(atmosphere — Context·Light·(WebGL2만)하늘 배경·WF→ECEF·LUT prepare·별 끔(외부 데이터), env-probe — SkyEnvironmentNode(후처리 경로) + 지평선 아래 지면 휘도(`setGroundDirect` — 날씨 덮임 배율 5 % 이상 바뀔 때만 다시 굽기, ADR-0115), clustered — 클러스터 조명 노드(장면 대신 야간 광원 풀의 켜진 목록 `lit`을 읽고, 없으면 한 번 비운 뒤 갱신 생략 — ADR-0124), shadows — CSM(takram CascadedShadowMapsNode) 티어(SHADOW_TIERS)·갱신 스케줄(cascadeDue, ADR-0039)·상공 거리(`shadowFarFor` — 카메라 WF y, ADR-0116), sun — 방향 규약·기본값), post/(aerial — 저해상도 공중원근 LowResAerialNode(MRT S·T)·composeAerial(깊이 인지 업샘플 + 태양·달 원반, ADR-0039), ao-filter — GTAO 고정 노이즈용 5×5 깊이 인지 블러 RTT(ADR-0038), pipeline — MRT → GTAO/SSGI → SSR → aerialPerspective → 노출 → Bloom → TRAA/TAAU → AgX → LUT → Sharpen / 직접 렌더, config — 티어 표·resolvePost, exposure — 컴퓨트 자동 노출, lut — 절차 3D LUT + 분위기 4종 가중·조각 재굽기(M12-T03), ADR-0035·0108), weather-sky — 도시 연무(광선 적분, M12-T03), scene/(scene-graph, avatar — 절차 마네킹·대기/걷기/달리기 블렌드·opacity alphaHash(ADR-0045)·`attach(model)`, avatar-model — GLB → 키 1.72 m·정면 −Z·정점색 머티리얼·blendWeights/clipRate(ADR-0048), cell-node — DecodedMesh→Mesh·CellSet·`_CHILD` 변환(배치 대상은 cell-batch로), cell-batch — 배치 종류(`batchKindOf` — L0 지면·표시·전선·파사드·랜드마크, HLOD 파사드·지면)·페이지 풀(형식별·가득 차면 새 페이지·빈 페이지 종류당 1장)·원점 = 인스턴스 행렬·부팅 대기 = 숨긴 인스턴스·디더 `setAlt`·`sync`(ADR-0122), batch-page — CellBatchPage(three BatchedMesh 하위 — 구간 재사용 복사·색인 오프셋·인스턴스 데이터·보이기 상태, r186 내부 필드), batch-layout — 페이지·GPU 속성 형식 규칙·layoutKey, batch-cull — 셀·조각 절두체 컬링 + 앞→뒤 + 이어진 조각 병합 + HLOD 자식 고르기(ADR-0125), batch-twin — 같은 버퍼를 다른 머티리얼로 그리는 쌍둥이(자기 보이기·indirect, 비면 숨김), batch-upload — 페이지 GPU 버퍼 직접 생성(adopt·release)·셀 구간 스테이징 쓰기(mappedAtCreation + copyBufferToBuffer, WebGPU만 — Amendment 3), range-alloc — first-fit + 병합 구간 할당기, multi-draw — 기하 이어 붙이기(`mergeParts`)·구간 목록 메시(`createMultiDraw`, three 패치 `sanpoDraws`, WebGPU만 — ADR-0124), instance-pools — 매 프레임 채우는 풀(군중·차량): 합치면 공용 인스턴스 버퍼 + 그림자 유무로 메시 2개, 아니면 풀마다 메시, stable-prefix — 풀 부분 재작성·대기 업로드 범위 합치기(구간 안에서만), origin — 재설정 순수 계산, render-view — WF 카메라·재설정 실행, hlod-switch — 자식 표시·페이드 상태), materials/(facade/ — 절차 파사드 grid·walls(평지붕 방수 마감 색, M05-T07)·windows·retail·details·interior(실내 매핑, ADR-0034)·balcony(맨션 발코니 시차 + 빨래·이불 생활감 — 낮·마른 날 life 유니폼, M12-T10, ADR-0055·0113)·index(ADR-0030), glass — 유리 셰이딩(프레넬 투과·블라인드·interiorExposure·glassRoughness(WebGL2 0.16)), registry — 기본·HLOD(`facade: 'flat'` 비교 모드), library — KTX2 배열(+ 실내 큐브맵 `maps.interiors`·방 평균색)·manifest·평균색·그룹 uniform, ktx2-csp — 트랜스코더를 정적 부트스트랩 워커(`<basisPath>ktx2-worker.js`)로(ADR-0032), 부트스트랩도 트랜스코더와 함께 fetch(High)로 받은 뒤 워커 생성(캐시 적중, ADR-0120), textured — sampleLayer·tsToWorld·worldToView·perturbWorld, terrain — `_SURF` 2클래스 스플랫·안티타일링·경사 triplanar 옵션(M03-T06) + 지면 알베도 보정 `lib.groundScale`(ground-albedo — 지면 용도만, 벽은 파이프라인 실측 틴트 때문에 그대로, ADR-0116), road — 아스팔트·보도 변형(noiseBank 채널), noise — 256² 격자값 텍스처·noiseBank(4축척 × 4채널), hlod — TSL 자식 페이드·붕괴(정점에서 계산 → varying), instance-data — 배치 페이지 인스턴스 데이터 텍스처·`instanceVec4`(Amendment 1), trees/field — L1(원경) trees.inst 블록은 그 자리 L0 셀 나무가 있으면 숨김(M12-T07), sky-ao — L0 지형·파사드 간접광 × 정점 하늘 가시도 `_sky`(cell-node: 없으면 255, M12-T05), landcover — HLOD 지형 원경 지면 분류(텍스처 월드 xz 샘플링·렌더 원점 유니폼, M12-T04), hlod-facade — 건물 HLOD = L0 파사드 근사(레이어 평균색·팔레트·클래스 창 격자·낮 유리/밤 점등·밑동 AO, M12-T01), precompile — 셀과 같은 속성 형식 더미(디코더 규약 형식 → cell-node `buildGeometry` — three 캐시 키가 배열 타입을 안 봐서 형식이 다르면 실제 셀이 더미 파이프라인으로 그려진다, M12-T02), prop — street_prop(정점색 × 인스턴스 색)·power_wire, landmark — overrides.mesh `_LMAT`(→ f32) 15종 표 + 절차 무늬·가상 영상 화면(M05-T05, ADR-0053)), vehicles/(bicycle-model — 생활형 자전거 + 앉은 절차 사람(M08-T03), players — 플레이어 차·자전거 단일 인스턴스 메시(M08-T01), builder — 육면체·바퀴 조립(`_vpart` 부품 코드·축), models — 7종 × LOD 0–2(35/110/520 m)·도장 팔레트(가상), material — 클리어코트 도장·유리·바퀴 회전·등화(밤 = 태양 고도, 제동·깜빡이 flags)·positionPrevious, field — (차종 × LOD) 풀 21·외삽·시야 원뿔·그림자 LOD 0–1, M06-T06 ADR-0066 — builder VPART에 열차 부품 doorLeaf·lcd·cabinLight·stainless 추가(M07-T03)), trains/(parts — 차형 치수·지붕·대차·운전실 앞면·팬터그래프·빗각 막대, body — 창 구멍 벽·문짝·끝벽·차내, models — 차형 × 종류 × LOD, material — `train`(pitch·yaw·문 미닫이·노선색·발광·positionPrevious), field — 풀 24·LOD·시야, M07-T03 ADR-0072), crowd/(assets·material·field — M06-T01, far — 원경 tier C 스프라이트(보도 삼각형 점·235–800 m·디더 페이드, `stats.crowd.far`) M06-T04 ADR-0064), signs/(atlas — 색까지 구운 간판 아틀라스 노드·signFace·signBg(파사드 간판 띠 공유), models — 돌출 상자·입간판·옥상 광고탑 단위 모델(`_face`), field — 종류별 풀·거리 채우기·위치 해시 브랜드, material — `sign`, load — 아틀라스 적재·선컴파일, M05-T06 ADR-0054), attach/(models — 실외기(tile-format `AC_UNIT_SIZE`)·배관 커버·선홈통 절차 모델(관 = 길이 1 m, y 배율), field — 종류별 풀(Mesh + InstancedBufferGeometry `_ipos`·`_iatt`)·가까운 순 거리 채우기(실외기 150·배관 110·선홈통 180 m)·위치 해시 색·setReady, material — `attach`(정점색 × 팔레트 12, positionPrevious = 같은 배치), M12-T10 ADR-0113 — 소품 풀(전 종류 합친 기하)에 넣지 않는다), props/(geo — 상자·원기둥·삼각판 정점색 조립, models — PROP_TYPE별 LOD 0–2 절차 모델(로고 없음)·LOD별 합친 기하(`_ptype`), blocks — 64 m 블록 조각·거리 LOD 띠(히스테리시스), pools — PropField: LOD당 고정 용량 풀 1개(`_itype`)·바뀐 LOD만 재작성·선컴파일 priming, ADR-0051), trees/(blocks — 64 m 블록·수종 조각·LOD 띠 30/60/2000 m, pools — Mesh + InstancedBufferGeometry 풀(수피·잎이 인스턴스 속성 공유), WebGPU는 LOD마다 수종 풀을 합쳐 메시 2개(풀 = 공용 버퍼 구간, ADR-0124), field — TreeField(attach·채우기·priming 복원 시 재충전), materials — 수피·잎·임포스터 TSL(바람·계절·반팔면체), season — 07 §8 표, assets — GLB(meshopt)·PNG 적재, load — 하늘 간접광 보조 AtmosphereLight·선컴파일, ADR-0052), lighting/sun, weather/(wetness — EnvUniforms(wetness·rain·time)·applyWetness·rainRipples, M03-T06·M09-T01; rain — 화면 공간 원통 4겹 빗줄기·눈 rainLayers(TAAU 뒤), ADR-0076), post/weather-sky(2D 구름층·연무·밤 도시 불빛 반사 + CPU 짝 cloudAlphaCpu·tslHash → 직사광, ADR-0077), crowd/umbrella(비 우산 InstancedMesh), config.ts, quality.ts(티어 관리자 — detect-gpu·60프레임 강등·버스), renderer/dynamic-resolution.ts(프레임 EMA 컨트롤러), service.ts.
컬링: 배치 페이지 = `scene/batch-cull.ts`(셀 상자 → 조각 상자), 개별 메시 = three 메시별 프러스텀 컬링(boundsLocal 구).
예정: renderer/dynamic-resolution, scene/hlod-switch, materials/(terrain, road, decal, facade/*, glass, …), lighting/(atmosphere, env-probe, clustered, night-lights), post/*, weather/*, instances/*, debug/overlay.

## Tests
- 단위(test/): 원점 재설정 판정·스냅·왕복 비트 일치·float32 정밀도, 깊이 모드 판정, 태양 방향, DecodedMesh→BufferGeometry(이름 변환·무복사·경계), HLOD 전환(hlod.test: 페이드·즉시 보임·늦은 부모·정리, `_CHILD` f32), materials.test(라이브러리 실패 경로·레지스트리·셀 시드), avatar.test(원점 기준 위치·yaw, 대기·걷기·달리기 진폭·기울기, 숨김), avatar-model.test(블렌드 매듭·재생 속도 자르기, 합성 씬 배율·교체), props.test(모델 전 종류·LOD 단조·감기, bandOf 히스테리시스, 풀 원점 평행이동·용량 증가·모르는 종류 무시), trees.test(계절 표 날짜, 띠, 블록·yaw, 풀 채우기·절단, priming 복원 재충전), trains.test(M07-T03: 치수·감기·LOD 단조·정점 버퍼 ≤ 8·부품(띠·문짝·운전실 등화·LOD0 차내)·팬터그래프 5.2 m·필드 코드 해석·LOD·컬링), vehicles.test(M06-T06: 치수 = VEHICLE_TYPES·LOD 단조·감기 = 법선·바퀴 축 반경·등화 부품·가상 색·밤 계수, 정점 버퍼 ≤ 8, 필드 차종·LOD·외삽·뒤 컬링·색/flags).
- E2E(tests/e2e/render.spec.ts, WebGL2/SwiftShader): 시작 화면 건물 픽셀 비율, 원점 재설정 왕복 전후 픽셀 차 0. flicker.spec.ts: `?forcePost=1` 정지 카메라 연속 프레임 휘도 차(ADR-0038).
- 시각: 골든뷰(`pnpm golden`, 14 §3, tests/golden/README.md). 성능: `pnpm perf`.

## Status
M01-T06 최소 구현(초기화·reversed-Z·방향광·셀 메시·원점 재설정) + M02-T05 HLOD 자식 전환·선컴파일(ADR-0025) → M03 본격(머티리얼·대기·후처리). M04-T05 아바타(`setAvatar`, 선컴파일 포함).

## Gotchas
- TSL 캐시 변수(M12-T11, ADR-0114 Amendment): 여러 번 쓰는 노드는 **처음 만든 자리**에서 private 변수로 대입된다 — 그 자리가 `select`/`If` 분기 안이면 분기 밖 조각은 0을 읽는다. 정점 속성 가공(반올림 등)은 버텍스 단계 varying에서 끝내고, 프래그먼트는 varying을 직접 읽을 것.
- GPU 타이머는 풀 `timestamps` 합산(three 반환값은 마지막 frame id만 — ADR-0029 §6). 그림자는 `renderer.shadowMap.enabled` 필수.
- WebGPU 경로에 `scene.backgroundNode`를 두지 말 것(환경 프로브와 겹치면 배경 머티리얼 매 프레임 재빌드, ADR-0029 §5).
- three r186 패치(ADR-0040): `getViewPosition` 역-Z 분기 — 없으면 WebGL2(EXT_clip_control)에서 GTAO·TAAU 히스토리 검증이 틀린 위치를 복원(파사드가 어둡다).
- 선컴파일(ADR-0086): 모든 `renderer.compileAsync`는 씬 패스 대상(MRT·TAAU 속도 투영 — `renderer/compile-scope.ts`)으로 감싸져 있고, 프레임 렌더는 `ctx.compileScope.frame`으로 부른다(직접 `post.render` 금지). three 패치 = compileAsync 파이프라인 병렬 생성.
- takram 0.19.1 × three r186: 패치 필수(struct Proxy, requestIdleCallback 타임아웃). LUT가 0이면 조명·하늘이 **검게** 나온다 — `precompile()`의 LUT prepare 확인.
- 게임 번들은 `three` → `apps/game/src/three-compat.ts` alias(WebGLCubeRenderTarget·WebGLRenderer 대체). render 패키지 테스트(Node)는 실제 `three`를 쓴다.
- three r186 명칭: 후처리는 `RenderPipeline`(구 PostProcessing), `PCFSoftShadowMap` 제거됨. addon 이름은 `node_modules/three/examples/jsm/{tsl/display,lighting,lights}`에서 확인.
- `reversedDepthBuffer`·`logarithmicDepthBuffer`는 생성자 옵션(이후 readonly). WebGL2는 `EXT_clip_control` 없으면 three가 조용히 표준 깊이로 폴백 → `backend-caps.ts`로 미리 판정.
- WebGPU는 `snorm8x3`·`unorm16x3` 정점 형식이 없다 → three가 업로드 시 4성분으로 패딩(WebGPUAttributeUtils). 밀집 3성분 배열을 그대로 넘겨도 된다.
- takram atmosphere의 WebGPU 노드명은 `@takram/three-atmosphere/webgpu` 타입 정의 확인 후 사용.
- 장면에서 영구히 빼는 메시는 `scene/release.ts releaseRenderObjects`(하위 트리에 'dispose' 이벤트)를 거친다 — three r186 RenderObject는 geometry.dispose()로는 캐시에서 빠지지 않아 공유 머티리얼 리스너가 메시·정점 배열을 붙잡는다(M11-T02 소크: 셀 해제마다 누수, 힙 +92 MB/분).
