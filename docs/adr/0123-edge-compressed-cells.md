# ADR-0123: 셀·이진 에셋을 엣지가 압축하게 — Content-Type을 Cloudflare 압축 목록의 타입으로
- Status: Accepted
- Date: 2026-12-23

## Context
- 사용자 요청: 초기 다운로드 줄이기. `perf-latest.md`(12-19)는 132.2 MB로 예산(60 MB, 14 §2) 초과라고 적었다.
- **132.2 MB는 측정 착시였다.** 로컬 dev 서버 값이고 두 가지가 섞였다.
  - 번들·압축 전 코드 ≈ 35.6 MB(jolt 14.9 · three 10.6 · 소스 644개 5.1 …). ADR-0100이 "예산 판정은 staging으로"라고 적어 둔 항목이다.
  - 첫 표시를 Playwright 단언(최대 1 s 간격)으로 알아채서, 그 사이 localhost 속도로 끝난 배경 HLOD까지 셌다.
- production 실측(2026-12-23, 콜드 캐시, 기본 스폰, 1회): 첫 표시까지 **30.1 MB**(월드 28.2 + 코드 1.9), 첫 표시 18 s 뒤 누적 **133.2 MB**. 예산은 안이지만 방문자가 첫 30 s에 받는 양은 크다.

| 부팅 때 받는 셀 | 파일 | 원본 MB | gzip 9 | zstd 3 | zstd 19 | brotli 11 |
|---|---|---|---|---|---|---|
| L0(첫 표시 전) | 15 | 28.17 | 20.33 | 20.92 | 19.61 | 19.31 |
| L1 | 16 | 23.85 | 16.71 | 17.25 | 15.83 | 15.53 |
| L2 | 36 | 37.51 | 14.98 | 16.15 | 12.89 | 12.68 |
| L3 | 9 | 5.18 | 1.86 | 1.94 | 1.57 | 1.56 |
| 합 | 76 | 94.71 | 53.88 | 56.26 | 49.90 | 49.08 |

- 원인: `glb` 섹션은 `EXT_meshopt_compression`만 한다. meshopt 출력은 범용 압축을 한 번 더 거치는 것을 전제로 한 형식인데 그 단계가 없었다(bin·json 섹션은 이미 gzip).
- Cloudflare 엣지는 방문자에게 보낼 때 정해진 Content-Type만 압축한다(문서 Speed → Content compression, 47종). `application/octet-stream`은 없다. 200 응답만 압축하고 크기 상한은 적혀 있지 않다.
  같은 Worker·R2를 거치는 `manifest.json`은 이미 zstd로 나간다 → 셀도 타입만 맞으면 된다. Free 존 기본 = zstd(실측: 번들 크기가 zstd 레벨 3과 0.3 % 차이).
- KTX2(UASTC + zstd, ETC1S)·PNG·pmtiles·rail.bin은 이미 압축돼 줄지 않는다(< 1 %).

## Decision
1. **Worker가 `.tkc` 응답의 Content-Type을 `application/x-protobuf`로 보낸다**(`routes/world.ts` `CELL_CONTENT_TYPE`). 압축 목록에 있는 이진 직렬화 타입이다. 클라이언트는 타입을 읽지 않고 `arrayBuffer()`만 쓴다.
   - R2 메타데이터(octet-stream)와 엣지에 이미 저장된 응답(1년)은 그대로 두고 **나갈 때** 고친다 → 월드 재게시·캐시 비우기 없음, 롤백 = 코드만.
   - 404 등 오류 JSON과 다른 파일은 그대로.
2. **게임 해시 에셋 `/assets/*.bin`(군중 팩)·`*.glb`(나무·아바타)도 같은 타입**(`public/_headers`). 군중 팩 2.22 → ≈ 1.34 MB, glb 1.16 → ≈ 0.63 MB.
3. **브라우저 캐시 크기**: 압축된 응답에는 Content-Length가 없다. Cache Storage 상한(1.5 GB)이 다음 세션에 이 헤더로 크기를 읽으므로, 저장할 때 푼 크기를 적는다(`cell-cache.ts` `sizedCopy`).
   네트워크 바이트 검사(`byteLength === cells.idx`)와 워커 hash32는 푼 바이트 기준이라 그대로다.
