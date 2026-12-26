# perf-latest (자동 생성 — `pnpm perf`, tests/golden/perf.spec.ts)

측정 2026-12-26T13:27Z · viewport 2560×1440 · quality high · dynres off · seconds 40
경로(값 순서): walk = 스크램블 도보 · drive = 시부야 시가지 주행 · fly = 신주쿠 상공 비행

| 지표 | 예산(14 §2) | 값 | 판정 |
|---|---|---|---|
| 프레임 p50 | ≤ 14 ms | 16.93 ms / 20.35 ms / 17.31 ms | ⚠️ |
| 프레임 p95 | ≤ 20 ms | 34.64 ms / 35.17 ms / 34.97 ms | ⚠️ |
| 메인 스레드/프레임 p95 | ≤ 6 ms | 21.04 ms / 24.89 ms / 20.87 ms | ⚠️ |
| 물리 틱 최대 | ≤ 4 ms | 2.85 ms / 3.49 ms / 1.82 ms | ✅ |
| sim 틱 p95 | ≤ 12 ms | 11.42 ms / 10.84 ms / 12.88 ms | ⚠️ |
| JS 힙 최대 | ≤ 1536 MB | 514 MB / 705 MB / 648 MB | ✅ |
| GPU 메모리(장치 증가분) | ≤ 2048 MB | 14 MB / 128 MB / 135 MB | ✅ |
| 스트리밍 정지 | 0회 | 0 / 0 / 0 | ✅ |
| 초기 다운로드 | ≤ 60 MB | 130 MB | ⚠️ |
| 첫 표시 | ≤ 12 s | 10.57 s | ✅ |

| 경로 | 프레임 p50/p90/p95/p99/최대 ms(>25 ms %) | GPU 완료 간격 평균 ms(밀린 프레임 최대) | 메인 p50/p95/최대 ms | 드로우콜 | 삼각형 M | 렌더 스케일 최소 | GPU W 중앙/최대(상한) |
|---|---|---|---|---|---|---|---|
| walk | 16.93/33.44/34.64/35.84/333 (19.1%) | 17.28 (337) | 13.45/21.04/48.78 | 353 | 5.08 | 0.85 | 30/38.1 (37.5) |
| drive | 20.35/32.35/35.17/75.31/192.05 (14.9%) | 20.45 (334) | 18.53/24.89/182.3 | 395 | 5.56 | 0.85 | 25.2/29.3 (36.8) |
| fly | 17.31/34.07/34.97/42.44/314.85 (21.8%) | 17.85 (334) | 11.42/20.87/315.97 | 298 | 5.07 | 0.85 | 24.4/27.8 (36.8) |

- walk 시스템(프레임당 평균/최대 ms): render 11.089/46.7, renderPrep 0.755/10.5, sim/clock 0.241/1.7, audio 0.203/11.4, wiring.stations 0.088/1.9, traversal 0.079/0.5
- drive 시스템(프레임당 평균/최대 ms): render 15.78/146.7, renderPrep 1.259/44, sim/clock 0.228/1.1, traversal 0.208/17, audio 0.141/4, wiring.stations 0.067/1.6
- fly 시스템(프레임당 평균/최대 ms): render 10.518/311.5, renderPrep 0.96/8.7, sim/clock 0.222/1.2, audio 0.114/1.8, wiring.streamingRender 0.085/29.1, traversal 0.076/0.5
초과: 프레임 p50, 프레임 p95, 메인 스레드/프레임 p95, sim 틱 p95, 초기 다운로드
부팅 로그: 5.54 staged cells compiled (0 groups, 0 batch pages) 0 ms · 6.05 staged cells compiled (0 groups, 0 batch pages) 0 ms · 7.25 staged cells compiled (0 groups, 6 batch pages) 471 ms · 7.67 staged cells compiled (0 groups, 6 batch pages) 4 ms · 7.94 staged cells compiled (0 groups, 6 batch pages) 2 ms · 10.54 precompile atmosphere 9524 ms (compile 8754, first render 11, LUT 180), avatar 0 ms
포토 DOF 전환 최장 프레임(ms): baseline 29 · enter 24 · firstOn 1401 · off 8092 · againOn 513
- 기준 GPU는 이 PC 한 대(RTX 3050 4GB Laptop) — 14 §2의 "RTX 3060급 / M1 Pro급 2종" 판정은 ⚠️(다른 기기 미측정).
