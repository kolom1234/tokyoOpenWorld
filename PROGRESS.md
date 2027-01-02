# PROGRESS
Updated: 2027-01-02 (전체 검토 결함 4건 수정 — PR, 배포 전. production = 코드 fed9d39 + 월드 `20261201-86b5612-8d96b9f4`)

## Current Milestone: M12 Visual Fidelity I (그래픽 개선 1–4단계 — 서버 요청 증가 0) — S1–S6·T08 ✅ production(2026-11-27), T09 A1·T10 A2 ✅ production(2026-11-30), T11 B1 ✅ production(2026-12-03). M11 ✅ 공개 https://earthaimap.com (2026-10-19)
## Current Task: 전체 검토(2027-01-02) 결함 4건 수정 — 브랜치 `claude/next-2026-12-30`, PR 올림·배포 전
- Done: ① 물리 워커 재시작 복구(ADR-0130 — `physics/host/recovery.ts`, `PhysicsService.onRestart`, 배선 `streaming-physics`·`world-late`) ② 안 탄 자전거의 탄 사람 제거(`PlayerVehicleDraw.ridden`)
  ③ 걸은 거리 누적을 세이브에서 이어 감(`SaveParts.walked`, 내보내기 포함) ④ dev 의존성 ws 8.23.1 → 8.23.4(권고 4건, `pnpm audit` 0건).
- Next step (정확히 한 걸음): CI 통과 → 자동 병합 → staging 스모크 → production 승인(월드 재게시 없음) → docs/13 §8 기록. 검토에서 남긴 것(사용자 결정 — 이번엔 안 함): GPU 장치 끊김 처리, 탭 닫을 때 저장, 저장 실패·워커 포기 알림, 실측 정확도 자동 검사, 메인 스레드 성능, 시작 화면 다국어·공유 태그.
## 이전 Task: 국토지리원 측량법 사용 승인번호 표시(R 8JHs 697, 승인 2026-12-22) ✅ production(PR #118, 2026-12-30)
- Done: `apps/game/src/credits.ts` `GSI_APPROVAL`(상시 출처 둘째 줄), `UiBridge.photoCredit`(포토 모드 패널 왼쪽 + 저장 사진 `stampCredit`), ATTRIBUTION·lock·픽스처 출처, HUD 아래 여백 36 px, JMP2.0 메타데이터 `docs/legal/gsi-30/metadata-jmp20.xml`, 테스트 `apps/game/test/credits.test.ts`. 월드 재게시 없음.
- Next step (정확히 한 걸음): 성과 제출 메일은 2026-12-31 01:36 KST에 보냈다. 본문 URL이 구글 리디렉션 주소로 바뀌어 나가서 01:38에 정정 메일도 보냈다 → 심사계 답장이 오면 `docs/legal/gsi-30/README.md`에 적는다(연말연시 휴무로 1월 초 이후). 다음 작업은 사용자가 정한다. 승인 조건·기간(1년)·재신청 = `docs/legal/gsi-30/README.md`.
## 이전 Task: 첫 포토 모드·첫 3인칭 멈춤 없애기 — 미리 만든 셰이더 재사용(ADR-0129) ✅ production(PR #117, 2026-12-27)
- Done: three 패치 2곳(`RenderContexts` — MRT 패스는 호출 깊이와 무관한 컨텍스트, `Pipelines.shadowPromises` — 그림자 파이프라인 비동기), `renderer/async-shadows.ts`, 선컴파일 더미·부착물 풀을 장면 밖에서, 그레인 무늬는 켰을 때만 CPU 캔버스로. 테스트 `three-patch.test.ts`·`async-shadows.test.ts`.
- 결과: 포토 모드 첫 열기 150–168 → 28–37 ms, 첫 V 163–188 → 19 ms, 시부야 입장 8.7 → 7.8 s, 입장 뒤 8 s의 100 ms 넘는 프레임 10–12 → 4–5번.
- 발견: CPU가 다 차 있으면(다른 작업 ≈ 19코어) 입장 직후 5–9 s 멈춘다 — 변경 전후 같음, 느린 PC에서도 비슷할 수 있다. 재는 법: 새 프로필로 입장 뒤 16 s의 프레임 간격(200 ms 넘는 것).
- 남은 후보(사용자 결정 2026-12-28: 입장 직후 멈춤은 하지 않음): 유력 후보 = 배치 페이지 첫 노드 빌드(파사드·지형·HLOD 9종, 각 30–50 ms)를 선컴파일에서 끝내기 — 빈 페이지를 버릴 때 노드 캐시가 사라지지 않게(ADR-0129 Consequences). 그다음 후보: 아바타 다리 그림자가 빠져 그림자가 발에서 떨어져 보임(변경 전부터), 메인 스레드 6 ms(렌더러를 워커로 옮기는 구조 변경).
## 이전 Task: 첫 메뉴 멈춤 없애기 — 메뉴 모양을 로딩 화면에서 미리 그리기(ADR-0128) ✅ production(PR #116, 2026-12-27)
- Done: `StyleWarmup`(ui `screens/boot.tsx`, 64×48 px·`opacity:.01`), `.btn.focused` 규칙, 테스트. 원인 = 처음 온 사람의 브라우저가 메뉴 모양의 래스터 셰이더를 컴파일하며 GPU 프로세스를 막음.
- 결과: 새 프로필 첫 Esc 최장 프레임 611–614 → 51–53 ms.
## 이전 Task: 남은 멈춤 없애기 — 창 크기 변경·첫 키 입력·로딩 중 캔버스(ADR-0127) ✅ production(PR #115, 2026-12-27)
- Done: 클러스터 격자를 화면 비율 64×36칸으로 고정(`lighting/clustered.ts` — 렌더 스케일 < 1에서 밤 불빛이 잘리던 버그도 해결), `AudioService.prepare()`(로딩 중 무음 생성, 첫 입력은 `resume()`만 — Esc가 첫 입력이면 소리가 영영 안 켜지던 버그도 해결), `canvas-warm.ts`(첫 2D 캔버스가 셰이더 컴파일을 기다리던 1.7–2.3 s).
- 결과: 창 크기 변경 1.41 s → 긴 작업 없음(입장 직후 ≈ 8 → 0.3 s), 첫 키 입력 최장 프레임 219–365 → 24–38 ms. 소리는 처음 온 사람에게 ≈ 0.3 s 늦게 켜진다(328–365 → 592–770 ms).
## 이전 Task: 메인 스레드 줄이기 — 프레임당 제출 1회 + 셰이더 재생성 멈춤 제거(ADR-0126) ✅ production(PR #114, 2026-12-26)
- Done: `renderer/frame-queue.ts`(제출 31 → 1회, 쓰기 250 → 100회), three 패치 3곳(유니폼 묶음당 쓰기 1회·`LightsNode` 키·`attributeArray()` 원소 수 버그), 밤 하늘빛 광원을 숨기지 않고 세기 0, `PoolLightsNode._clearedFor`, 군중 시야 판정, `pnpm perf`에 GPU 완료 간격.
- 결과: 해 질 녘·해 뜰 녘 멈춤 1.7–5.4 s → ≤ 0.1 s, 입장 뒤 8 s 긴 작업 합 −32 %, vsync 프레임 간격 평균 도보 18.6 → 17.7 · 주행 21.4 → 19.4 · 비행 18.5 → 17.4 ms, GPU 프로세스 CPU 10 → 3 ms/프레임. **메인 스레드 계산 시간은 그대로**(≈ 9.5–10 ms, 예산 6 ms 초과).
## 이전 Task: 장면 패스 GPU 줄이기 — 그리기 순서 고정·셀 조각 컬링(ADR-0125) ✅ production(PR #113, 2026-12-26)
- Done: `DRAW_ORDER`(scene-graph.ts), 디코드 워커의 공간 조각(`streaming/clusters.ts` → `DecodedMesh.primitives[].clusters`, `tile-format/api-mesh.ts`), 조각 컬링(`render/scene/batch-cull.ts` — 그림자 목록 분리·HLOD 자식 단위 페이드), 원경 군중 시드 = 정점 번호. 월드 재게시 없음.
- 결과: 장면 패스 GPU −22 %(스크램블 정오)·−20 %(밤·요요기)·−11 %(신주쿠), 그림자 −20 %. 이동 중 프레임 시간은 거의 그대로(메인 스레드가 정함). 골든 14뷰 = 기준 반복 잡음 수준.
## 이전 Task: 프레임 시간·메인 스레드 줄이기 — 렌더 CPU 4차(ADR-0124) ✅ production(PR #112, 2026-12-25)
- Done: 군중·차량·나무 합친 그리기(`scene/multi-draw.ts`·`instance-pools.ts`, three 패치 `sanpoDraws`, WebGPU만), 야간 광원 풀 장면 밖(`lighting/clustered.ts`), 이전 행렬은 바뀐 프레임만, 그림자 `alphaTest` setter 우회, 64 KB+ 버퍼 갱신은 스테이징, SSR은 metalness 0 건너뜀.
- 결과(같은 세션 코드 A/B 3쌍): 메인 p95 도보 26–28 → 20–23 · 비행 24–27 → 19 ms, 50 ms 넘는 프레임 33 → 9회. 프레임 p50은 줄지 않음(도보 같음, 비행 +1–2 ms — 평균은 그대로, 간격이 고르게 됨). 골든 8뷰 = 기준 반복 잡음 수준.
- 예산(p50 14 · p95 20 · 메인 6 ms)은 여전히 초과. 지금은 GPU가 정한다(전력 제한 ≈ 38 W). 정오 스크램블 GPU 몫: 장면 패스 47 % · SSR 11.5 % · AO 7.8 %.
## 이전 Task: 초기 다운로드 줄이기 — 셀 엣지 압축(ADR-0123) ✅ production(PR #111, 2026-12-23)
- Done: Worker가 `.tkc`를 `application/x-protobuf`로 보내 Cloudflare가 zstd·br로 압축(월드 재게시 없음), `/assets/*.bin`·`*.glb`도. 브라우저 캐시 저장본에 푼 크기 기록.
  프리뷰 실측: 첫 표시까지 30.1 → 22.8 MB, 18 s 뒤 누적 133.2 → 93.2 MB. 20 Mbps 제한 첫 표시 16.4–16.6 → 15.0–15.8 s, 빠른 회선은 그대로.
