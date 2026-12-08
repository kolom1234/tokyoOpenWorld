# perf-latest (자동 생성 — `pnpm perf`, tests/golden/perf.spec.ts)

측정 2026-12-08T14:17Z · viewport 2560×1440 · quality high · dynres off · seconds 40
경로(값 순서): walk = 스크램블 도보 · drive = 시부야 시가지 주행 · fly = 신주쿠 상공 비행

| 지표 | 예산(14 §2) | 값 | 판정 |
|---|---|---|---|
| 프레임 p50 | ≤ 14 ms | 23.92 ms / 26.86 ms / 22.84 ms | ⚠️ |
| 프레임 p95 | ≤ 20 ms | 41.92 ms / 46.44 ms / 43.04 ms | ⚠️ |
| 메인 스레드/프레임 p95 | ≤ 6 ms | 36.26 ms / 37.09 ms / 38.15 ms | ⚠️ |
| 물리 틱 최대 | ≤ 4 ms | 2.3 ms / 5.29 ms / 2.18 ms | ⚠️ |
| sim 틱 p95 | ≤ 12 ms | 12.38 ms / 10.25 ms / 14.49 ms | ⚠️ |
| JS 힙 최대 | ≤ 1536 MB | 691 MB / 798 MB / 783 MB | ✅ |
| GPU 메모리(장치 증가분) | ≤ 2048 MB | 8 MB / 14 MB / 171 MB | ✅ |
| 스트리밍 정지 | 0회 | 0 / 0 / 0 | ✅ |
| 초기 다운로드 | ≤ 60 MB | 136.3 MB | ⚠️ |
| 첫 표시 | ≤ 12 s | 11.64 s | ✅ |

| 경로 | 프레임 p50/p90/p95/p99/최대 ms(>25 ms %) | 메인 p50/p95/최대 ms | 드로우콜 | 삼각형 M | 렌더 스케일 최소 | GPU W 중앙/최대(상한) |
|---|---|---|---|---|---|---|
| walk | 23.92/35.11/41.92/53.99/271.28 (44.3%) | 21.54/36.26/171.45 | 285 | 7.32 | 0.85 | 32.6/37.9 (35) |
| drive | 26.86/37.23/46.44/53.22/129.85 (59.2%) | 24.99/37.09/81.54 | 374 | 8.14 | 0.85 | 24.7/32.1 (33.9) |
| fly | 22.84/35.15/43.04/59.74/432.07 (43.2%) | 20.02/38.15/439.88 | 276 | 6.86 | 0.85 | 25.5/51.7 (33.8) |

- walk 시스템(프레임당 평균/최대 ms): render 21.025/167.2, renderPrep 0.874/6.1, sim/clock 0.243/19.6, audio 0.18/6.2, wiring.stations 0.082/0.9, traversal 0.076/1.4
- drive 시스템(프레임당 평균/최대 ms): render 23.783/80, renderPrep 0.925/4.7, sim/clock 0.21/0.7, traversal 0.171/1, audio 0.133/4.1, wiring.stations 0.059/1.4
- fly 시스템(프레임당 평균/최대 ms): render 20.022/427.9, renderPrep 1.034/9.3, sim/clock 0.211/1.3, audio 0.12/6.4, traversal 0.072/0.4, wiring.stations 0.055/0.3
초과: 프레임 p50, 프레임 p95, 메인 스레드/프레임 p95, 물리 틱 최대, sim 틱 p95, 초기 다운로드
부팅 로그: 9.16 precompile atmosphere 8179 ms (compile 7707, first render 43, LUT 313), avatar 1 ms · 9.74 staged cells compiled (75 groups) 4320 ms · 9.85 staged cells compiled (75 groups) 116 ms
포토 DOF 전환 최장 프레임(ms): baseline 39 · enter 32 · firstOn 6683 · off 651 · againOn 643
- 기준 GPU는 이 PC 한 대(RTX 3050 4GB Laptop) — 14 §2의 "RTX 3060급 / M1 Pro급 2종" 판정은 ⚠️(다른 기기 미측정).
