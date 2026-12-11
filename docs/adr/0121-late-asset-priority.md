# ADR-0121: 첫 표시 뒤 적재 우선순위 — 배경 셀은 'low', 머티리얼은 군중 팩 뒤
- Status: Accepted
- Date: 2026-12-12

## Context
ADR-0120으로 사람·차량이 다시 나왔다. 그래도 느린 망(≈ 160 KB/s)에서는 근경 군중이 걷기 진입 뒤 약 70 s 늦게 나왔다.
차량은 바로 나온다. 군중은 군중 팩(`crowd.bin` 2.1 MB + `crowd.ktx2` 1.6 MB)이 와야 그린다.

첫 표시 직후 내려받는 것(production, 2026-12-11 측정)은 모두 `fetch` 기본 우선순위 **High**였다.

| 항목 | 크기 |
|---|---|
| 배경 셀 | 61개 · 63.5 MB |
| 머티리얼 KTX2 배열 | 24.5 MB(albedo 9.2 · normal 9.0 · orm 6.4) |
| 지면 분류 | 2.5 MB |
| 미니맵 pmtiles | 1.4 MB |
| 레일 | 0.9 MB |

- 군중 팩은 이 ≈ 90 MB와 대역폭을 나눠 썼다.
- `fetch`의 `priority: 'high'`는 기본값과 같은 High라(CDP 확인) 군중 팩을 더 올릴 수는 없다. 다른 것을 내려야 한다.
- `crowd.bin` 압축도 봤다. 이미 meshopt라 gzip −10 %, brotli −44 %다.
  - Cloudflare는 `application/octet-stream`을 압축하지 않는다.
  - 브라우저 gzip 해제로는 이득이 작다. 팩 전체로는 KTX2(이미 압축)가 절반이다. 그래서 하지 않았다.

## Decision
1. **배경 셀 fetch = `priority: 'low'`**(streaming):
   - 점수(06 §4)가 `priority.urgentScore` = 1.5 이하인 셀(발밑 포함)만 브라우저 기본(High)이다.
   - 1.5는 첫 표시 반경 L0 384 m ÷ 256 m다. 뷰 쐐기 안 L0는 768 m, L1은 1.5 km까지가 기본이다.
   - 그 밖의 셀은 Low다. `scheduler` → `fetcher.fetchCell(…, priority)` → `fetch(url, { signal, priority })` 순으로 넘긴다.
   - 우선순위는 fetch를 시작할 때의 점수로 정한다. 시작한 요청은 바꾸지 않는다.
   - 효과:
     - HTTP/3(Cloudflare)는 우선순위 순으로 보낸다. 그래서 일회성 에셋(군중·아바타·나무·트랜스코더)과 가까운 셀이 먼 셀보다 먼저 온다.
     - Chrome은 느린 망에서 High 요청이 진행 중이면 Low 요청 시작을 미룬다.
2. **군중 팩을 받는 동안 배경 셀은 시작하지 않는다**(streaming `holdBackground(until)` → scheduler `hold`):
   - 1만으로는 부족했다. Chrome DevTools 스로틀(300 KB/s)은 진행 중 요청에 대역폭을 똑같이 나눈다(우선순위 무시).
     그래서 걷기 진입 → 군중 등장이 98 → 91 s로 7 s(머티리얼 순서 몫)만 줄었다.
   - 서버 쪽 우선순위에만 기대지 않도록, 클라이언트가 직접 배경 셀(점수 > `urgentScore`)을 대기열에 남긴다.
   - 가까운 셀은 그대로 시작한다. 이미 시작한 요청도 그대로 둔다. 기한은 머티리얼과 같은 `afterCrowdPack` 약속(최대 45 s)이다.
3. **머티리얼·지면 분류는 군중 팩 뒤**(game `afterCrowdPack`):
   - `startCrowdLater`가 군중 팩 적재 약속을 돌려준다.
   - `loadMaterialsLater`는 그 약속이 끝나거나 45 s(`CROWD_FIRST_MAX_MS`)가 지나면 시작한다.
   - 군중이 꺼져 있거나(`?crowd=0`) 워커가 없으면 바로 시작한다.

## Consequences
- 느린 망에서 군중 팩은 배경 셀·머티리얼과 나누지 않고 아바타·나무 등 작은 일회성 에셋(≈ 2 MB)과만 나눈다.
  → 걷기 진입 뒤 등장 시간이 줄어든다(측정 = docs/13 §8).
- 머티리얼(파사드 질감)은 느린 망에서 군중 팩 시간만큼 늦게 시작한다. 빠른 망에서는 1 s 안쪽이다.
  그동안 건물은 머티리얼 전 단색이다(원래 첫 표시 뒤 수십 초 그렇다).
- 먼 셀(원경 L0·HLOD)은 일회성 에셋·가까운 셀 뒤로 밀린다. 군중 팩을 받는 동안(최대 45 s)은 새로 시작하지도 않는다.
  이동 중 새로 가까워진 셀은 점수가 내려가 High로, hold 중에도 바로 요청된다.
- `priority` 힌트를 모르는 브라우저는 무시한다(동작 그대로).
