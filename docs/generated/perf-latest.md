# perf-latest (자동 생성 — `pnpm perf`, tests/golden/perf.spec.ts)

측정 2026-12-19T15:54Z · viewport 2560×1440 · quality high · dynres off · seconds 40
경로(값 순서): walk = 스크램블 도보 · drive = 시부야 시가지 주행 · fly = 신주쿠 상공 비행

| 지표 | 예산(14 §2) | 값 | 판정 |
|---|---|---|---|
| 프레임 p50 | ≤ 14 ms | 19.78 ms / 20.44 ms / 10.34 ms | ⚠️ |
| 프레임 p95 | ≤ 20 ms | 30.84 ms / 32.57 ms / 46.99 ms | ⚠️ |
| 메인 스레드/프레임 p95 | ≤ 6 ms | 21.8 ms / 23.89 ms / 42.16 ms | ⚠️ |
| 물리 틱 최대 | ≤ 4 ms | 0.99 ms / 3.45 ms / 1.08 ms | ✅ |
| sim 틱 p95 | ≤ 12 ms | 10.32 ms / 7.55 ms / 9.37 ms | ✅ |
| JS 힙 최대 | ≤ 1536 MB | 1349 MB / 1349 MB / 1247 MB | ✅ |
| GPU 메모리(장치 증가분) | ≤ 2048 MB | 26 MB / 65 MB / 54 MB | ✅ |
| 스트리밍 정지 | 0회 | 0 / 0 / 0 | ✅ |
| 초기 다운로드 | ≤ 60 MB | 132.2 MB | ⚠️ |
| 첫 표시 | ≤ 12 s | 11.46 s | ✅ |

| 경로 | 프레임 p50/p90/p95/p99/최대 ms(>25 ms %) | 메인 p50/p95/최대 ms | 드로우콜 | 삼각형 M | 렌더 스케일 최소 | GPU W 중앙/최대(상한) |
|---|---|---|---|---|---|---|
| walk | 19.78/23.1/30.84/37.39/299.13 (7.3%) | 17.85/21.8/298.38 | 291 | 7.27 | 0.85 | 36.5/37.2 (36.5) |
| drive | 20.44/25.8/32.57/55.46/261.34 (10.9%) | 18.71/23.89/269.5 | 371 | 8.18 | 0.85 | 30.4/34.7 (34.2) |
| fly | 10.34/31.54/46.99/186.19/464.01 (13.4%) | 9.39/42.16/436.56 | 272 | 6.8 | 0.85 | 26.5/31.1 (34) |

- walk 시스템(프레임당 평균/최대 ms): render 16.568/297.2, renderPrep 0.702/7.2, sim/clock 0.169/0.7, audio 0.146/4.2, wiring.stations 0.06/1.8, traversal 0.055/1.4
- drive 시스템(프레임당 평균/최대 ms): render 17.562/268.1, renderPrep 0.691/9.9, sim/clock 0.14/0.6, traversal 0.13/1.1, audio 0.089/2.5, wiring.stations 0.038/0.8
- fly 시스템(프레임당 평균/최대 ms): render 16.12/411.2, renderPrep 0.709/8.7, sim/clock 0.132/0.8, audio 0.079/10.5, wiring.streamingRender 0.057/21.5, traversal 0.051/0.6
초과: 프레임 p50, 프레임 p95, 메인 스레드/프레임 p95, 초기 다운로드
부팅 로그: 4.99 staged cells compiled (0 groups, 0 batch pages) 0 ms · 5.34 staged cells compiled (0 groups, 0 batch pages) 0 ms · 7.48 staged cells compiled (0 groups, 6 batch pages) 357 ms · 8.13 staged cells compiled (0 groups, 6 batch pages) 3 ms · 10.31 staged cells compiled (0 groups, 6 batch pages) 2 ms · 10.46 staged cells compiled (0 groups, 6 batch pages) 3 ms · 10.74 precompile atmosphere 9649 ms (compile 8969, first render 33, LUT 341), avatar 0 ms
포토 DOF 전환 최장 프레임(ms): baseline 24 · enter 25 · firstOn 5509 · off 545 · againOn 341
- 기준 GPU는 이 PC 한 대(RTX 3050 4GB Laptop) — 14 §2의 "RTX 3060급 / M1 Pro급 2종" 판정은 ⚠️(다른 기기 미측정).
