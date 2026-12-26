# 골든뷰 (M03-T10)

고정 시점 스크린샷으로 렌더 변화를 눈·SSIM으로 비교한다. 14-testing-perf §3.

- 북마크: `views.json` — `eyeWF`/`lookWF`(WF 절대, TP m), 선택 `eyeAglM`/`lookAglM`(지면 기준, 부팅 대기 뒤 L0 높이장),
  `fovDeg`, `time`(JST ISO), `weather`, `seed`. `core: true` 4장 = M03 태스크마다 before/after.
- 게임: `?view=<id>`(+ `world=local`) → 해당 시점에서 부팅 대기(384 m L0) → 포즈 고정 →
  스트리밍 큐·HLOD 페이드·추가 조건(머티리얼·나무·간판·군중 팩 + 처음 채우기 — M06-T07)이 1.5 s 조용하면 `#app[data-golden=ready]`. 핸들 `globalThis.__SANPO_GOLDEN__`.
  시각·날씨는 sim 시계(M03-T03)가 생기면 적용한다(그 전에는 고정 태양).
- 캡처: 실제 GPU Chrome(`channel: 'chrome'`), 2560×1440, DPR 1. CI에서는 돌리지 않는다(GPU 없음).
  기본 **headless**(창 없음 — 하드웨어 WebGPU·High 그대로, headed와 SSIM 0.997, 2026-12-04). 창을 보려면 `GOLDEN_HEADED=1`. GPU·성능 수치를 비교할 땐 양쪽 모드를 같게.
  Pointer Lock은 가짜(`tests/shared/no-pointer-lock.ts`, 2026-12-07): Windows에서는 headless Chrome도 실제 잠금을 걸고, Chrome이 ClipCursor로 사용자 커서를 보이지 않는 창 영역에 가둔다(route·stations·soak는 캔버스를 클릭한다). 스펙은 `test`를 그 모듈에서 가져오고(biome `noRestrictedImports`가 강제), `browser.newContext()`로 만든 컨텍스트는 `addInitScript(fakePointerLock)`.

```bash
pnpm golden                                   # core 4장 → test-results/golden/latest/*.png + metrics.json
GOLDEN_SAVE=M03/T04 pnpm golden               # docs/screenshots/M03/T04/<id>.jpg(1920×1080 JPEG q0.85)도 저장
GOLDEN_REPEAT=1 pnpm golden                   # 새 컨텍스트로 두 번 캡처 → SSIM ≥ 0.99(동일 머신 재현성)
GOLDEN_BOOT=1 pnpm golden -g "boot transfer"  # 스폰 부팅 첫 표시까지 전송 MB(world/materials/assets/code). GOLDEN_BOOT_TAIL_MS=18000이면 그 뒤 누적 total도
GOLDEN_VIEWS=all|id1,id2  GOLDEN_LABEL=name   # 대상·출력 폴더
GOLDEN_QUERY='quality=high&gpuTiming=1'       # 추가 URL 쿼리
GOLDEN_HEADED=1 pnpm golden                   # 창을 띄워 실행(기본 headless)
GOLDEN_BASE_URL=https://tokyo-sanpo-staging.kolom1357.workers.dev GOLDEN_WORLD=api pnpm golden   # staging(실제 배포 월드)
```

- `test-results/golden/baseline/<id>.png`가 있으면 metrics.json에 `ssimVsBaseline`을 기록한다(기준 교체는 파일 복사). e2e는 `test-results/e2e`만 비운다(2026-12-08 전에는 test-results 전체를 지워 골든 캡처·기준이 사라졌다).
- 로컬 dev 서버 전송량은 번들 안 된 JS 모듈(≈ 36 MB)이 섞이고 셀이 엣지 압축을 거치지 않는다 → 예산(60 MB) 판정은 staging `GOLDEN_BOOT=1` 값으로(ADR-0123).
- SSIM: `ssim.ts`(8×8 창·보폭 4, Rec.709 휘도). 단위 테스트 `ssim.test.ts`(vitest 프로젝트 `golden`).

