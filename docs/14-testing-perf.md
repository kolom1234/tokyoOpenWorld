# 14 — Testing, Quality & Performance

## 1. 테스트 피라미드
| 층 | 도구 | 대상 | 규칙 |
|---|---|---|---|
| 단위 | Vitest | 순수 로직: geo 변환, 셀 키, 우선순위 점수, TKC 인코드/디코드 round-trip, IDM, 신호 현시, 열차 운동 프로파일, 시간표 컴파일, 날씨 전이, 세이브 마이그레이션 | 패키지마다 `test/`. 공개 API 기준 테스트 |
| 골든 값 | Vitest | 좌표 변환: pyproj로 산출한 기준점 20개(스크램블, 신주쿠역, 도청 등) 오차 < 1 mm | `packages/geo/test/golden.json` |
| 파이프라인 | Vitest + 픽스처 | `tests/fixtures/plateau-mini/`(건물 5동, 도로 3개, DEM 1셀 창) → normalize → 셀 1개 빌드 → 스냅샷 해시(`expected.json`, gzip 섹션은 해제 바이트 기준) + `world-mini` validate | 결정론 검증(2회 빌드 바이트 동일) |
| 워커 통합 | Vitest(browser mode) 또는 Playwright | 물리 워커: 캐릭터가 계단 3단 오르기, 연석 올라서기, 차량 0→60 km/h 시간 범위, 자전거 직진 안정 | 수치 허용 오차 명시 |
| E2E 스모크 | Playwright(Chromium) | 부팅(`?world=mini` 픽스처 월드) → 스폰 → 10 s 걷기 → 모드 전환 → 오류 없음. 현재(M01-T07): 부팅 + 월드 데이터 로드(`#app[data-world=loaded]`)까지 | CI는 WebGL 폴백 강제(`?backend=webgl`, M01-T06~). 정지 떨림(`flicker.spec.ts`): `?forcePost=1`로 SwiftShader에서 GTAO+TAAU 체인, 연속 8프레임 휘도 차(ADR-0038). **대기는 상태 기반**(`tests/e2e/game.ts`): 오버레이 `data-settled`(스트리밍·HLOD 페이드·머티리얼·첫 품질 티어) + 프레임 수, 키 탭 = 2프레임 처리 뒤 확인, 캡처 = 게임 루프 직후 캔버스(page.screenshot 아님), 캡처 PNG 픽셀 판정 = Node 디코드(`tests/e2e/png.ts` — 브라우저 getImageData는 SwiftShader GPU 프로세스 큐 뒤에서 호출당 14–23 s). 기본 5 s 단언은 이미 도달한 상태 확인에만, 도달 대기는 `STATE_TIMEOUT_MS`. 워커 2(로컬·CI 동일). 상태만 보는 스펙 = 640×360(`STATE_VIEW` — SwiftShader 비용 ∝ 픽셀, ADR-0085), 픽셀 스펙은 각자 크기. 실제 GPU 역 동선 = `pnpm stations`(CI 제외) |
| 골든뷰(시각 회귀) | Playwright + 스크린샷 비교 | §3 카메라 북마크 6곳, 고정 시각·날씨·시드 | 픽셀 차 임계 2%(SSIM ≥ 0.97). 로컬 WebGPU 머신에서 갱신 |
| 성능 | `pnpm perf` | §2 예산 | CI 비차단(리포트), 릴리스 전 차단 |

- **가짜 Pointer Lock(2026-12-07)**: 모든 Playwright 스펙(e2e·골든)은 `test`를 `tests/shared/no-pointer-lock.ts`에서 가져온다(biome `noRestrictedImports`). 컨텍스트마다 초기화 스크립트가 `requestPointerLock`·`exitPointerLock`·`pointerLockElement`를 흉내 낸다(잠금 상태·`pointerlockchange`만 — 게임의 자동 일시정지·잠금 중 시점 회전 분기는 그대로).
  이유: Windows에서는 headless Chrome도 실제 잠금을 걸고, Chrome이 ClipCursor로 사용자의 시스템 커서를 보이지 않는 창 영역에 가둔다. 같은 노트북에서 작업하던 사람의 커서가 테스트 동안 한 구역에서만 움직였다(ETW로 호출자 확인). 실제 잠금 동작 자체는 사람이 브라우저에서 확인한다.

