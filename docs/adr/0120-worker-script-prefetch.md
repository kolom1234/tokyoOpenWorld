# ADR-0120: 워커 스크립트 선로딩 — 최저 우선순위 워커 요청이 월드 타일 뒤에서 굶지 않게
- Status: Accepted
- Date: 2026-12-10

## Context
production(earthaimap.com)에서 사람(근경 군중)과 차량이 한 명·한 대도 나오지 않았다. 원경 군중 스프라이트와 열차는 보였다.
- 조사 결과 sim 워커가 틱을 한 번도 보내지 않았다(`sim.workerStats().ticks` = 0). 군중·교통은 이 워커가 돌린다.
- staging도 같았다. 예전 PR 미리보기(#68 이후 확인한 것 전부)도 같아서, 최근 변경이 아닌 오래된 문제다.
- 로컬 dev(`?world=local`)와 staging `?world=mini`(작은 픽스처)에서는 정상이었다(군중 ≈ 950·차량 90).
- 빠른 망에서는 옛 코드도 정상이었다(2026-12-11 측정) — 스트리밍이 금방 끝나 워커 스크립트가 뒤늦게라도 온다. 느린 망(≈ 160 KB/s)이나 계속 이동해 스트리밍이 쉬지 않을 때 드러난다.
- headless Chrome에 CDP를 페이지에만 연결해도(Playwright 없이) 재현됐다 → 측정 도구 탓이 아니다.

원인(CDP Network 추적):
- Chrome은 `new Worker()`의 스크립트를 **최저 우선순위(VeryLow)**로 요청한다. 월드 셀·HLOD는 `fetch()` 기본값 **High**다.
- Cloudflare HTTP/3는 우선순위(urgency) 순으로 보낸다. 스트리밍이 High 요청을 계속 채우는 동안 VeryLow 요청은 거의 받지 못한다.
- 그래서 sim 워커 스크립트(792 KB — recast WASM 내장)는 걷기 모드 진입 뒤 수십 초~몇 분 동안 받아지지 않았다.
  - 같은 측정에서 physics 워커(3.6 MB, Jolt 내장)는 요청부터 완료까지 123 s 걸렸다.
  - KTX2 트랜스코더 부트스트랩 워커(`/basis/ktx2-worker.js`)도 VeryLow로 25 s 넘게 대기했다. 군중 텍스처(KTX2)가 이 워커를 거쳐서 `crowd.ready`가 false로 남았다.
- 대조 실험(멈춘 페이지 안에서 실행):
  - 단순 echo 워커(blob)는 30 ms 안에 응답했다. 800 KB 크기의 blob 워커도 마찬가지였다.
  - 같은 sim 워커를 URL로 새로 띄우면 12 s 동안 틱 0이었다.
  - 페이지에서 같은 URL을 `fetch()`(High)로 먼저 받은 뒤 띄우면 2 s에 틱 60이었다(HTTP 캐시 적중).
- 앞서 "워커 안에서 CDP evaluate를 하면 풀린다"고 본 것은 착시였다. 워커 대상은 스크립트를 다 받은 뒤에야 붙는다 → evaluate가 가능해진 순간이 곧 스크립트가 도착한 순간이었다.

## Decision
워커 스크립트를 **같은 URL로 미리 `fetch()`(High)** 해서 HTTP 캐시를 데운다. `new Worker`는 캐시에서 바로 뜬다.
1. 워커 URL을 Vite `?worker&url`로 얻는다.
   - sim `internal/worker/url.ts` → `SIM_WORKER_URL`
   - physics `internal/worker/url.ts` → `PHYSICS_WORKER_URL`
   - streaming `internal/decode-worker-url.ts` → `DECODE_WORKER_URL`
   - 워커 생성도 이 URL로 한다(`new Worker(URL, { type: 'module' })`). 빌드 결과 파일 이름·해시는 이전과 같다.
   - 타입 선언은 `packages/core/src/vite-worker-url.d.ts` 하나다(tsconfig `types: []`라 vite/client를 넣지 않는다).
2. apps/game `worker-prefetch.ts`: `main.ts`가 `boot()` 직전에 `prefetchScripts(workerScriptUrls(...))`를 부른다(월드 조회보다 먼저).
   - 대상: physics·decode는 늘, sim은 군중이 켜졌을 때만(`?crowd=0`이면 뺀다 — 교통도 같은 워커).
   - 본문을 끝까지 읽어 캐시에 다 남긴다. 실패는 무시한다(워커가 직접 받는다).
   - `/assets/*`는 `immutable` 1년 캐시라 재검증 없이 적중한다.
3. KTX2 부트스트랩: render `ktx2-csp.ts`가 트랜스코더 JS·WASM과 함께 부트스트랩 파일도 받는다. 워커는 그 뒤에 만든다.
   - `_headers`의 `/basis/ktx2-worker.js` 캐시를 `no-cache` → `public, max-age=3600`으로 바꿨다.
     no-cache면 `new Worker`가 재검증 요청(VeryLow)을 다시 보내 같은 문제가 난다.
   - 해시 없는 이름이라 1시간만 둔다. 이 파일을 바꾸는 배포 뒤 1시간 동안은 예전 사본이 쓰일 수 있다(메시지 규약 `sanpo-boot`를 바꿀 때 주의).

검토한 다른 방법:
- 워커를 더 일찍 만들기 — 요청 우선순위는 여전히 VeryLow다. 스크립트가 월드 요청 시작 전에 다 오지 못하면 같은 문제가 난다.
- 월드 요청 우선순위 낮추기(`priority: 'low'`) — Low도 VeryLow보다 높다. 워커는 여전히 뒤로 밀린다.
- blob URL 워커 — 문서 CSP(`worker-src 'self' blob:`)는 허용하지만, KTX2 워커는 자체 CSP('unsafe-eval')가 필요해 쓸 수 없다. 캐시 방식 하나로 통일했다.

## Consequences
- 부팅 첫머리에 physics(3.6 MB)·sim(0.8 MB)·decode(46 KB)를 High로 받는다. 원래 받아야 할 바이트라 총량은 같다.
  sim은 군중 시작보다 일찍 받으므로 첫 셀 도착이 그만큼 늦어질 수 있다.
- dev에서는 `?worker&url`이 변환 모듈 URL이라 선로딩이 캐시에 남지 않지만, 로컬은 이 문제가 없다.
- 확인(2026-12-11, docs/13 §8): 느린 망 PR 프리뷰에서 워커가 캐시에서 뜨고(physics 123 → 7 s) 차량 90·군중 950. 부팅 A/B(#97 ↔ #98)는 잡음 안, 걷기 전 받은 양 +1.2 MB.
- 근경 군중은 여전히 군중 팩(3.9 MB, High)이 월드 타일과 함께 오느라 느린 망에서 걷기 진입 뒤 1분가량 늦게 나온다.