- 정정: `perf-latest.md`의 "초기 다운로드 132.2 MB 초과"는 측정 착시(dev 서버 코드 ≈ 36 MB + 첫 표시 뒤 끝난 HLOD). 배포본은 전에도 예산(60 MB) 안. 측정기 `tests/golden/boot-transfer.ts`로 고침.
  라이브 확인(배포 뒤): 첫 표시까지 22.8 MB, 18 s 뒤 누적 93.3 MB, 스모크 정상·콘솔 오류 0, 입장 시간 차이 없음(docs/13 §8).
- Next step (정확히 한 걸음): 다음 성능 작업 고르기(사용자 결정) — 후보: 머티리얼 KTX2 다시 인코딩(25.9 MB)·R2 brotli 11 저장(셀 −7 MB) — 둘 다 월드 게시 필요. 프레임·메인 스레드 예산 초과는 그대로.
## 이전 Task: 배치 상주량 줄이기 ① 페이지 GPU 버퍼 직접(ADR-0122 Amendment 3) ✅ production(PR #110, 2026-12-22) · 렌더 CPU 3차 1·2단계·Amendment 2 ✅ production(PR #100 12-13, #101 12-19, #108 12-20)
- 계기: 2026-12-12 전체 검토(S급 상업 기준) — 성능이 가장 큰 결손(1440p High p50 23–27·p95 42–46 ms, 메인 스레드 p95 36–38 ms vs 예산 6 ms).
- 렌더 CPU 3차(ADR-0122): 1단계 L0 지형·도로·노면 표시·전선, 2단계(Amendment 1) 파사드·랜드마크·HLOD + 인스턴스 데이터·쌍둥이·스테이징 업로드(렌더 객체 330 → 175/프레임), Amendment 2 three 패치로 페이지 노드 빌드 공유(순간이동 > 100 ms 프레임 8·6·3 → 4·2·2).
- 재측정 결과(`pnpm perf`, `PERF_QUERY=batch=0` ↔ 기본 3쌍 — ADR-0122 §`pnpm perf` A/B, docs/14 §2):
  예산 대비 = 프레임 p50 10–24·p95 31–47·메인 p95 22–42 ms로 여전히 초과(예산 14·20·6). 초기 다운로드 132.2 MB는 측정 착시(ADR-0123). 물리·sim·힙·GPU 메모리·스트리밍 정지·첫 표시 11.46 s는 안.
  배치 효과 = **도보 p50 +2.7–3.3 ms(3쌍 모두, 장면 패스 GPU ≈ +35 %)**, 주행 같음, 비행 p50 −2.8·−4.2·+3.0 / p95 +11·+10·0 ms. JS 힙 +≈ 530 MB(1,239–1,349 MB — 페이지 용량 전체 CPU 배열 추정).
  원인 가르기(12-20 낮): 같은 하네스 도보가 끔 30.7–30.8 / 켬 21.2–21.5 ms(켬 −9 ms — CPU에 묶인 날)로 뒤집혔다. 고정 시점 장면 패스 GPU 추가 0–5 %.
  → 밤의 도보 회귀는 기계 상태 탓. VRAM 압박(다른 페이지가 1.6 GB 점유) 1회차에서 정지는 켬 26.5–29.0 / 끔 24.5–26.0 ms, 달리기는 반대(26.9 / 29.9) — 12-22 3쌍에서 재현 안 됨. 배치 상주량 = VRAM +130 MB·JS 힙 +480–600 MB.
- Amendment 3 Done(2026-12-22): WebGPU 페이지 = 용량째 GPU 버퍼 직접(`PageUploader.adopt` — three createAttribute가 건너뜀) + 형식만 담은 작은 배열(count 고정), 셀 원본은 스테이징에 GPU 형식으로 바로 씀(`writeGpu`). 정렬 경계(`geometry.boundingSphere`) 원점 고정. 선컴파일 페이지는 작게(65,536).
  결과: JS 힙 켬 445·506 / 끔 601·611 MB(전 켬 1,121·1,233), 순간이동 최악 프레임 383–435 → 156–166 ms(코드 A/B 3회), 골든 core SSIM 0.971–0.999(차이 = 사람·차·영상·나무), 콘솔 오류 0, e2e 19/19.
  전원 재측정(12-22): `pnpm perf` 코드 A/B(변경 전 4·후 3회) = 프레임 p50·p95 차이 못 찾음, JS 힙 최대 1,260–1,712 → 496–606 MB. VRAM 압박 1.6 GB 3쌍 = 켬 20.4–30.6 / 끔 30.2–30.9 ms(15구간 모두 켬 ≤ 끔). 배터리에서 실패한 시간 기준 단위 테스트 7파일도 전원에서 27/27 통과.
- 다음 후보(사용자 결정) — 프레임·메인 스레드 예산은 여전히 초과. 후보 = ② 용량 맞추기·공간 단위 페이지 + 페이지 컬링(VRAM 상주 집합 — 압박에서 불리하다는 근거가 약해져 우선순위 재검토).
  그다음 후보: 그림자 패스 비용(L0 그림자 캐스터 축소·재질 진동 ADR-0117), 공원 나무 밀도(월드 재빌드·게시 — 사용자 승인).
- 측정 방법(로컬): `.claude/launch.json`에 port 5199 + `SANPO_LOCAL_BUILD=20261201-86b5612-8d96b9f4` 임시 구성(커밋 안 함), headless 실제 GPU Chrome + 가짜 잠금, 같은 세션 `?batch=0` ↔ 기본 번갈아.
  ⚠️ Claude 앱 브라우저 창(preview_start가 연 탭)에 게임이 떠 있으면 GPU를 나눠 써 측정이 수 배 느려진다 — 측정 전 탭을 닫는다(서버는 계속 돈다).