## 역 동선 (ADR-0082)
`pnpm stations` = `stations.spec.ts`(content/stations/access.json 모든 출구: 계단 F → 승강장 윗면 위·여유 ≥ 1 m → W 2 s → 승강장 F → 거리) + `route.spec.ts`(하라주쿠 → 신주쿠 열차 동선).
실제 GPU Chrome 1600×900, 스크린샷 `test-results/golden/{stations,route}/`. staging은 `GOLDEN_BASE_URL=… GOLDEN_WORLD=api pnpm stations`.

## 차량 주행 (M08)
`pnpm drive` = `drive.spec.ts`: 스폰 프리셋 `drive-course`(평지 직선 311 m — lanes.bin 직선 차선 연쇄 + 1 m 간격 아래 레이로 턱 없음 확인), `traffic=0&crowd=0&debug=1`.
세워 둔 카셰어 세단에 태워(`traversal.request('drive')`) 실제 키(W/S)로 0→100 km/h 시간, 60 km/h 풀 브레이크 거리(건조·`&wet=1`)를 rAF 표본으로 잰다.
GPU 전력은 nvidia-smi 1 s 표본. 결과 `test-results/golden/drive/metrics.json`, stdout `[drive] …` 줄. dev 서버가 떠 있으면 `GOLDEN_BASE_URL=http://localhost:5173 pnpm drive`.

## 성능 (M11-T01, ADR-0100)
`pnpm perf` = `perf.spec.ts`: 2560×1440 High(동적 해상도 끔, vsync 해제) — ① 스크램블 도보 ② 시부야 자동 주행(교통·군중) ③ 신주쿠 상공 비행 + 포토 DOF 전환 + 부팅.
결과 `perf-results/<날짜>.json`(원본) + `docs/generated/perf-latest.md`(예산 표). 환경 변수 `PERF_VIEWPORT=1920x1080`·`PERF_QUALITY=medium`·`PERF_SECONDS=40`·`PERF_GPU_TIMING=1`(패스 비중)·`PERF_QUERY`·`PERF_VSYNC=1`(실제 플레이처럼 vsync 켬 — 끊김 판정은 이쪽).
표의 "GPU 완료 간격 평균(밀린 프레임 최대)"은 GPU가 실제로 프레임을 끝낸 속도다. vsync를 끄면 프레임이 수백 개 쌓일 수 있어 rAF 간격만 보면 실제보다 빠르게 나온다(ADR-0126).
포토 DOF 전환은 맨 끝(첫 켜기 = 셰이더 컴파일이라 2.3–6.7 s로 흔들린다 — 실패해도 부팅 측정은 남는다).

**코드 전후 비교는 같은 세션 A/B로만**(2026-12-08): 이 노트북은 CPU·GPU가 냉각을 나눠 써서 같은 코드도 날·시각에 따라 p50이 ≈ 50 % 달라진다.
`perf-latest.md` 날짜끼리 비교하지 말고 기준 커밋과 번갈아 3회 돌린다.
1. `git worktree add --detach .claude/worktrees/perf-base <sha>` → 그 안에서 `pnpm install --frozen-lockfile --offline`.
2. `mklink /J <worktree>\data\build <repo>\data\build`(로컬 빌드 공유).
3. 기준: worktree에서 `SANPO_LOCAL_BUILD=<빌드 id> pnpm --filter @sanpo/game exec vite --port 5200 --strictPort`. 현재: 저장소에서 같은 명령을 `--port 5199`로.
4. `GOLDEN_BASE_URL=http://localhost:<5199|5200> pnpm perf -g "perf (①|②|③)"`를 번갈아 3회. 매번 `perf-latest.md`를 덮어쓰니 회차마다 복사해 둔다.
5. 정리: vite 두 개를 끄고, **정션을 먼저 `rmdir`(`/s` 없이)로 끊은 뒤** worktree를 지운다. 링크를 따라가는 삭제는 원본 `data/build`를 지운다.