4. **측정 고침**: `tests/golden/boot-transfer.ts`(perf·`GOLDEN_BOOT` 공용)가 첫 표시 시각을 페이지 안 MutationObserver로 잡고 그때까지 **끝난** 요청만 종류별로 더한다.
   `pnpm perf`는 dev 서버면 코드를 빼고 판정한다(값은 함께 적는다). `GOLDEN_BOOT_TAIL_MS`로 첫 표시 뒤 누적(`total`)도 잰다.

## Alternatives
- **R2에 brotli 11로 미리 압축해 올리기**(`Content-Encoding: br` + `encodeBody: 'manual'`): 셀 −48 %로 7 MB 더 작다. 월드 재게시(production은 사용자 승인), Cache API의 인코딩 처리·br 미지원 클라이언트 분기가 필요하다.
  → 다음 월드 게시 때 다시 본다.
- 대시보드 Compression Rules: 확장자로 고를 수 있지만 설정이 코드 리뷰·CI 밖이다(ADR-0105와 같은 이유로 피함).
- Worker 안에서 `CompressionStream`: 요청당 CPU(상한 50 ms, ADR-0104)를 넘긴다.
- TKC 섹션 코덱 추가(glb+zstd): 포맷·클라이언트·월드를 모두 바꿔야 하는데 전송 압축과 결과가 같다.

## Consequences (2026-12-23, PR #111 프리뷰 = staging Worker 버전 ↔ production 옛 코드, 같은 월드, 콜드 캐시, 전원 연결)
| | 전 | 후 |
|---|---|---|
| 첫 표시까지 전송 | 30.12 MB(월드 28.20) | **22.75–22.90 MB**(월드 20.82, 4회) |
| 첫 표시 18 s 뒤 누적(1회씩) | 133.24 MB(월드 98.39) | **93.22 MB**(월드 59.80 · 머티리얼 25.87 · 에셋 5.37 · 코드 2.18) |
| 첫 표시, 제한 없음(번갈아 3쌍) | 10.07 · 10.35 · 10.03 s | 10.44 · 10.38 · 10.34 s |
| 첫 표시, 20 Mbps·40 ms로 제한(2쌍) | 16.60 · 16.38 s | 15.01 · 15.79 s |

- 빠른 회선에서는 첫 표시가 빨라지지 않는다(셰이더 선컴파일이 정한다). 후 쪽 +0.04–0.37 s는 호스트가 다르기도 해서(workers.dev ↔ 존 도메인) 코드 탓인지 가르지 못했다. 짝 전에 따로 잰 1쌍은 후 12.65 / 전 9.45 s(후를 먼저 돌림)로 재현되지 않았다.
- 무결성: L0·L1·L2 셀 하나씩 zstd·br·gzip·identity로 받아 푼 바이트 = 원본(sha256). identity HEAD·GET은 Content-Length를 유지한다(`publish --verify-url` 그대로). ETag는 압축 때 약한 값(`W/`)이 된다.
- 재방문(같은 컨텍스트 2회): 셀 네트워크 요청 0, Cache Storage 76셀 모두 Content-Length = 푼 크기, 콘솔 오류 0.
- 엣지 버전·플랜이 압축 규칙을 바꾸면 조용히 압축 없는 전송으로 돌아간다(기능은 그대로). `GOLDEN_BOOT=1`의 world MB가 28 근처면 그 신호다.
- 남은 큰 항목: 배경 HLOD L1·L2 ≈ 33 MB, 머티리얼 KTX2 25.9 MB(이미 zstd — 줄이려면 다시 인코딩 = 화질 판단 + 월드 게시).