## 이전 Task: 군중 팩 우선 적재 ✅ production(2026-12-12, PR #99, ADR-0121)
- 결과: 느린 망(DevTools 300 KB/s) 걷기 진입 → 근경 군중 98 s → production 24 s. 빠른 망은 그대로(머티리얼 완료만 +1.4 s).
## 이전 Task: 사람·차량 없음 수정 ✅ production(2026-12-11, PR #98, ADR-0120)
- 원인: Chrome은 `new Worker` 스크립트를 최저 우선순위(VeryLow)로 요청 → Cloudflare HTTP/3가 월드 타일(High)부터 보내 느린 망에서 sim 워커(792 KB)가 몇 분씩 오지 않았다. 수정: 워커 URL `?worker&url` 공개 → boot 전 fetch(High) 선로딩, KTX2 부트스트랩 `max-age=3600`.
## 이전 Task: 렌더 CPU 2차 ✅ production(2026-12-10, PR #97, ADR-0119)
- Done: 프로파일(걷기 21 ms/프레임) → 바인딩 버퍼 쓰기 집계 프레임당 1,516회·520 KiB, 그중 1 KiB `uniformArray` 버퍼 13개가 296회 — three r186 `Buffer.update()`가 늘 true라 그리기마다 배열 전체 writeBuffer. three 패치(UniformArrayNode 내용 버전 + NodeUniformBuffer.update 버전 비교, build 2개 + src 2개) → 741회·133 KiB, updateBinding 2.75 → 0.73 ms·writeBuffer 3.30 → 1.82 ms. 골든 6뷰 콘솔 오류 0·패치 전과 같은 화면(차이 = 바람·차량). `pnpm patch-commit`은 한글 사용자 경로 때문에 깨진 패치를 써서 상대 경로 git diff로 직접 만듦. 젖음 시각 renderGroup 시도는 효과 없어 되돌림. 프레임 시간 A/B는 사용자 Ollama가 GPU를 같이 써서(77 °C 열 감속) 중단.
- Next step (정확히 한 걸음): 다음 후보 고르기 — 렌더 CPU 3차(셀 슬롯 병합 — ADR-0100, 그림자 재질 진동 — ADR-0117) 또는 공원 나무 밀도(월드 재빌드·게시 — 사용자 승인). 렌더 CPU 2차 프레임 시간 A/B는 GPU를 다른 프로그램(Ollama 등)이 안 쓸 때. 기록 브랜치 `claude/records-2026-12-10`(PR #97 배포 기록)은 다음 기능 PR에 실어 보낸다. 로컬 Playwright 스크립트는 `fakePointerLock`.
  배포 승인(2026-12-07 사용자 위임): 코드 Deploy의 production 승인은 Claude가 headless staging 스모크(새 번들·부팅·이동·콘솔 오류 0·production보다 나쁘지 않음) 통과 뒤 `gh api …/pending_deployments`로 한다. 월드 게시·`current` 전환은 여전히 사용자 승인.
  월드 롤백 = `pnpm pipeline current --env prod --build-id 20261129-cf653e0-8d96b9f4`.
- 남은 관찰: 트랜스코드 요청 2.0–2.7 ms(48회 중 5회, setReady +0.7–1.6 s) — 원인 확정이 필요하면 프리뷰·staging에서 CDP GC 추적(로컬은 재현 안 됨).
- 다음 후보(서버 요청 증가 0 원칙): 렌더 CPU 2차(셀 슬롯 병합·그림자 캐스터 축소 — ADR-0100, 그림자 재질 진동 — ADR-0117) + T10 GPU 추가 절감(ADR-0113), 공원 나무 밀도(월드 재빌드 — 요요기·메이지 숲이 점 모임, ADR-0118), 포토 DOF 첫 켜기 2.3–6.7 s(셰이더 컴파일·발열), 골든 비결정성(`class-commercial` 돌출 간판·`road-ground-30m` 차량 가림), 상공 측광(그늘 벽 위주 → ≈ +0.4 EV 밝음), 벽 재질 매니페스트 반사율 보정(재빌드 때, ADR-0116 Alternatives), T11.c L1 원경 지붕 지도, 사진 지붕 위 절차 옥상 설비 정리. 기존 과제: 근경 반경 축소(ADR-0039).
- ⚠️ 로컬 빌드 `20261018-82db354-aa09c5ca`에 landcover를 설치해 시험함(world.json 수정) — 배포는 새 빌드로만(같은 id 재게시 금지). 중간 빌드 `20261128-126582c-8d96b9f4`(T09 해시 상관 그대로)는 로컬에만 — 배포 금지.
- Blockers: 측량법 제30조 사용 승인 ✅ 2026-12-22(R 8JHs 697 — `docs/legal/gsi-30/README.md`). ODPT 키 없음.
- ⚠️ 발견(2026-11-26): ① 원경 지형 미표시 → M12-T02에서 수정. ② ✅ M12-T08에서 수정 — 상공(300 m+)에서 군중 처음 채우기가 끝나지 않았다(`crowd-sim.ts` spawnCandidate `halfExtents.y = 150` — 플레이어 높이 기준) → 항공 골든뷰 ready 안 됨·원경 군중 0. ③ 골든 ready가 HLOD 도착 전에 나는 경우가 있다(aerial-shinjuku-400m 1회 원경 0).

## Recently Completed
- 렌더 CPU 3차 Amendment 2 production(2026-12-20, Deploy 5d5ceee — Claude 승인 15:48 UTC 12-19, 잡 15:49): staging·production 부팅 12.0·11.4 s, 걷기 2.6 m·C 자유 비행 28.3–28.4 m·구역 밖 28.0 m·C 뒤 2.7 m, 배치 페이지 11, 콘솔 오류 0(docs/13 §8).
- 렌더 CPU 3차 2단계 production(2026-12-19, Deploy 22211e7 — Claude 승인 12:18 UTC, 잡 12:19): staging·production 부팅 15.5·15.3 s, 걷기 2.5 m·C 자유 비행 28.2–28.3 m·구역 밖 28.1–28.2 m·C 뒤 2.7 m, 배치 페이지 11, 콘솔 오류 0(docs/13 §8).
- 렌더 CPU 3차 1단계 production(2026-12-13, Deploy a66194b — Claude 승인 16:32 UTC 12-12): staging·production 부팅 10.7·12.3 s, 걷기 2.5 m·C 자유 비행 28.1–28.3 m·구역 밖 28.0–28.1 m·C 뒤 2.7 m, 배치 페이지 4, 콘솔 오류 0. 배포 직후 첫 production 방문은 엣지 MISS로 74.7 s(docs/13 §8).
- 군중 팩 우선 적재 production(2026-12-12, Deploy 2832ae6 — Claude 승인, 잡 16:02 UTC 12-11): 300 KB/s 걷기 → 군중 98 → 24 s, 빠른 망 걷기 10–11 s 그대로, staging·production 걷기 1.9–2.1 m·C 자유 비행 23.9–25.3 m·구역 밖 18.2 m, 콘솔 오류 0(docs/13 §8).
- 사람·차량 없음 수정 production(2026-12-11, Deploy f273e79 — Claude 승인, 잡 14:36 UTC): 느린 망 프리뷰 #98 차량 90·군중 950(옛 코드 틱 0), 부팅 A/B 잡음 안(+1.2 MB), staging·production 걷기 1.9 m·C 자유 비행 23.2–24.3 m·구역 밖 17.9 m, 콘솔 오류 0(docs/13 §8).
- 렌더 CPU 2차 production(2026-12-10, Deploy 2622552 — Claude 승인, 잡 18:12 UTC 12-09): staging·production 걷기 1.9 m·C 자유 비행 23.2–24.5 m·구역 밖 18.2–18.5 m, 콘솔 오류 0, 골든 스크램블·요요기 로컬과 SSIM 0.978–0.994(docs/13 §8).
- M12-T14 production(2026-12-08, Deploy b644b4e — Claude 승인, 잡 15:55 UTC): staging·production 걷기 1.9 m·C 자유 비행 23.8–24.3 m·구역 밖 17.9–18.2 m, 콘솔 오류 0, 골든 요요기 상공·메이지 잎 화소 로컬과 같음(docs/13 §8).
- 렌더 CPU 1차·성능 재측정 production(2026-12-08, Deploy 8a8a1ec — Claude 승인 14:30 UTC, 잡 14:34): #94 Deploy는 #95에 밀려 취소. 스모크 staging·production 걷기 1.9–2.1 m·C 자유 비행 24.5–24.9 m·구역 밖 17.7–17.9 m, 콘솔 오류 0(docs/13 §8).
- 렌더 CPU 1차(2026-12-08, 브랜치 `claude/render-cpu-2026-12-08`, ADR-0117): 행렬 1회·패드 폴링·LOD 간격·풀 부분 재작성 — 주행 중 1.1–1.25 s 멈춤 제거, 소품·나무 풀 업로드 ≈ 절반(비행 2 MiB 294 → 125 KiB/프레임). 알파 테스트 노드화는 비행 p95 악화로 되돌림(원인 가르기 기록). 골든 4뷰·e2e 19/19.
- 성능 재측정(2026-12-08, 브랜치 `claude/perf-2026-12-08`): T09–T13 전후 같은 세션 A/B 3회 = 회귀 없음(p50 차 −1.2/−0.4/+1.4 ms, 퍼짐 최대 11 ms). 날짜 사이 값 차이(비행 15.5 → 20–29 ms)는 기계 상태 — docs/14 §2에 "코드 판정은 같은 세션 A/B" 규칙, tests/golden/README에 방법(worktree + data/build 정션 + port 5200 — 정션 먼저 끊기). perf.spec 포토 DOF 테스트를 부팅 뒤로(첫 켜기 흔들림으로 실패해도 부팅 측정 유지). 배포 기록 브랜치 `claude/records-2026-12-07b`(PR #93) 같이 실음.
- 테스트 가짜 Pointer Lock production(2026-12-07, Deploy 20a306e PR #93 — Claude 승인 14:26 UTC, staging·production 스모크 콘솔 오류 0·커서 클립 0회): 사용자 커서가 간헐적으로 한 구역에 갇힘 → Codex ETW = Claude의 Node → Chrome이 ClipCursor 호출. 원인 = headless `channel: 'chrome'`(이어하기 재현 스크립트·골든 route/stations/soak)에서 게임의 `requestPointerLock`이 실제로 걸리고 Chrome이 커서를 보이지 않는 창 영역에 가둠. 모든 스펙이 `tests/shared/no-pointer-lock.ts`의 `test`를 쓰게(biome 강제), 직접 만든 컨텍스트도 초기화 스크립트. 검증: 실제 Chrome에서 게임 잠금 true·실제 잠금 false, 커서 클립 감시 0회.
- 의존성 4차 갱신 production(2026-12-07, Deploy c12abc5 PR #92 — Claude 승인 13:12 UTC): 두 번들 새 엔트리·폰트 CSS, headless 이어하기 스모크 staging·production 콘솔 오류 0, C 뒤 걷기까지 PR 프리뷰 #86 vs #92 같은 환경 3.3–3.4 vs 1.2–3.1 s·production 3.3 s. Dependabot #87–#91은 머지 뒤 자동 닫힘(docs/13 §8).
- 이어하기 수정 production(2026-12-07, 사용자 승인 — Deploy d0f1672, PR #86): staging·production headless 재현 = 구역 밖 자유 비행·걷기 세이브 모두 자유 비행으로 이어서 17.9–18.4 m 이동, C = 몸으로 돌아와 걷기 2.2–2.6 m, 콘솔 오류 0. 구역 안 걷기 세이브는 그대로 걷기(production 1.9 m).
- 이어하기 이동 막힘(2026-12-06, 사용자 보고, 브랜치 `claude/continue-mode-restore`): 자유 비행 중 구역 밖에서 자동 저장 → 이어하기가 걷기로 들어가 공중 고정·이동 0 m(headless 재현). 저장 모드 복원 + 구역 밖 걷기 금지(빠른 이동·traversal `detailAt`) +
  walk 나갈 때 몸 hold(C 복귀 때 몸이 지하 −8,600 m로 떨어져 있던 문제). 재현 스크립트 4경우(구역 밖/안 × 자유 비행/걷기) + C 복귀 모두 이동, 단위 테스트(shell 2·walk 2).
- M12-T13 production(2026-12-06, 사용자 승인 — Deploy 1cdd978, PR #85): 두 번들에 `groundScale`, 골든 6뷰 × staging·production(headless) 콘솔 오류 0·로컬과 SSIM 상공·지붕 0.980–0.998·그림자 거리 1.1–1.4 km, 월드 그대로.
- M12-T13 상공 지면 밝기·대비(2026-12-04, 브랜치 `claude/m12-t13-aerial-tone`, ADR-0116): 지형이 그룹 첫 레이어만 써서 아스팔트 0.024·보도 0.33·광장 0.48·자갈 0.68 → 지면 용도 배율로 실측 목표(벽·지붕 제외, landcover 같은 배율).
  상공 그림자 거리 = 600 m + 2 × (카메라 y − 40)(High ≤ 1.4 km). 노출·연무는 측정 뒤 그대로. 골든 31뷰 광장 193 → 170·차도 검정 → 회색·야간 불변·콘솔 오류 0, GPU 증가 측정 안 됨(잡음).
- M12-T12 production(2026-12-04, 사용자 승인 — Deploy f345917, PR #84): 두 번들에 `setGroundDirect`, 골든 6뷰 × staging·production 콘솔 오류 0·로컬과 SSIM 지붕·항공 0.994–0.998·검은 화소 0 %, 월드 그대로.
- M12-T12 상공 검은 금속 벽(2026-12-03, 브랜치 `claude/m12-t12-env-ground`, ADR-0115): 진단(AO 끔 → 파사드 발광 빨강 → 알베도만 → 금속도 0) = 금속 벽 그룹이 takram 하늘의 지면 복사 없는 아래 반구(≈ 검정)를 비춤 →
  환경 큐브맵 아래 반구에 지면 휘도. 골든 31뷰 전후: 검은 화소 `roof-shibuya-station-250m` 4.27 → 0 %, 평균 휘도 +0.5–+15(그늘 벽이 덜 파랗다), 야간 불변, 콘솔 오류 0. 프레임당 비용 불변(큐브 굽기만).
- M12-T11 지붕 튀는 값 후속(2026-12-03, PR #81, ADR-0114 Amendment 3) — production ✅(Deploy a236490, 사용자 승인): 단계별 계측 → PR 프리뷰 24회 중 층 쓰기 2회 = 밉 0 writeTexture 막힘(1.39·3.24 ms) →
  `roofs/layer-write.ts` 128 KB 띠·프레임당 한 걸음 + 배열 로그 측정 구간 밖. 프리뷰 24회 최대의 중앙값 1.43 → 0.81 ms, staging·production 24회 0.87 ms·≥ 4 ms 0·층 쓰기 ≥ 2 ms 0, ⚠️ 트랜스코드 요청 3회 2.02–2.67 ms(GC 추정),
  SSIM 0.994–0.999·골든 ready +1.2 s. GitHub Actions 장애(webhook)로 PR 워크플로가 안 떠 빈 커밋으로 재트리거.
- M12-T11 production(2026-12-03, 사용자 승인): Deploy #59(PR #80 = 지붕 메인 스레드 수정 ADR-0114 Amendment 2 + ws 8.23.1 override, GHSA-37g9-w4hg-h9qr) → 두 번들에 새 roof-maps 확인 → prod publish `20261201-86b5612-8d96b9f4`(511파일 433.3 MB, 44.0 s, 검증 통과)
  → current 전환(publish 직후 KV 목록이 옛 값 → ADR-0026 Amendment 1 `BUILD_FILES` 대체가 첫 실제 동작, 975 ms, 공개 API ≈ 18 s) → earthaimap.com 골든 5뷰 × 2 콘솔 오류 0·첫 로드 30.09 MB × 3·첫 표시 9.65–10.58 s.
  지붕 메인 스레드(staging 20회 + production 8회) 25회 0.65–1.81 ms, ⚠️ 2.49·2.95·4.81 ms 각 1회. 첫 로드 30 MB 초과 0.09 MB = 나무·임포스터 PNG(≈ 1.0 MB)가 첫 표시 ≈ 0.85 s 뒤 끝나는 측정 경쟁(고정분 29.08 MB). R2 prod 6·dev 8빌드 ≈ 5.8 GB(gc 후보 prod 2·dev 4 — 삭제 안 함).
- M12-T11 지붕 사진 지도(2026-12-01, 브랜치 `claude/m12-t11-roof-photos`, ADR-0114): 실측 MVP 44,292동 중 LOD2 7,600동(지붕 XZ 28 %)만 항공 사진 텍스처(p50 0.15 m/px) → 셀마다 위에서 본 1024² 지도(KTX2 ETC1S) `roofs.map` + L0 `_FACADE` bit2,
  런타임 배열 32층(BC1, 21.3 MB)·가까운 셀 우선·프레임당 설치 1 → 사진 지붕 건물의 위를 보는 면만 사진 알베도. 첫 골든에서 안 보여 WGSL을 덤프 → **파사드 입력이 select 벽 분기 안 캐시 변수라 지붕에서 0**(M05-T07 지붕 마감 다양화도 꺼져 있었음) → 버텍스 단계 반올림으로 수정(L0·HLOD).
  골든 before / coat-fix-only / after(`docs/screenshots/M12/T11/`), 장면 패스 GPU ABBA 평균 −0.28 ms(증가 측정 안 됨), 배열 21.3 MB, 설치 메인 ≤ 1.4 ms(첫 배열 생성 2.1 ms), 첫 로드 +2.1 MB(≈ 29.0 MB 예상). 트랜스코더 다운로드는 두 KTX2 로더가 공유.
- 상세 구역 밖 안내 production(2026-11-30 Deploy #57 = dead875, 사용자 승인): earthaimap.com 확인(2026-12-01) = 번들에 ko·ja·en 문구, freecam 안 → 밖 → 안 → 밖(30 s 안)에서 알림 1번·미니맵 표식(밖에서만), 타이틀 → 새 산책 → 시부야 스크램블 HUD 12.4 s, 콘솔 오류 0.
- 상세 구역 밖 안내(2026-11-30, PR #78): 사용자가 earthaimap.com에서 MVP 구역 밖(원경 HLOD — 64 m 격자 블록 매스, ADR-0024)을 가까이 보고 "복붙한 건물"로 오인 → 사용자 결정 = 안내만(카메라 제한 없음).
  게임 `shell/area-edge`: 위치(걷기 = 몸, freecam = 카메라)에 cells.idx L0 셀이 없으면 HUD `outsideArea` → 미니맵 표식, 나가는 순간 알림 1번(쿨다운 30 s). 문구 ko·ja·en(UI 배율 150 %·1024 폭에서 도움말과 안 겹치게 짧게 — e2e `ui-scale` 변형 추가).
  확인: 단위 테스트 3개, 로컬 dev freecam 안 → 밖 → 안 → 밖(쿨다운) DOM·스크린샷, 150 % 영어·일본어 미니맵 표식이 원 안.
- 의존성 production 배포(2026-11-30, 사용자 승인 — Deploy #56 = acc29ba: #74 Dependabot 5건 + #75–#77): 새 supersede가 대기 중이던 Deploy #55를 자동 취소(첫 실제 동작). earthaimap.com 확인 = 운전 6개(0→100 km/h 12.8 s·제동 17.7/27.0 m·자전거 23.4 km/h·보행자 접촉 0)·역 계단 걷기·골든 2뷰·부트(26.9–28.0 MB, 9.8–12.5 s)·한국어 UI 글꼴(Noto Sans KR) 모두 통과.
- Deploy supersede 경쟁 수정(2026-11-30, 브랜치 `claude/deploy-supersede-race`, ADR-0103 Amendment 1): 34초 간격 머지 두 개(#76·#74)에서 staging 중이던 옛 실행이 나중에 승인 게이트·`deploy-production` 그룹을 잡아 최신 실행의 production이 pending에 묶였다(손으로 취소).
  → `supersede`가 끝나지 않은 옛 main 실행을 모두 취소(production 배포 중만 유지, main 실행에서만) + staging 끝 `latest` 확인으로 밀린 실행은 production 건너뜀. 가짜 gh로 분기 7가지·실제 API 읽기 모의 실행(취소는 가로챔)으로 확인.
- `pipeline current` KV 읽기 지연 대응(2026-11-30, 브랜치 `claude/pipeline-current-kv-lag`, ADR-0026 Amendment 1): T09·T10 production 첫 전환 실패(`is not published`)의 원인은 publish 직후 REST로 읽은 `BUILDS:v1`이 약 2분 옛 목록이었던 것.
  → 목록에 없으면 `BUILD_FILES:<id>`(publish가 검증 뒤 목록보다 먼저 쓰는 키, 경로 ≥ 1)로 확인해 경고와 함께 전환, 없거나 비었거나 깨졌으면 그대로 거부(`tools/pipeline/test/current.test.ts` 3개).
- M12-T10 A2 파사드 부착물(2026-11-29–30, PR #68, ADR-0113) — production ✅(2026-11-30, 사용자 승인): 벽 실외기(지면 받침·층 바닥 브래킷 — 창 아래)·배관 커버·선홈통 = 파이프라인 배치(props.inst 19–21, core `facadeFloors` = 셰이더 층 격자, 비상계단 변·벽 앞 막힘·보도 제외, 별도 예산 4,000) → 렌더 `attach/` 종류별 풀(셀 컬링 채우기·precompileLate 뒤 보임),
  맨션 발코니 빨래·이불(낮·마른 날, 셰이더 끝 실제 분기). 빌드 `20261129-cf653e0-8d96b9f4` validate 0, L0 +1.1 %, 골든 9뷰 `docs/screenshots/M12/T10/`, GPU +0.23–0.33 ms ⚠️(M12.md T10 Result). 서버 요청 수 불변.
  배포: staging(11-30) 골든 11뷰 → production(11-30) 코드 Deploy 승인(사용자) → prod publish 511파일 423.2 MB 77.1 s(불일치 0) → current 전환(publish 직후 KV 목록이 약 2분 옛 값 → 보인 뒤 재실행 573 ms, API 반영 ≈ 1분) → earthaimap.com 골든 6뷰 콘솔 오류 0·부착물 수 = staging과 같음·첫 로드 26.86 MB·첫 표시 9.9–11.1 s(docs/13 §8). R2 = dev 7빌드·prod 5빌드 ≈ 4.9 GB.
- M12-T09 A1 외장재 확장(2026-11-29–30, PR #66, ADR-0027 Amendment·ADR-0111 Amendment 2) — production ✅(2026-11-30, 사용자 승인): library 32 → 49층(ambientCG CC0 17종 — 45二丁·300角·유약 타일·二丁掛, 吹付け 미장, 窯業系 사이딩, 갈바륨·골판, 리브 ALC, 새 그룹 stone 화강암 3종 = 공공 클래스 1칸), 그룹 연속 재정렬, 옛 manifest 대체 범위(core `materialGroupRange` — stone → concrete), 2:1 원천 맵 정사각형.
  발견·수정: 그룹·레이어 해시가 같은 값 → manifest `layerSeed`, 원색 3종 `measuredOnly`. 빌드 `20261128-c87b196-8d96b9f4`: 재질 25.86 MB(첫 표시 뒤)·GPU 107 MB, ΔE 평균 10.9–12.8 → 6.6–7.1, 골든 `docs/screenshots/M12/T09/{before,v1,after}`, ⚠️ 고정 시점 GPU +0.3–0.6 ms(M12.md T09 Result). 서버 요청 수 불변.
  배포: staging(11-29) 골든 9뷰 → production(11-30) 코드 Deploy 승인(사용자) → prod publish 511파일 420.1 MB 39.9 s(불일치 0) → current 전환(첫 호출 쓰기 전 예외 → 재실행 515 ms) → earthaimap.com 골든 5뷰 콘솔 오류 0·첫 로드 27.86 MB·첫 표시 9.4–10.6 s(docs/13 §8). R2 = dev 6빌드·prod 4빌드 ≈ 4 GB. 롤백 = `pnpm pipeline current --env prod --build-id 20261126-9cf89ff-aa09c5ca`.
- M12-T08 상공 군중 처음 채우기(2026-11-27, 브랜치 `claude/crowd-altitude-fill`): spawnCandidate 세로 반폭 = max(150, 카메라 y + 100). world-mini 단위 테스트 = 지상·400·1,000 m 모두 95–96틱에 채우기 끝·사람 높이 지면(14.7–16.1 m). 로컬 최종 빌드 항공 골든 2장 `crowd=0` 없이 ready(21·23 s, 콘솔 오류 0, 군중 700·900 — 신주쿠 원경 점 391).
- 사람 작업 2건(2026-11-27, 사용자): ① usage-cron PAT(fine-grained, 이 저장소 Actions RW, 만료 2027-11-27) → `wrangler secret put` → 13:30 UTC Cron이 첫 `workflow_dispatch`(run 46007691893 성공, breaker ok) → `USAGE_CRON_ACTIVE=true`(감시 지연 경보 켬). ② 국토지리원 측량법 제30조 사용 승인 온라인 신청(DEM 1·5·10 m, 시스템 구축, 첨부 2개 — `docs/legal/gsi-30/`).
- M12 S1–S6 production(2026-11-27, 사용자 승인): GitHub Deploy f772949 production 승인(사용자) → 번들에 M12 코드 확인 → prod 버킷 publish `20261126-9cf89ff-aa09c5ca`(511파일 412.4 MB, 37 s, 검증 불일치 0) → KV current 전환(8 s 안 반영) → earthaimap.com 골든 3뷰 콘솔 오류 0·첫 로드 27.9 MB·첫 표시 11.6–11.8 s(엣지 HIT, 셰이더 컴파일 7.7 s — 노트북 열 상태, 10-19 공개 때 8.5–12.1 s 범위). prod 버킷 = 새 빌드 + `20261018-82db354`(롤백용) + `20261018-89ce0aa`.
- M12-T06/T07 S1·S6(2026-11-27, 브랜치 `claude/m12-s1-s6`, ADR-0111·0112): PLATEAU 텍스처 = 측정 → 건물별 tint·커튼월(셀 형식·셰이더 그대로), L1 원경 나무.
- M12-T05 S4 정점 하늘 가시도(2026-11-27, 브랜치 `claude/m12-s4-sky`, ADR-0110): 빌드 때 `_SKY`(지형·도로·건물) → 골목·고층 사이 간접광 차폐. 옛 빌드 호환(255).
- M12-T04 S2 원경 지면 분류(2026-11-27, 브랜치 `claude/m12-s2-hlod-surf`, ADR-0109): 토지피복 텍스처 1장(공원·물·바다·선로·도로) → HLOD 지형. Docker Desktop 백엔드가 낡은 유닉스 소켓(`AppData/Local/Docker/run/dockerInference`, 11-01)을 못 지워 시작 실패 → run 폴더를 `run.stale-20261127`로 치우고 재시작해 해결.
- M12-T03 S5 도시 연무·분위기 그레이딩(2026-11-26, 브랜치 `claude/m12-s5-haze-lut`, ADR-0108): 맑은 날 도시 연무(계절 시정 39 ↔ 16 km)·흐림/황혼/밤 LUT. 실사 사진 기반 맞춤은 사용권 있는 참조 사진이 생기면(⚠️ 사람).
- M12-T02 HLOD 지형 회귀(2026-11-26, 브랜치 `claude/m12-hlod-terrain`): 선컴파일 더미 u16 위치가 실제 f32 셀과 같은 three 파이프라인 캐시 키를 써서(배열 타입 미포함) 실제 HLOD 셀이 잘못된 정점 형식으로 그려짐 → 더미를 디코더 규약 형식 + `buildGeometry`로. L0 더미(파사드·노면 표시·전선·랜드마크)도 u16 → f32로 맞춤. 항공·지상 골든뷰 확인.
- M12-T01 HLOD 파사드(2026-11-26, 브랜치 `claude/m12-t01-hlod-facade`, ADR-0107): 원경 건물 = L0 파사드 근사(레이어 평균 알베도·ORM × 팔레트 × 얼룩 평균, L0 클래스 표 창 격자·유리·블라인드·프레임 몫, 밤 점등 같은 칸, 커튼월 = 오피스 ≥ 22층, 밑동 AO). 서버·데이터 변화 0, HLOD 머티리얼 2개 그대로. 로드맵 M12 Visual Fidelity I 신설(확장은 M13+). perf(RTX 3050 노트북, 2쌍): 상공 비행 p50 +0.2 ms·장면 패스 비중 48.6 → 48.7 %, 도보는 열 상태 변동으로 판정 보류(같은 열 쌍 +0.3 / +1.9 ms).
- 비용 감시 30분 트리거(2026-11-14, PR #42, ADR-0106): GitHub 예약 실행 실측 `13,43` 22회/6일 → 별도 Worker `sanpo-usage-cron`(`apps/usage-cron`, Cron `*/30` → `usage.yml` workflow_dispatch, 공개 경로 없음) + `usage.yml` 감시 지연 경보(`USAGE_CRON_ACTIVE=true`일 때 2시간 초과 → 라벨 `cf-usage-watchdog` 이슈). 남은 것 = PAT(Blockers).
- Dependabot 4차 정리(2026-12-07, 브랜치 `claude/deps-2026-12-07`): #87–#91 한 PR로(위 Done). 런타임 4건은 옛·새 패키지를 나란히 불러 값 비교 — 관측 가능한 차이 0. Biome 경고 12개는 옛 버전과 같음.
- Dependabot 3차 정리(2026-11-30, 브랜치 `claude/deps-2026-11-30`): #69 noto-sans-kr 5.3.1(Google Fonts v40, 하위 집합 5개·OFL 그대로)·#71 dev-tooling(depcruise 18.9.0·wrangler 4.166.0 = miniflare 5.20261119.0-beta → undici 7.30.2)·#72 jolt 1.1.2(Jolt 5.7.0 — 높이장·관성 버그 수정)·#73 gltf-transform extensions 4.5.1·#70 earcut 3.2.4를 한 PR로. earcut은 같은 면을 다른 대각선으로 나눠 plateau-mini `expected.json`(buildings.mesh·collision.bin) 재계산 — 같은 `plateauMiniSnapshot`, 264면 중 35면만 대각선이 다름(삼각형 625개·면적 편차 같음), CI(Linux)가 받은 해시와 일치, world-mini는 그대로 유효. `@types/earcut` 3.2.4는 빈 stub(earcut 3.1부터 자체 타입)이라 뺌. docs/02 버전 표 갱신.
- Dependabot 2차 정리(2026-11-26, 브랜치 `claude/deps-2026-11-26`): 1차(PR #45) 병합 직후 열린 #46 preact 11.2.0 + #48 @preact/signals 2.11.4(preact ≥ 11.1은 signals ≥ 2.11.4 필요 — 함께)·#47/#50 recast-navigation core·generators 0.44.0(generators가 core를 정확히 고정 — 함께, 누수 수정·SLSA provenance 확인)·#49 dev-tooling(Biome 2.6.8·Playwright 1.65.1 = Chromium 159·@types/node 22.20.5·depcruise 18.8.0·Vite 8.3.8·wrangler 4.164.0)을 한 PR로(#51). 뒤이은 #52 Vitest 5.1.1은 사용자가 직접 병합 → docs/02만 맞춤. preact 11 깨는 변경(px 자동 접미 제거·`defaultProps`·`component.base`·`useRef()` 타입) 대조 — UI 코드 영향 0. #44는 #45로 이미 반영. docs/02 버전 표 갱신.
- Dependabot 정리(2026-11-25, 브랜치 `claude/deps-2026-11-25`): #38 gltf-transform core 4.5.1(plateau-mini `expected.json` glb 해시 2개 재계산 — 테스트와 같은 `plateauMiniSnapshot`, world-mini는 그대로 유효)·#40 jolt 1.1.1·#43 dev-tooling(Biome 2.6.6·Playwright 1.65·depcruise 18.7.2·Vitest 5.1·Vite 8.3.6·wrangler 4.158)·#44 pnpm/action-setup 6.1.1(composite 셋업도 — Dependabot이 `.github/actions/*`를 안 봐서 `directories` 추가)을 한 PR로. Biome 2.6이 Markdown·YAML을 검사 → Markdown 포매터 끔·YAML 작은따옴표, 새로 잡힌 미사용 import 4개 제거. #39 TS 7(JS 컴파일러 API 없음)·#41 @types/node 26(Node 22 하한)은 닫고 `ignore`(semver-major). docs/02 버전 표 갱신.
- M11-T06 킬 스위치 활성화(2026-11-08, PR #34) — 최소 권한 토큰(earthaimap.com 존만, WAF Edit·Zone Read — 계정·Workers·R2·KV·DNS 거부 확인) → GitHub Secret(PC 환경 변수는 시험 뒤 삭제), 비활성 규칙 2개(Free 존 = 기본 403), `staging.earthaimap.com` → `tokyo-sanpo-staging`, staging 차단·복구 및 production 무영향 실검증, 점검 화면이 선컴파일 진행에 덮이던 버그 수정(`isEndStage`) → staging·production 화면 확인(스크린샷 `docs/screenshots/followups/killswitch-staging-*.jpg`). docs/13 §6.1. 과금 절대 상한은 아님(예약·집계 지연, 다른 프로젝트·저장 비용은 차단 밖).
- 보안 점검(Codex 2026-10-23) 후속 + 비용 회로 차단기(2026-10-31~11-08, PR #30·#32, ADR-0103·0104·0105) — F03 `/api/log` 415·Origin 403·IP 해시 429·샘플률 허용 값·prod test 거절, F04 수신 바이트 4096 B, F05 쿼리 400·404 네거티브 캐시·current 엣지 30 s, F06 frame-ancestors·XFO, F07 Range 416·최상위 500, F08 vite 8.3.5·vitest 5.0.5·wrangler 4.153.0, production workers.dev 끔, Deploy supersede(실제로 #27·#28 취소 확인), 관측 쿼리 지움·샘플링 0.1·cpu_ms 50, 진단 도구 production 제외, 세이브 상한, Actions SHA·dependabot·security 잡, 킬 스위치(30분 감시 → 13·43분: `*/30`은 하루 ≈ 4회만 실행됨). production 최종 판정 F01–F08 해결.
- Cloudflare 사용량 점검 paid 전환(2026-10-31, 사용자 요청) — 이슈 #27 kvWritesDay account 130 %는 무료 일일 한도로 계산한 오탐(같은 계정 다른 프로젝트 `orange-brook-ac24`의 KV `CITYDATA_KV` 쓰기). 이제 Workers Paid 포함량(요청·CPU·Workers Logs(Observability 텔레메트리)·KV 읽기/쓰기/삭제/목록/저장·DO 요청·Duration·Queues 작업·Analytics Engine)·R2 무료분(Class A/B·Standard 누적 GB-월)의 청구 주기 누적 %, 70 % 초과만 이슈. 대시보드 Billable usage(10-25 ~ 10-30)와 `--at` 대조 — 전 항목 ±0.1 % 안. 첫 측정: account KV 쓰기 7.6 %·Queues 7.6 %(주기 말 예상 36–40 %).
- Production 보안 후속(2026-10-31, 사용자 요청) — `/api/health` 바인딩 상세 제거(`{"ok":true}`), `_headers` `/*`에 `Referrer-Policy: strict-origin-when-cross-origin`·`Permissions-Policy`(쓰지 않는 센서·카메라·마이크·위치·결제·USB 등만 끔). HSTS는 이미 존 설정(`max-age=2592000`)이라 코드에 넣지 않음(테스트로 중복 차단). www는 DNS 레코드 없음(NXDOMAIN) → 사용자가 대시보드에서 `AAAA www 100::`(Proxied) + Redirect Rule 설정(docs/13 §9 4b) → https·http www 경로·쿼리 유지 301 한 번에 apex 200 ✅. ADR-0102
- M11-T06 Production launch(2026-10-19) — 사용자 승인: prod 버킷 publish(롤백용 + 새 빌드)·KV 포인터 → PR #25 병합·Deploy 승인 → earthaimap.com 커스텀 도메인(API) → 공개 도메인 경유 파일 검증 불일치 0 → 롤백 리허설 4 s/원복 5 s → 공개 URL 스모크(첫 로드 25.6–26.0 MB, 첫 표시 HIT 8.5–12.1 s, 콘솔 오류 0). ⚠️ 배포 직후 첫 방문(엣지 MISS) 14.9–33 s.
- M11-T02 Soak(2026-10-19) — `pnpm soak`(도보 → 열차 → 주행 → 비행 반복). 1차: 힙 누수 +92 MB/분 → 원인 three r186 RenderObject(메시 'dispose' 이벤트 필요) → `scene/release.ts`. 2차 1시간: 힙 기울기 0.38 MB/분·재시작 0·오류 0 ✅, GPU 메모리 30분 이후 0.85 MiB/분(⚠️ 관찰). ADR-0101
- M11-T01 Performance(2026-10-19) — `pnpm perf`(실제 GPU 1440p High, vsync 해제: 도보·자동 주행·신주쿠 비행 + DOF + 부팅 → docs/generated/perf-latest.md), core `Scheduler.timings`, `?perf=1`. 수정: 야간 광원 풀 1024개 매 프레임 행렬 갱신 제외(셀 그룹은 로컬 행렬만 — 월드 순회까지 끄면 셀이 덜 그려지는 착시·떨림 e2e 실패). 첫 표시 = 셰이더 컴파일(LUT 65–420 ms → LUT 굽기 기각, 재방문 3.2–4.0 s). DOF 첫 켜기만 2.0–4.6 s·이후 0.3–0.6 s(전: 켤 때마다 4.8 s). ⚠️ 프레임 p50 도보 19–24·주행 25·비행 15–16·p95 30–46 ms(전력 상태 ±25 %)(GPU 한계 ≈ 34 W), 메인 p95 17–39 ms(render CPU — three WebGPU 드로우콜 비용 + GPU 대기), sim p95 12.8 ms, 기준 GPU 2종 미측정. ADR-0100
- M11-T04 Accessibility(2026-10-19) — e2e `ui-scale.spec.ts`(배율 150 %: 메뉴 7 × 3개 언어 × 1024×768·1280×720 + HUD 운전·알림·열차·자막 — 문제 0, 지원 밖 800×500 대조 37건), HUD·지도 배치 em화(겹침 수정), 모션 민감 = OS 기본값 + UI 애니메이션 끔, 효과음 자막(`captions.ts`), render `setColorVision`(Machado + daltonize). ADR-0099
- M11-T03 Error reporting(2026-10-19) — Worker `POST /api/log`(허용 필드·이메일/URL/긴 숫자 지움·IP/UA/위치 미사용) → Workers Analytics Engine(prod `sanpo_errors`·staging `sanpo_errors_staging`), 게임 `error-report.ts`(세션 1 %·3건·`?report=force`), `pnpm errors`(SQL API). 수락: staging 666dc839에 인위적 오류 2건 → 쿼리 2그룹 ✅. + `usage.yml`/`scripts/cf-usage.ts`(무료 한도 70 % 이슈 — 첫 측정 ours 최대 R2 18.3 %, account KV 쓰기 925 %는 다른 프로젝트). ADR-0098
- M11-T05 License audit(2026-10-19) — 원문 재확인 표 03 §6.1(PLATEAU FAQ 手続き不要·상업 가능 ✅, KSJ N02 CC BY 4.0 ✅, Open-Meteo 비상업·production 호출 0 ✅, Freesound 22개 CC0 ✅, Rocketbox MIT ✅, 폰트 OFL ✅, npm 26개 GPL·NC 0 ✅, GSI DEM 🔶 측량법 제30조 사용 승인 신청 필요), ODbL 파생 DB `global/odbl/`(map 단계)·크레딧 링크, `/oss-licenses.txt` LICENSE 원문, 상표 스캔 CI 테스트(0건), 긴자선 미수록 크레딧 명시. ADR-0097
- M10 잔여(2026-10-19) — physics `setPaused`(일시정지 = 물리 시각 정지), 포토 DOF = 출력 노드 교체(`post/output.ts`, 전체 재구성 없음), 사진 상한 200(오래된 것부터 — 도감 연결·IndexedDB 썸네일 정리), 로마자 방위 접두 하이픈(Nishi-Shinjuku), 한국어 파생 POI 이름 9곳 표기법 점검(수정 0), UI 글꼴 Noto Sans JP/KR Variable(fontsource 5.3.0 조각 woff2 — 타이틀 ja 278 KB·ko 178 KB·en 58 KB).

## Backlog (M05 미구현·이번 세션 발견 — 사전 5 정리)
- [signage] **창문 시트**(M05-T06 ⚠️): 상가 창 유리에 붙는 가상 광고·営業中 시트 미구현 — 파사드 1층 간판 띠와 같은 아틀라스로 창 셀 일부에 시트 텍스처(가상 브랜드, 로고 없음). 후보 시점 M09-T03(야간 점등) 전 또는 M10.
- [bridges] **PLATEAU 상판 없는 OSM 단독 육교**(M05-T08 ⚠️): `highway=footway + bridge=yes`(+ 계단 두 끝) 중 PLATEAU brid가 없는 것 — OSM 선 + 폭 태그(없으면 2.5 m)로 절차 상판·난간·계단 메시 + JCOL 램프. 공원 비탈 계단(두 끝 지형)도 같은 경로.
- [markings] PLATEAU frn 区画線·車道中央線·車線境界線·車道外側線·規制標示(1010–1040·1200, MVP 수십 개)가 있는데 미사용 — 쓰려면 같은 구간의 OSM 차선을 빼는 규칙 필요(이중선).
- [trees] **PLATEAU veg가 있다**(시부야 zip udx/veg 50·신주쿠 99 항목 — M05-T04 "원천 없음" 기록은 틀림). SolitaryVegetationObject 위치·높이로 OSM 나무 보완 검토.
- [props] PLATEAU frn의 다른 都市設備(신호·표지·전주·가로등 등, function 2000·3xxx·4xxx 수천 개)도 있음 — M05-T03 규칙 배치와 대조·교체 검토.
- [markings] 스크램블 외 OSM만 있는 횡단(≈ 950)의 ≤ 0.5 m 검증·보정(고해상도 정사영상 필요, ADR-0058).

## Known Issues
- [ui] (2026-11-30 발견) 걷기 모드의 긴 알림은 UI 배율 150 %·폭 1024에서 가운데 512 px 두 줄이 되어 왼쪽 아래 도움말(ja 오른쪽 끝 290 px)과 겹칠 수 있다(예: 카셰어 `hud.notice.carNoCurb` ja — e2e 변형은 짧은 알림만). 알림 위치·폭 규칙을 도움말 폭에 맞추는 수정 필요.
- [network] (2026-11-08) 서울 회선에서 earthaimap.com·staging이 LAX PoP로 라우팅 — 캐시 HIT도 0.12 MB/s, 첫 로드 26 MB면 첫 화면까지 수 분(같은 시각 speed.cloudflare.com ICN 18.8 MB/s, 10-31엔 HKG). 배포 회귀 아님. 대응 후보: 다른 회선·시간대 재측정 → 지속되면 첫 로드 축소(셀·텍스처 지연 로드), Cloudflare 플랜(Pro)·Argo 검토, ADR-0105(R2 커스텀 도메인)는 PoP 문제를 못 푼다.
- [launch] 배포·새 빌드 직후 엣지 캐시가 비어 첫 방문이 느리다(공개 URL 14.9–33 s, HIT 뒤 8.5–12.1 s). 대안: publish 뒤 공개 URL로 셀·공유 에셋을 한 번 GET(가까운 PoP만 데워짐)·R2 커스텀 도메인 CDN(§5). 첫 표시는 셰이더 컴파일(노트북 발열 시 7.7–8.9 s)이 대부분.
- [render] 숨겨진 탭·크기 0 캔버스에서 선컴파일하면 SSR 블러 텍스처(1×1, mip 5)로 비동기 파이프라인 생성 오류 1건(실제 창에서는 없음) — 캔버스 크기 0이면 선컴파일을 늦추거나 SSR 최소 크기 검토.
- [perf] (M11-T01 ⚠️) 1440p High 프레임 p50 15–25 ms(11-26) / 17–31 ms(12-08, 5회 — 같은 코드도 기계 상태로 ≈ 50 % 차)·메인 p95 31–55 ms(render CPU = three WebGPU 드로우콜 비용 + GPU 대기), sim p95 대부분 11–18 ms(12-08 최대 29 ms 1회), 기준 GPU 2종 미측정 — ADR-0100 대안(셀 슬롯 병합·그림자 캐스터 축소·Medium 기본).
- [ui] (M10 ⚠️ 남은 것) 포토 모드에 LUT·모션 블러 없음, 번역끼리 베끼기는 검사로 못 잡음. (글꼴·일시정지 물리·DOF·로마자·POI ko·사진 상한은 2026-10-19 해결)
- [stations] 하라주쿠 다케시타 출구 개찰구 앞 동쪽이 PLATEAU 건물 — 다케시타 거리는 광장 북쪽 끝(≈ 40 m)에서 동쪽으로 들어간다(실제와 비슷). 걷기 봇은 모서리·군중에 가끔 걸린다(옆걸음으로 해결).
- [vehicles] (M08 ⚠️) 운전석 실내·계기판 모델 없음(HUD), 앞바퀴 조향·서스펜션 렌더 없음, 전조등 노면 조명 없음, 탄 사람 = 상자 마네킹(페달 다리·발 딛기 자세 없음), 자전거 독 설비 모델 없음. 붐비는 광장(하라주쿠 거점)에선 AEB가 자주 세운다(의도 — 보행자 우선). 교통 NPC 엔진음 없음.
- [perf] staging 첫 표시(골든 부트) 6.75–7.64 s(ADR-0086 — 전 8.7–9.1 s) → M08 뒤 6.64–9.20 s(10회, 2026-10-18): 탈것 작업은 첫 표시 두 프레임 뒤로 뺐고(선컴파일 끝 → 첫 표시 1.2–1.3 s 그대로), 변동은 대기 선컴파일 4.9–6.4 s(전력 상태). 남은 임계 경로 = 선컴파일 체인(첫 조명 셰이더 ≈ 2.3 s + 대기 LUT, 끝 ≈ 5.7–6.5 s) → 첫 프레임 동기 생성(그림자 패스 변형·HLOD/원경 지형 ≈ 0.3–0.6 s). 대기 LUT는 첫 프레임 updateBefore와 prepare에서 두 번 계산(임계 경로 밖).
- [audio] 녹음 베드는 자동 음조 검사만 거침 — 사람 귀 검수 필요(안내방송·음악 섞임 시 library.json 원천·구간 교체 후 `pnpm pipeline audio --update-lock`). 탈것 소리(ADR-0090)는 전부 합성 — 변속 음 자연스러움은 사람 귀 리뷰 대기.
- [stations] 역 계단·콘코스 기하 없음 — 개찰구 안 계단 입구 ↔ 승강장은 F 페이드 이동(ADR-0081), 출구는 역마다 1곳(하라주쿠 다케시타·요요기 서·신주쿠 서·시부야 하치코 — 가상 배치, ADR-0082), HUD 안내·도움말은 임시 DOM(M08 대체). 승강장 끝(홈도어 밖)·주오선 쪽 가장자리는 열려 있고 구덩이 구조가 받는다. 차선 데이터 없는 골목 차도는 G 차도 판정 밖.
- [rail] 역 건물 = 선로·승강장 구간 벽만 레일 띠에서 잘림(ADR-0075) — 잘린 가장자리 두께 없음, 회랑 밖 벽 유지(승강장 바깥쪽 시야 일부), 선로 위 건물 충돌 제외 유지(역 동선은 M07-T06).
- [rail] 항공사진 대조 1 m 초과 15 %(T01 ⚠️ — 0.49 m/px 한계, 시부야 데크·고층 그늘), 역간 소요 = 곡선 그대로라 실제보다 짧다(시부야→하라주쿠 91 s vs ≈ 2분, 근사 — 노선별 여유 계수 후보).
- [trains] LOD0 창 = 구멍(유리 반사 없음), 차내 벽 안쪽 = 스테인리스 색, 차내 안내 화면 면은 빈 발광(글자 = 화면 오버레이), 터널 입구에서 칸 통째 사라짐(긴자선 고가 끝), 차임·음성 없음(M09).
- [trains] 긴자선 GTFS 키 대기(ODPT) — 시부야 고가에 긴자선 열차가 아직 없다. 종착 시부야는 도착·출발 열차가 서로 다른 선로 트립이라 승강장에서 바뀐다(block_id 미사용).
- [tests] 이 PC에서 실제 GPU 측정·Docker와 동시에 `pnpm test`를 돌리면 `crowd-lod`(틱 p95 ≤ 12 ms)·`miniflare`(5 s) 가 가끔 실패 — 단독 재실행은 통과(2026-10-06 확인).
- [physics] 역 에스컬레이터 **데이터 없음**(M07). 육교·계단 = M05-T08(ADR-0056, 램프 프록시 위 수평 속력 유지). 높이장 재질 = asphalt 고정(보도 triMesh만 tile) — 높이장 삼각형별 재질은 발소리(M09) 때.
- [bridges] 교량·계단은 L0 overrides에만(HLOD 없음). OSM `footway bridge=yes` 단독 육교·공원 비탈 계단(두 끝 지형) 메시 없음. 계단 블록을 걷어낸 자리에 PLATEAU 옆벽이 일부 남을 수 있음. freecam이 상판 슬래브 안이면 검은 면(블룸 켜면 화면 전체 — NaN 의심, 별도 작업 칩).
- [trees] L1 HLOD 나무 카드·HLOD 지면 녹지 색 미구현 → L0 반경(384–768 m) 밖 공원은 회색 지면(요요기 상공 골든뷰). PLATEAU veg 원천 없음. 규칙 가로수는 PLATEAU LOD1 도로 구역(보도 분류 없음)에선 안 생김.
  빽빽한 숲 나무 GPU 3–6 ms(상세 LOD 잎·그림자) — 대안 ADR-0052. 잎은 알파 테스트 계단(TAAU 완화). `?trees=0` = 나무 끔(비용 비교·flicker e2e).
- [signals] 5갈래 이상 교차로의 세 번째 방향 신호는 가까운 그룹(2현시 모델, ADR-0062). 옛 빌드(코드 없음)는 모든 신호가 같은 박자. 같은 위치 중복 신호는 0.5 m 중복 제거로 해결(M06-T02).
- [props] 전선은 전주 사이 직선(5가닥, 110–170 m에서 사라짐), 가로등 규칙 배치 없음(OSM 희소), 차량 신호 방향당 1개, 소품 야간 발광 없음(M09-T03), PLATEAU frn·무전주화 지구 미사용(ADR-0051).
  three `stats.triangles`가 합친 풀의 퇴화 삼각형까지 센다(+0.5M). 첫 표시 12.1–12.7 s ⚠️ — 선컴파일 병렬화·소품 풀 지연 컴파일 검토(T07/T08).
- [roads] 옹벽(DEM 급락) 옆 보도는 벽 기하 없이 1.5 m 띠 뒤 급경사 흙면, 횡단보도 앞 연석 낮춤 없음, 보도 윗면 가장자리 정점 4 m 간격 → 치마 사이 ≤ 1 cm 선(ADR-0049).
- [markings] PLATEAU frn 横断歩道·停止線 우선(ADR-0058) — PLATEAU 区画線·車線·規制標示(1010–1040·1200)는 미사용(OSM 차선과 이중선 방지). OSM만 있는 횡단(≈ 950)은 규칙 폭·위치 그대로, 회전 화살표·버스 정류장·자전거 표시 없음, 차선은 OSM lanes 태그 의존(ADR-0050). ⚠ ODbL 파생 DB(osm-derived.gpkg) 공개는 M11-T05.
- [streaming] 순간이동을 이어 하면 이전 목적지 작업이 큐(동시 8·대기 16)에 남아 스로틀에서 새 발밑 L0가 늦게 온다(Fast 3G 3번째 순간이동 뒤 4분+ 공중 고정 — 낙하 없음). 발밑 L0 우선·이전 목적지 취소는 M08 transition(`whenReady`)과 함께(ADR-0046).
- [avatar] Rocketbox 리그 23뼈 — 손가락·표정 애니메이션 없음(편 손 고정), 발 IK 없음(재생 속도 [0.75, 1.6] 자르기 → sprint 6.81 m/s 클립을 5 m/s에 쓰면 약간 미끄럼). ADR-0057.
- [worker] 이 PC에서 miniflare 테스트 'GET 200 … ETag'가 5 s 시간 초과(HEAD에서도 같음 — 환경). 로컬 전체 테스트는 `SANPO_SKIP_MINIFLARE=1` 고려.
- [physics] 셀 콜라이더 = 건물(0.3 m 단순화) + 높이장 + 보도 triMesh + 소품 프리미티브(M05-T03, 64 m 블록 합성). 나무 줄기 = M05-T04. CI(SwiftShader)에선 워커가 CPU 경합으로 적재 틱이 길다(기록만).
- [night] 광원 = 규칙 배치(가상)·그림자 없음, HLOD 창 = 3.4 m 고정 층 격자, 나무 잎은 가로등을 받지 않음(산란광만), 야간 간판·영상 화면은 낮과 같은 발광(ADR-0078). 절대 프레임 시간(2560×1440 High 21–27 ms, 21 W)은 dev 서버 기준.
- [render] 동적 해상도는 60 Hz 수직 동기에서 여유를 못 재 "시도-후퇴"로 0.05씩 오르내린다(15 W 1080p High: 120 s에 19회, 0.5–0.85). 정지 떨림에는 영향 없음(ADR-0038 측정) — 선명도 변화가 거슬리면 시도 간격·히스테리시스 조정.
- [perf] **이 PC GPU 전력 상한이 15 W ↔ 30 W로 바뀐다**(LG gram 17 17ZD90R, RTX 3050 4GB Laptop, 기본 30 W·최대 45 W, 전원 모드 최고 성능) — 15 W에선 2배 느림.
  측정은 행마다 `nvidia-smi enforced.power.limit` 기록. 15 W 기준 1080p Medium 회전 15.4–17.0 ms(2뷰가 16.6 ms 살짝 초과 → 동적 해상도가 흡수), 30 W 8–9 ms(ADR-0039).
- [perf] WebGPU 타임스탬프 합은 실제 프레임의 ≈ 1/4(클럭 비율) → 비중(`stats().gpu.passes`)만 신뢰, 절대값은 무제한 프레임 rAF p50. `pnpm perf`(M02-T07~)에 반영 필요.
- [render] TAAU(1080p Medium ≈ 12 %)는 three 패치 없이 경량화 불가 → 동적 해상도로 흡수(ADR-0039). L0 반경 축소(HLOD 우선)도 보류.
- [render] 정지 화면 원경 수평선 부근 서브픽셀 건물 윤곽의 TAAU 재구성 반짝임 잔존(>12 단계 0.047 % 픽셀, ADR-0038). 대안: TAAU 분산 감마 1.5 패치(−30 %, 고스팅 위험), 원경 윤곽 사전 필터링.
- [perf] 첫 표시 ≈ 11 s(12 s 목표 근접) — 선컴파일 ≈ 5 s·대기 LUT. 첫 표시 직후 HLOD 1–2 s 디졸브(ADR-0033). T07/T08에서 선컴파일 병렬화 검토.
- [render] 차도–비도로(광장·주차장) 경계 `_SURF` 1 m 계단 잔존(차도–보도 경계는 보도 메시가 덮음, M05-T01). 녹지는 M05-T04에서 잔디로.
- [pipeline] PLATEAU 동일 평면 중복 면 z-파이팅 잔존(WebGL2 원점 재설정 e2e ≈ 70 px). 벽–벽 중복 제거는 필요 시 M05-T07.
- [render] takram 패치 + three 패치(`getViewPosition` 역-Z, ADR-0040)는 three r186 전용 — three/takram 버전을 올리면 패치 재확인.
- [pipeline] GSI DEM 2025판 표고는 JGD2024(2025 개정) 기준, PLATEAU는 JGD2011 → LOD3 차도 정점 vs dem_1m 차 중앙값 +0.05 m(IQR −0.03~+0.18, p95 +8.2 m = 고가도로). M01-T05는 도로 메시 없음 → M03 도로 빌드 때 도로면 우선 스냅 여부 결정.
- [pipeline] `fetch` 미구현 → zip에서 필요한 것만 수동 해제(`data/raw/plateau-{shibuya,shinjuku,meguro}/extracted/`: MVP 24메시 udx/bldg·tran + codelists + schemas, 2026-09-29; udx/brid는 시부야·신주쿠 2026-10-02). 23구 zip은 풀지 않음(hlod-prep 스트림). 標高タイル은 hlod-prep이 받음. fetch 구현 시 lock sha256 검증.
- [pipeline] `normalizePlateau`는 대상 셀 버킷을 메모리에 모두 보유 → MVP 294셀은 `NODE_OPTIONS=--max-old-space-size=12288`로 통과(2026-09-29). 23구 전체 L0로 넓힐 때 셀별 스필 필요.
- [pipeline] 건물 셀 배정 중심점 = 모든 면 정점 평균(installation 포함). M01-T05 실측: 셀 밖 돌출 최대 68.2 m(L0_-1_0, 허용 256 m) → 유지. 발자국 기준 전환은 294셀 빌드에서 문제가 보이면.
- [pipeline] 도로 레코드는 TrafficArea 단위로 매우 잘게 나뉨(3×3에 27.7k) → M03 도로 메시 빌드 시 병합/삼각분할 비용 확인.
- [ci] e2e = 부트·렌더 스모크·디코드·정지 떨림·물리(워커·셀 콜라이더)·걷기(`walk.spec.ts`) — WebGL2/SwiftShader. WebGPU 경로·실제 성능·골목 카메라·3G 보행은 로컬 실제 GPU 스크립트(세션 scratchpad `walkbot/campen/throttle.mjs`)로 확인. staging `smoke.sh`는 아직 `/fixtures/world-mini/world.json`을 검사하지 않는다.
- [e2e] 클라우드 세션 Chromium은 Playwright 번들 버전과 달라 `PW_CHROMIUM_PATH=/opt/pw-browsers/chromium pnpm test:e2e`로 실행. 실행 전 떠 있는 `vite preview`가 있으면 `reuseExistingServer`로 **옛 빌드**를 테스트하니 먼저 종료할 것.
- [perf] 초기 다운로드(첫 표시 시점 전송량, staging `GOLDEN_BOOT=1`) 22.8 MB(2026-12-23 엣지 압축 뒤, 전 30.1 — ADR-0123) — 예산 60 MB. L0 셀이 커질수록(소품·나무·표시) 늘어난다 → 태스크마다 기록.
- [render] 셀 추가 프레임의 GPU 업로드(다음 render에서 발생): 큰 L1 셀 1개(≈ 7 MB)가 그 프레임 render를 5–10 ms 늘린다(프레임 드롭은 없음, 18.3 ms 최대). 업로드 분할·HLOD 셀 크기는 `pnpm perf`(M02-T07~) 뒤 판단(ADR-0025). 첫 프레임 render 33–57 ms(초기 업로드) 1회.
- [render] L0 셀은 페이드 인 없이 즉시 나타나고 부모 그룹이 0.3 s 디더로 사라진다(겹침 0.3 s, 점묘). freecam 관심점엔 forward가 없어 뷰 쐐기 우선순위 미적용(traversal 개선 시).
- [game] 게임 번들(three 포함) ≈ 1.05 MB(gzip 300 KB) → Vite 500 kB 경고. 코드 분할은 M03(후처리·대기 추가 시) 재검토.
- [fixtures] world-mini·plateau-mini는 생성물 → 셀 포맷·빌드 코드 변경 시 `docker/run.sh node tools/pipeline/src/cli.ts fixture`로 재생성(`fixtures.test.ts`가 불일치를 알려 줌). plateau-mini 건물은 appearance 제거로 UV 없음, 도로는 normalize 테스트용(셀 빌드에 도로 섹션 없음).
- [game] 부트 상태 화면(src/status-view.ts)은 DOM 임시 구현 → @sanpo/ui(M08) 로딩 화면으로 대체.
- [streaming] 워커 사망 시 진행 중 작업은 `worker` 오류 → lifecycle `failed` → 60 s 뒤 재요청(더 빨리 재시도할지는 T07 실측 후). 워커가 'failed'(재시작 포기)면 풀이 다음 호출/메시지 때 sweep으로 정리.
- [streaming] Cache Storage 세션 간 LRU는 저장 순서(FIFO) 근사, 기존 항목 크기는 Content-Length(없으면 1 MiB 가정) — ADR-0023. 브라우저에서 seed 시간 미측정(M02-T05/T07).
- [streaming] 디코드 시간은 클라우드 컨테이너 headless Chromium 값(ADR-0022). 실제 데스크톱 수치는 `?world=mini&probe=decode` → 콘솔 `__SANPO_DECODE_PROBE__`로 확인. e2e는 병렬 SwiftShader 테스트와 CPU 경합 → `postMs`는 중앙값으로 판정.
- [streaming] 재계산은 Node 실측 평균 0.41 ms(ADR-0023). 첫 호출 ≈ 8 ms(JIT) → 부팅 로딩 중이라 허용, 브라우저 수치는 `pnpm perf`(M02-T07~). 고고도 L1 +16셀 메모리는 M02-T04 HLOD 크기로 확인(ADR-0021).
- [worker] miniflare 통합 테스트는 `wrangler dev`를 띄워 ≈ 15–25 s(CI 포함). 느리면 `SANPO_SKIP_MINIFLARE=1`. 이 PC에 9/26–27부터 떠 있는 workerd 8개는 이번 세션 것이 아님(건드리지 않음).
- [publish] R2 S3 키가 없어 `api` 업로더(REST) 사용 중 — HEAD 검증은 Worker 경유. S3 키를 발급하면(대시보드 R2 → API 토큰, 두 버킷 Object Read & Write) 자동으로 `s3` 업로더.
- [ci] Biome `noExcessiveLinesPerFunction`이 일부 함수(예: 객체 반환 팩토리)를 놓침 → `scripts/check-size.ts`가 정본(docs/15 §2).
- [tile-format] `trees.inst`·`lights.bin`·`audio.json` 인코더/디코더 미구현(props.inst = M05-T03)(레지스트리·모델 타입만) → 해당 태스크(M04~)에서 추가. 헤더 gzip(flags bit0)은 v1 미지원(ADR-0017).
- [pipeline] validate 미구현 항목: 랜드마크 20곳 정확도 샘플, report.html(현재 report.json·report.md), world.json·셀 간 교차 검사 일부. 증분 캐시(`data/build/.cache`)도 미구현 → 매 빌드 전체 재생성(3×3 ≈ 5 s).
- [pipeline] terrain `_SURF`는 전부 7(plaza) 임시값 → M03 도로·녹지 분류. buildings.mesh는 면별 정점(weld 없음, 정점/삼각형 ≈ 1.9) → 크기 문제 시 weld.
- [pipeline] world.json의 `files.materials/rail/map`은 아직 없는 파일을 가리킨다(스키마 필수 필드) → 각 태스크(M03/M07/M08)에서 생성.
- [pipeline] HLOD: 2020(L2/L3) vs 2025(L0/L1) 원천 차이로 원경 전환 시 일부 건물 등장·소멸 가능. 항공사진 지면색(04 §4.5 L2)·나무 임포스터는 M03/M04. 2020 원천 용도 코드가 대부분 null → 야간 점등 단계 기본 6.
- [tools] `pnpm pipeline`은 `normalize`·`build`·`validate` 구현. terrain normalize·build는 GDAL 필요 → 컨테이너 전용. 재현성(gzip=zlib 버전)은 컨테이너 기준.
- [geo] 골든 재생성 `--check`는 pyproj가 필요해 CI 미포함 → 파이프라인 CI(M01-T05 이후)에서 pyproj 설치 후 추가 검토.
- [geo] build가 world.json `crs`를 `WORLD_ORIGIN`에서 생성(validate로 확인), 게임 부트(`world-load.ts checkManifest`)도 `WORLD_ORIGIN`과 대조(M01-T07). 셀 전체 해시(hash32) 검사는 메인 스레드 예산 때문에 M02 디코드 워커로.

## Notes (M00-T03 조사 결과)
- **세션 종료 시 `pnpm codemap` 자동 실행 훅: 적용 안 함.** Claude Code `SessionEnd`는 clear/logout/입력 종료 등에서 발화하고 공유 1.5 s 예산·차단 불가. 클라우드 세션은 명시적 종료 없이 비활성 VM 회수로 끝나 발화가 보장되지 않고, 발화해도 결과가 커밋·푸시되지 않은 채 컨테이너와 함께 사라진다. 대안: `/handoff` 7단계(수동) + CI `records` 잡(커밋본 ≠ 재생성 결과면 실패)이 누락을 막는다. 필요 시 `Stop` 훅(턴마다 codemap 갱신, `stop_hook_active` 가드)을 별도 검토.
- 프리뷰 URL은 staging Worker의 버전(`pr-<N>` 별칭)이며 staging 바인딩을 공유한다.

## Decisions Pending
- ✅ 국토지리원 측량법 제30조 사용 승인 2026-12-22(R 8JHs 697) — 화면·크레딧·저장 사진에 표시(03 §6.1)
- M06 사전 2 ⚠️: 스크램블 등 PLATEAU 밖 횡단의 ≤ 0.5 m 수치 검증 — 고해상도 정사영상(유료·별도 라이선스 가능) 도입 여부.

## Pre-flight (사람이 해야 할 일)
- [x] GitHub 저장소 + Actions 시크릿(`CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`)
- [x] GitHub Environment `production` 생성 + Required reviewers 지정
- [x] workers.dev 서브도메인 등록 — staging: https://tokyo-sanpo-staging.kolom1357.workers.dev (`/api/health` 정상)
- [ ] Cloudflare: R2 버킷 2개(`sanpo-world-prod`, `sanpo-world-dev`), KV 1개 → 생성 후 `apps/worker/wrangler.jsonc` 주석대로 바인딩 추가(ADR-0015)
- [ ] ODPT 개발자 등록(도쿄메트로 GTFS 키) — 컴파일러 완료(M07-T02), 키는 환경 변수 `ODPT_CONSUMER_KEY`로만(파일·로그 금지) → `pnpm pipeline fetch --source odpt-tokyometro --update-lock`
- [x] 파이프라인 빌드 머신(16 GB+ RAM, Docker) — 로컬 Windows PC + Docker Desktop(16코어, 16 GB 할당)
- [x] 국토지리원 기반지도정보 DEM 다운로드(533935·533945, DEM1A/5A 2025-08-22)