## 2. 성능 예산 (High 티어, 1440p, RTX 3060급 / M1 Pro급)
| 지표 | 예산 | 측정 |
|---|---|---|
| 프레임 p50 / p95 | ≤ 14 ms / ≤ 20 ms | 스크립트 비행 경로 3종(스크램블 도보, 메이지도리 주행, 신주쿠 상공 비행) |
| 메인 스레드 작업/프레임 | ≤ 6 ms (스트리밍 적용 ≤ 2 ms 포함) | `performance.measure` 구간 |
| 물리 틱 | ≤ 4 ms @120 Hz (워커) | 워커 내부 타이머 |
| sim 틱 | ≤ 12 ms @30 Hz (워커) | 동상 |
| JS 힙 | ≤ 1.5 GB | `performance.memory`(Chromium) |
| GPU 메모리 추정 | ≤ 2.0 GB | renderer.info + 텍스처 합산 |
| 초기 다운로드 | ≤ 60 MB | 첫 표시까지 끝난 요청의 전송 바이트 — 배포본 `GOLDEN_BOOT=1`(dev 서버는 코드가 번들 전이라 `pnpm perf`는 데이터·에셋만 판정, ADR-0123) |
| 첫 플레이 가능 | ≤ 12 s (100 Mbps, 캐시 없음) | 부팅 타임라인 |
| 스트리밍 정지 | 0회 (도보·차량 60 km/h) | "발밑 셀 미적재" 이벤트 수 |
- 결과는 `perf-results/<date>.json`(원본, AI 읽기 금지) + `docs/generated/perf-latest.md`(자동 요약: 지표·예산 대비·초과 항목, ≤ 60줄). 예산 초과 시 원인 태스크 생성.
- 구현(M11-T01, ADR-0100): `pnpm perf`(tests/golden/perf.spec.ts — 실제 GPU Chrome, CI 제외, `?perf=1`·vsync 해제·High·동적 해상도 끔). 주행 경로는 메이지도리 대신 스크램블 출발 차선 자동 주행. 기준 GPU = RTX 3050 4GB Laptop 한 대(2종 판정 ⚠️). 메인 스레드 = rAF 콜백 합(GPU 역압 대기 포함) + 스케줄러 시스템별(`Scheduler.timings`).
- **코드 전후 판정은 같은 세션 A/B(2026-12-08)**: 기준 노트북(i7-1360P + RTX 3050, 한 냉각)은 같은 코드도 날에 따라 p50이 ≈ 50 % 달라진다.
  예: 11-26 코드의 비행 p50이 11-26에는 15.5 ms, 12-08에는 17.7–24.7 ms였다. 이날 병목은 렌더 CPU 제출이었다(GPU 중앙 21–26 W / 상한 34 W, 부하 중 CPU 실효 클럭 ≈ 2.2–3.0 GHz — 최대 터보 5.0 GHz).
  → `perf-latest.md` 날짜끼리 비교하지 않는다. 기준 커밋과 번갈아 3회 돌린다(방법: tests/golden/README §성능).
  12-08 재측정 결과, T09–T13 전후 p50 차이는 도보 −1.2·주행 −0.4·비행 +1.4 ms였다. 같은 코드 안 퍼짐이 최대 11 ms라 회귀 없음으로 판정했다. 포토 DOF 첫 켜기·첫 표시도 차이 없음.
  12-20 재측정(셀 배치 뒤, `PERF_QUERY=batch=0` ↔ 기본 3쌍 — ADR-0122): 도보 p50 켬이 3쌍 모두 +2.7–3.3 ms(장면 패스 GPU ≈ +35 %), 주행 같음, 비행 p50 −2.8·−4.2·+3.0 ms / p95 +11·+10·0 ms. JS 힙 +≈ 530 MB(페이지 CPU 배열). 프레임·메인 예산은 여전히 초과.
  12-22 페이지 CPU 배열 제거 뒤(ADR-0122 Amendment 3, 코드 A/B 변경 전 4·후 3회): JS 힙 최대 1,260–1,712 → 496–606 MB, 프레임 p50·p95는 차이를 못 찾음. `perf-latest.md`는 12-19 전체 측정(제거 전)이다.
  12-23 합친 그리기·헛일 제거 뒤(ADR-0124, 코드 A/B 3쌍): 메인 p95 도보 26–28 → 20–23 · 비행 24–27 → 19 ms, 50 ms 넘는 프레임 33 → 9회. 프레임 p50은 그대로(GPU가 정함) — 예산은 여전히 초과. p50만 보면 간격이 고르게 된 것을 악화로 읽기 쉬우니 평균·p95를 함께 본다.
  12-26 그리기 순서·조각 컬링 뒤(ADR-0125): 고정 시점 장면 패스 GPU −11–22 %(스크램블 정오 7.41 → 5.68 ms), 그림자 −20 %. 이동 중 프레임 시간은 거의 그대로 — 이 노트북은 다시 메인 스레드(≈ 15–17 ms)가 정한다.
  GPU 패스 A/B는 **같은 프레임의 후처리 패스로 나눈 비**로 본다(클럭 변동이 지워져 ±2 % 안). 그림자 패스(장면 이름 `Shadow Map […]`)를 분모에 섞지 않는다.
  12-26 제출 한 번·멈춤 제거 뒤(ADR-0126): 도보 vsync 프레임 간격 평균 18.6 → 17.7 ms·p95 32 → 24 ms(3쌍 평균), 주행 21.4 → 19.4 ms·비행 18.5 → 17.4 ms(2쌍 평균), 해 질 녘 멈춤 1.7–5.4 s → 0.1 s 이하. 메인 스레드 계산 시간은 그대로(540p 고정 측정 ≈ 9.5–10 ms) — 예산 6 ms는 여전히 초과.
  **vsync를 끈 rAF 간격은 믿지 않는다**(ADR-0126): 프레임이 GPU 앞에 최대 335개(≈ 5 s) 쌓이는 동안 간격이 실제보다 짧다. 보고서의 "GPU 완료 간격 평균"을 함께 보고, 체감·끊김은 vsync를 켜고 잰다(`PERF_VSYNC=1`).
  메인 스레드 함수 단위 비교는 Chrome을 고성능 코어에 묶고(`ProcessorAffinity`) 잰다 — 묶지 않으면 같은 코드가 1.7배까지 흔들리고, 묶으면 ±2 %다.
  측정 전 확인: 전원 연결, 다른 GPU 작업 없음(`nvidia-smi --query-compute-apps=name`), 덮개·전원 버튼(대기 모드에 들어가면 페이지가 사라져 회차가 실패한다).
  같은 날 낮 같은 하네스 도보 2쌍은 반대로 켬 −9 ms였다(CPU에 묶인 상태). CPU·GPU 중 어디에 묶였는지와 VRAM 여유(4 GB)에 따라 판정이 뒤집히니, 한 세션 A/B만으로 결론 내지 않는다.

