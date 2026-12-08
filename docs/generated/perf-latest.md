# perf-latest (자동 생성 — `pnpm perf`, tests/golden/perf.spec.ts)

측정 2026-12-07T17:35Z · viewport 2560×1440 · quality high · dynres off · seconds 40
경로(값 순서): walk = 스크램블 도보 · drive = 시부야 시가지 주행 · fly = 신주쿠 상공 비행

| 지표 | 예산(14 §2) | 값 | 판정 |
|---|---|---|---|
| 프레임 p50 | ≤ 14 ms | 24.94 ms / 28.83 ms / 20.1 ms | ⚠️ |
| 프레임 p95 | ≤ 20 ms | 47.92 ms / 50.52 ms / 45.97 ms | ⚠️ |
| 메인 스레드/프레임 p95 | ≤ 6 ms | 43.5 ms / 41.61 ms / 38.37 ms | ⚠️ |
| 물리 틱 최대 | ≤ 4 ms | 2.25 ms / 3.92 ms / 1.89 ms | ✅ |
| sim 틱 p95 | ≤ 12 ms | 13.32 ms / 11.7 ms / 15.82 ms | ⚠️ |
| JS 힙 최대 | ≤ 1536 MB | 682 MB / 751 MB / 764 MB | ✅ |
| GPU 메모리(장치 증가분) | ≤ 2048 MB | 28 MB / 75 MB / 298 MB | ✅ |
| 스트리밍 정지 | 0회 | 0 / 0 / 0 | ✅ |
| 초기 다운로드 | ≤ 60 MB | 137 MB | ⚠️ |
| 첫 표시 | ≤ 12 s | 10.63 s | ✅ |

| 경로 | 프레임 p50/p90/p95/p99/최대 ms(>25 ms %) | 메인 p50/p95/최대 ms | 드로우콜 | 삼각형 M | 렌더 스케일 최소 | GPU W 중앙/최대(상한) |
|---|---|---|---|---|---|---|
| walk | 24.94/38.54/47.92/62.86/244.24 (49.8%) | 22/43.5/204.76 | 293 | 7.34 | 0.85 | 30.9/36.6 (36.1) |
| drive | 28.83/46.58/50.52/70.36/1411.47 (65.6%) | 27.63/41.61/173.9 | 386 | 8.2 | 0.85 | 23.2/32.4 (33.8) |
| fly | 20.1/34.97/45.97/100.14/648.62 (34%) | 18.2/38.37/639.9 | 275 | 6.83 | 0.85 | 21.2/30.5 (34) |

- walk 시스템(프레임당 평균/최대 ms): render 21.866/202.8, renderPrep 0.912/9.1, input 0.317/14.6, sim/clock 0.239/1.4, audio 0.192/3.9, wiring.stations 0.083/0.7
- drive 시스템(프레임당 평균/최대 ms): render 26.076/171.8, renderPrep 0.979/5.2, input 0.357/15.3, sim/clock 0.225/0.8, traversal 0.187/1.4, audio 0.118/4.3
- fly 시스템(프레임당 평균/최대 ms): render 18.886/629.1, renderPrep 1/25.3, input 0.984/15.4, sim/clock 0.195/1.7, audio 0.11/7.3, traversal 0.065/0.6
초과: 프레임 p50, 프레임 p95, 메인 스레드/프레임 p95, sim 틱 p95, 초기 다운로드
부팅 로그: 9.14 precompile atmosphere 8112 ms (compile 7511, first render 49, LUT 413), avatar 1 ms · 9.46 staged cells compiled (75 groups) 1201 ms · 9.58 staged cells compiled (75 groups) 120 ms
포토 DOF 전환 최장 프레임(ms): baseline 30 · enter 34 · firstOn 2292 · off 697 · againOn 381
- 기준 GPU는 이 PC 한 대(RTX 3050 4GB Laptop) — 14 §2의 "RTX 3060급 / M1 Pro급 2종" 판정은 ⚠️(다른 기기 미측정).