## 3. 골든뷰 북마크 (`tests/golden/views.json`)
| ID | 위치 | 시각/날씨 | 목적 |
|---|---|---|---|
| `shibuya-scramble-noon` ★ | 스크램블 교차로 북서 모서리, 지면 + 7 m | 5/15 12:01:36(전방향 보행 10 s, M06-T07) 맑음 | 건물·노면표시·군중 밀도·대각 횡단 |
| `shinjuku-west-highrise` ★ | 서신주쿠 초고층가 동쪽 가로 → 도청 | 6/21 17:30 맑음 | 초고층 커튼월·반사·대기 산란 (구 `shinjuku-west-dusk`) |
| `yoyogi-aerial-300m` ★ | 요요기 공원 상공 300 m → 신주쿠 | 5/15 10:00 맑음 | HLOD 원경·공중원근·스카이라인 |
| `shibuya-residential-lowrise` ★ | 富ヶ谷 저층 주택가(L0 −4,−3), 지면 + 11 m | 5/15 14:00 맑음 | 주택·맨션 파사드·지붕·지면 |
| `shibuya-scramble-night-rain` | 스크램블과 동일 | 5/15 21:00 비 | 젖은 노면 반사·간판·광원 |
| `shibuya-scramble-night` | 스크램블과 동일 | 5/15 21:00 맑음 | 야간 조명(창 점등·간판·가로등, M09-T03) |
| `omotesando-zelkova-autumn` | 오모테산도 느티나무길 | 11/15 15:00 맑음 | 식생·계절·그림자 |
| `aerial-shinjuku-400m` | 신주쿠 상공 400 m | 5/15 16:00 맑음 | HLOD 전환·원경 스카이라인 |
| `yamanote-front-view` (M07에서 추가) | 하라주쿠→요요기 전면 전망 | 10:00 흐림 | 철도 스플라인·선로 주변 |
- ★ = core 4장: M03부터 렌더 태스크마다 before/after를 `docs/screenshots/M03/<task>/<id>.jpg`(1920×1080 JPEG)로 남긴다.
- 실행·환경 변수: `tests/golden/README.md`. 실제 GPU Chrome 2560×1440, `#app[data-golden=ready]`(스트리밍 큐 0·HLOD 페이드 0·추가 조건 1.5 s 유지) 뒤 캡처.
- 재현성 기준: 동일 머신 연속 2회(새 브라우저 컨텍스트) SSIM ≥ 0.99(`GOLDEN_REPEAT=1`).

## 4. 실측 정확도 검증
- 랜드마크 20곳 높이: 파이프라인 validate 단계(04 §4.6).
- 도로 중심선: OSM 대비 무작위 100점 오차 ≤ 1.5 m.
- 시각 비교: 자체 촬영/사용권 확보 사진과 동일 화각 골든뷰를 나란히 놓는 수동 체크리스트(`docs/generated/fidelity-review.md`, 마일스톤마다).

## 5. 품질 게이트 (PR 머지 조건)
1. `pnpm check` 통과 (Biome, tsc `--noEmit` strict, dependency-cruiser).
2. `pnpm test` 통과, 변경 패키지 커버리지 하락 없음(순수 로직 패키지 목표 80%).
3. 공개 API 변경 시 모듈 카드 갱신 확인(PR 템플릿 체크박스).
4. 새 외부 소스 → ATTRIBUTION/sources.lock 갱신.
5. 파일 400줄 / 함수 60줄 제한(Biome 규칙 + `scripts/check-size.ts`).
