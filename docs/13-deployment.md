# 13 — Deployment (Cloudflare)

## 1. 구성
| 리소스 | 이름(예) | 용도 |
|---|---|---|
| Worker | `tokyo-sanpo` (+ `tokyo-sanpo-staging`) | 게임 번들(Static Assets) + `/world/*` R2 프록시 + `/api/*` |
| R2 버킷 | `sanpo-world-prod`, `sanpo-world-dev`(staging) — 위치 힌트 apac, 2026-09-29 생성 | 월드 데이터 `world/<buildId>/**` |
| KV | `SANPO_CONFIG`(prod), `SANPO_CONFIG_STAGING` | `CURRENT_BUILD:v<formatVersion>` = 활성 buildId, `BUILDS:v<fv>`·`BUILD_FILES:<id>`(퍼블리시·gc, ADR-0026) |
| (확장) R2 커스텀 도메인 | `world.<domain>` | 트래픽 증가 시 Worker 우회 CDN 캐시 (§5) |

## 2. `apps/worker/wrangler.jsonc`
아래는 구성 요약. **M02-T06에서 리소스를 만들고 바인딩을 추가했다**: top-level = `sanpo-world-prod` + `SANPO_CONFIG`, `env.staging` = `sanpo-world-dev` + `SANPO_CONFIG_STAGING`(env 간 상속 안 됨 → 양쪽에). 바인딩이 없는 환경에서는 여전히 `/world/*`, `/api/world/current` → `503 {error:"world_storage_unconfigured"}`(ADR-0015). 퍼블리시 CLI는 이 파일에서 버킷·KV id를 읽는다.
```jsonc
{
  "name": "tokyo-sanpo",
  "main": "src/index.ts",
  "compatibility_date": "2026-09-01",
  "assets": {
    "directory": "../game/dist",
    "binding": "ASSETS",
    "not_found_handling": "single-page-application",
    "run_worker_first": ["/world/*", "/api/*"]
  },
  "r2_buckets": [{ "binding": "WORLD", "bucket_name": "sanpo-world-prod", "preview_bucket_name": "sanpo-world-dev" }],
  "kv_namespaces": [{ "binding": "CONFIG", "id": "<kv-id>" }],
  "vars": { "LIVE_WEATHER": "false", "WORLD_BASE_URL": "/world" },
  "env": { "staging": { "name": "tokyo-sanpo-staging", "r2_buckets": [{ "binding": "WORLD", "bucket_name": "sanpo-world-dev" }] } }
}
```
- **접근 경로(ADR-0103)**: production = 커스텀 도메인 `earthaimap.com`만 — top-level `workers_dev: false`·`preview_urls: false`(workers.dev·버전 프리뷰 주소는 존 WAF·킬 스위치를 우회). `env.staging`은 PR 프리뷰(`pr-<N>` 별칭) 때문에 둘 다 `true`(staging 데이터만 — dev 버킷·staging KV·`sanpo_errors_staging`). production 스모크는 `https://earthaimap.com`.
- **관측 로그(ADR-0103)**: `observability.redact_query_string: true`(env로 상속 — 2026-10-31 staging 확인: 배포 뒤 요청 URL은 쿼리 없이 기록, 표식 쿼리 0건). 보존 = Workers Paid 7일(설정 없음), 접근 = 계정 멤버(대시보드·Observability API 권한). Worker는 IP·UA·본문을 로그에 쓰지 않는다(`console.error`는 처리 안 된 예외 종류만). 이벤트 샘플링 = production 0.1·staging 1(ADR-0104 — 폭주 때 로그 과금 억제, 오류 집계는 AE·호출 지표), 요청당 CPU 상한 `limits.cpu_ms = 50`(7일 p99.9 4.5–5.3 ms).
- 로컬 개발: `env.local`(배포 금지)에만 R2/KV 바인딩 → `wrangler dev --env local`이 miniflare로 시뮬레이션. `pnpm dev` = Vite(5173, `/api`·`/world` → 8787 프록시) + wrangler dev(8787). 시드: `pnpm --filter @sanpo/worker seed:local` (ADR-0016).
- 게임 빌드: `apps/game` Vite → `apps/game/dist`. 배포: `apps/worker`에서 `wrangler deploy`.
- 정적 에셋 한도: 파일당 25 MiB, 버전당 파일 20,000(Free)/100,000(Paid). → **월드 데이터는 절대 정적 에셋에 넣지 않는다**(R2 전용). CI가 dist 내 25 MiB 초과 파일을 차단.
- `@cloudflare/vite-plugin`은 선택 사항(로컬 dev 통합 필요 시 ADR로 도입).

## 3. 응답 헤더
`apps/game/public/_headers` (정적 에셋) + Worker 응답 공통(`src/headers.ts`):
```
/*
  Cross-Origin-Opener-Policy: same-origin
  Cross-Origin-Embedder-Policy: require-corp
  Cross-Origin-Resource-Policy: same-origin
  Content-Security-Policy: default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; img-src 'self' data: blob:; connect-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'
  X-Frame-Options: DENY
  X-Content-Type-Options: nosniff
  Referrer-Policy: strict-origin-when-cross-origin
  Permissions-Policy: accelerometer=(), camera=(), display-capture=(), geolocation=(), gyroscope=(), magnetometer=(), microphone=(), midi=(), payment=(), usb=()
/basis/ktx2-worker.js
  ! Content-Security-Policy
  Content-Security-Policy: default-src 'none'; script-src 'self' 'unsafe-eval' 'wasm-unsafe-eval'; connect-src 'self'
  Cache-Control: public, max-age=3600
/assets/*
  Cache-Control: public, max-age=31536000, immutable
/index.html
  Cache-Control: no-cache
```
- COOP/COEP → `crossOriginIsolated` → SharedArrayBuffer, Jolt 멀티스레드 사용 가능.
- **KTX2 트랜스코더 워커만 `'unsafe-eval'`(ADR-0032)**: basis_transcoder(embind)가 `new Function`을 쓴다. blob 워커는 페이지 CSP를 물려받으므로
  같은 출처 정적 부트스트랩 `/basis/ktx2-worker.js`에만 별도 CSP(`!`로 전역 CSP 분리 — 두 정책이 겹치면 교집합이 된다). 페이지 CSP는 그대로.
- **워커 스크립트 선로딩(ADR-0120)**: Chrome은 `new Worker` 스크립트를 최저 우선순위로 요청하고 HTTP/3는 우선순위 순으로 보낸다 → 월드 타일이 이어지는 동안 워커가 굶었다(사람·차량 없음).
  게임이 같은 URL을 부팅 첫머리에 fetch(High)로 받아 캐시를 데운다. `/assets/*`는 immutable이라 그대로 적중하고, 해시 없는 `/basis/ktx2-worker.js`는 그래서 `max-age=3600`(no-cache면 재검증 요청이 다시 굶는다).
- 외부 도메인 리소스 금지(폰트 포함 자체 호스팅). §5 확장 시 `connect-src`에 world 도메인 추가 + R2 CORS 설정.
- **문서 정책 헤더(ADR-0102)**: Referrer-Policy·Permissions-Policy는 `_headers`에만 — HTML은 Worker를 거치지 않는다. Permissions-Policy는 쓰지 않는 기능만 끈다(gamepad·fullscreen·autoplay 유지, Chromium이 모르는 이름은 콘솔 오류라 금지).
- **프레이밍 금지(F06, ADR-0103)**: 문서 CSP `frame-ancestors 'none'` + `X-Frame-Options: DENY`(옛 브라우저), `base-uri 'none'`·`form-action 'self'`. Worker가 만든 응답(`/api/*`·`/world/*`·오류 응답 포함)에는 `headers.ts WORKER_RESPONSE_HEADERS` — CSP `default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'` + XFO DENY + `_headers`와 같은 Referrer·Permissions-Policy(테스트가 값 대조). 정적 에셋 위임 응답에는 격리 헤더만(문서 CSP를 덮어쓰지 않음). `'unsafe-eval'` 범위 = `/basis/ktx2-worker.js` 한 파일(테스트가 다른 경로를 막음).
- **HSTS = Cloudflare 존 설정**(SSL/TLS → Edge Certificates, 2026-10-31 실측 `max-age=2592000`). `_headers`·Worker에 넣지 않는다(중복 — `apps/game/test/headers.test.ts`).

## 4. Worker 라우트 (`apps/worker/src/routes/`)
| 경로 | 동작 |
|---|---|
| `GET /api/health` | `{"ok":true}`만(no-store) — 배포 스모크 테스트용. 바인딩 등 내부 구성은 노출하지 않는다(ADR-0102 — 저장소 미구성은 `/api/world/current` 503) |
| `GET /api/world/current?fv=1` | KV `CURRENT_BUILD:v1` → `{ buildId, formatVersion, baseUrl }` (Cache-Control max-age=30). 200·404는 엣지 캐시(Cache API, 키 = `fv`만 — 다른 쿼리 무시) 30 s → KV 읽기는 PoP당 30 s에 1번(F05, ADR-0103) |
| `GET /world/<buildId>/<path>` | 평범한 GET: ① `caches.default` 조회 → ② 미스 시 R2 → Content-Type(셀 `.tkc`는 `application/x-protobuf` — 엣지가 zstd·br로 압축하는 타입, ADR-0123)/ETag/`Cache-Control: public, max-age=31536000, immutable`/CORP → ③ 200 전체 응답과 **검증된 경로의 404(`max-age=300`, 네거티브 캐시)**를 `ctx.waitUntil(cache.put)` — 캐시 키 = 출처 + 경로. **쿼리 문자열이 있으면 400 `unexpected_query`**(게임은 쓰지 않음 — 캐시 우회 R2 읽기 차단, F05·ADR-0103). 유효한 Range·조건부 헤더가 있으면 캐시를 건너뛰고 `env.WORLD.get(key, { range, onlyIf })`가 206/304/412. **Range는 Worker가 직접 해석(F07)**: 단일 `bytes=a-b|a-|-n`만, 문법 오류(다중 범위·다른 단위·`a>b`)는 무시 → 200 전체(캐시 경로), 만족 불가(시작 ≥ 크기·`-0`)는 416 + `Content-Range: bytes */<size>`, 끝이 넘치면 잘라 206, 날짜가 틀린 If-(Un)Modified-Since는 무시. 처리 안 된 예외는 최상위에서 500 `{"error":"internal_error"}`(no-store, 보안 헤더 유지 — 1101 없음). 진단 `X-Sanpo-Cache: HIT/MISS/BYPASS`(ADR-0026) |
| `GET /api/weather` | `LIVE_WEATHER=true`일 때만(아니면 404). Open-Meteo 현재 날씨(도쿄역, m/s) → `{time, temperatureC, precipitationMm, weatherCode, cloudCover 0–1, windMs, windDirDeg, isDay}`, 10분 캐시, 상류 오류 502 |
| `POST /api/log` | 오류 보고(M11-T03, ADR-0098): 게임이 세션 1 % 샘플링 → 본문 ≤ 4,096 B(**실제 수신 바이트** 누적 — 넘는 순간 스트림 취소 413, Content-Length는 빠른 거절 보조, 손상 UTF-8 400 — F04) 허용 필드만·이메일/URL/긴 숫자 지움 → Workers Analytics Engine `LOGS`(prod `sanpo_errors`·staging `sanpo_errors_staging`) 한 점, 204. UA·위치 미사용. 조회 `pnpm errors`. **남용 방어(F03, ADR-0103)**: `Content-Type: application/json` 아니면 415, Origin이 있으면 허용 목록(earthaimap.com·staging·프리뷰·localhost)만(아니면 403 — 보조 수단), IP 해시 키 분당 10회 초과 429(`LOG_LIMITER`, IP 원문 미저장), 샘플률 {0.01, 1}만, production은 `kind:"test"` 400 |
- buildId 형식 검증 정규식 `^[0-9]{8}-[0-9a-f]{7}-[0-9a-f]{8}$`, 경로 `..` 차단.

## 5. 확장(트래픽 증가 시) — Worker 우회
- Worker 경유 요청은 요청 과금 대상이므로, 세션당 수백 셀 요청이 누적되면 `world.<domain>` R2 커스텀 도메인 + Cache Rules(Cache Everything, Edge TTL 1년) + R2 CORS(`GET`, origin = 게임 도메인)로 전환.
- 클라이언트는 `/api/world/current`의 `baseUrl`만 따르므로 코드 변경 없음. 전환 절차는 ADR로 기록.

## 6. 비용·요금제 점검 (요금 2026-10-31 확인)
- **현재 요금제(2026-10-31 사용자 확인)**: 이 Cloudflare 계정은 **Workers Paid**(월 최소 $5)와 **R2 Paid**를 구독(둘 다 계정 단위, 갱신 2026-11-25, 청구 주기 매월 25일 시작), 청구 예정액 $0. 포함량을 넘으면 차단되지 않고 **자동 과금**된다 — 비용 보호는 Worker 쪽 남용 차단(오류 API 남용·캐시 우회 R2 읽기)이 맡는다.
- 포함량(청구 주기당, 계정 단위 — 같은 계정 다른 프로젝트와 공유)·초과 단가. 출처 developers.cloudflare.com `workers/platform/pricing`·`durable-objects/platform/pricing`·`queues/platform/pricing`·`r2/pricing`·`analytics/analytics-engine/pricing`·`workers/observability/logs/workers-logs`·`observability/pricing`:

| 항목 | 포함량/주기 | 초과 |
|---|---|---|
| Workers 요청 · CPU | 1,000만 · 3,000만 ms | $0.30/백만 · $0.02/백만 ms |
| KV 읽기 · 쓰기 · 삭제 · 목록 | 1,000만 · 100만 · 100만 · 100만 | $0.50 · $5.00 · $5.00 · $5.00 /백만 |
| KV 저장 | 1 GB | $0.50/GB-월 |
| Durable Objects 요청 · Duration | 100만 · 40만 GB-s | $0.15/백만 · $12.50/백만 GB-s (요청 = HTTP·RPC·알람·수신 WebSocket 20:1, Duration = 128 MB 기준) |
| Queues 표준 작업 | 100만 | $0.40/백만 (64 KB마다 쓰기·읽기·삭제 1작업, 재시도 = 읽기 1작업) |
| Analytics Engine 쓰기 · 읽기 | 1,000만 점 · 100만 쿼리 | $0.25/백만 점 · $1.00/백만 쿼리 — **아직 과금 안 함**(문서) |
| Workers Logs | 2,000만 이벤트 | $0.60/백만. **2026-12-01부터 Observability 요금**: 수집 50 GB·저장 10 GB-월/주기, $0.25/GB·$0.10/GB-월 |
| R2 Standard 저장 | 10 GB-월(일별 최대 저장량의 평균) | $0.015/GB-월 (Infrequent Access는 무료분 없음) |
| R2 Class A · Class B · egress | 100만 · 1,000만 · — | $4.50 · $0.36 /백만 · egress 무료 |

- MVP 월드 ≈ 1.5 GB(L0 294셀 × 평균 3 MB + HLOD + shared) → 저장 무료 범위. 23구 전역 L0 ≈ 30–40 GB → 월 $0.5 내외.
- Workers: 세션당 ~400 요청이면 포함량 1,000만 = 주기당 약 2.5만 세션. 정적 에셋 요청(`run_worker_first` 밖)은 Workers 요청 수에 들어가지 않는다. `/world/*`·`/api/*`만 Worker 호출.
- **포함량 점검**(M11-T06, 2026-10-31 paid 기준으로 전환): `.github/workflows/usage.yml`(**30분마다**, 매시 13·43분 — 차단기 §6.1) → `node scripts/cf-usage.ts --github-issue --kill-switch`. 요금제 = **`CF_PLAN=paid`**(저장소 Actions 변수 `CF_PLAN`, 없으면 paid — `free`면 예전 무료 일일 한도로 판정), 청구 시작일 `CF_BILLING_DAY`(없으면 25).
  - 판정: 청구 주기(25일 00:00 UTC부터) 누적 ÷ 포함량이 **70 % 초과**일 때만 라벨 `cf-usage` 이슈(열린 것이 있으면 본문 갱신). 주기 말 예상(카운터 = 누적 ÷ 경과 비율, 저장량 = 지금까지 평균과 최근 값)과 account 행의 **예상 추가 요금**(주기 말 예상 − 포함량 × 단가)을 같이 표시. 일일(UTC 오늘) 값은 급증 참고표(⚡ = 주기 안 이전 날 평균의 3배 이상이고 포함량 1 % 이상)로만 — 이슈를 열지 않는다.
  - "ours"(tokyo-sanpo Worker·KV·`sanpo-world-*` 버킷·`sanpo_errors*` 데이터셋)와 "account"(같은 계정 다른 프로젝트 포함)를 나눠 표기. account 행에는 사용량 상위 3개 Worker·KV 네임스페이스(제목)·버킷·데이터셋 이름과 비중 — ID·비밀값은 출력하지 않는다.
  - 측정: GraphQL Analytics(Workers·KV·DO `durableObjectsInvocationsAdaptiveGroups`·`durableObjectsPeriodicGroups.duration`·Queues `queueMessageOperationsAdaptiveGroups.billableOperations`·AE·R2). 저장량 = **누적 GB-월**(일별 최대의 합 ÷ 30 — R2 문서; 대시보드 값과 일치, GB = 10^9 B), 주기 말 예상 = 누적 + 최근 값 × 남은 날 ÷ 30. Workers Logs = Workers Observability 텔레메트리 쿼리로 console 줄(`cf-worker`) + 호출 로그(`cf-worker-event`)를 Worker별로 센다(span = 트레이스는 2026-12-01 전 미과금이라 제외). Paid 보존 7일 — 주기 경과가 7일 이하면 정확, 넘으면 최근 7일의 Worker별 호출당 로그 수 × 주기 호출 수로 외삽. 2026-12-01 이후 GB 단위 수집량은 API로 못 재므로 대시보드 Billing → Billable usage. Analytics Engine 읽기 쿼리는 측정하지 않음(미과금).
  - 대조: `node scripts/cf-usage.ts --at 2026-10-31T00:00:00Z`처럼 그 시각까지로 계산(이슈 없음). 대시보드 Billable usage는 **전날(UTC) 끝까지** 반영되므로 오늘 0시(UTC)로 맞춘다.
  - 토큰 권한 **Account Analytics: Read**(필수) + 이름용 **Workers KV Storage: Read**·**Workers Scripts: Read**(DO 네임스페이스)·**Queues: Read**(없으면 번호로 표기) + 로그용 **Workers Observability**(텔레메트리 쿼리 API가 Write 권한 요구 — 없으면 호출 수로 추정). Billable Usage API(`/billable-usage`, Billing: Read)는 alpha·deprecated라 쓰지 않는다. 로컬 실행 `node scripts/cf-usage.ts`(env `CF_PLAN=free` 등으로 바꿔 볼 수 있음).
  - 이력: 2026-10-19 첫 측정(무료 기준) ours 최대 R2 저장 18.3 %. 2026-10-31 이슈 #27(account KV 쓰기 130 %/일)은 이미 Paid인데 무료 일일 한도로 계산한 오탐 — 원인 = 같은 계정 다른 프로젝트(koreaaimap.com Worker `orange-brook-ac24`의 KV `CITYDATA_KV` 쓰기). paid 기준 같은 날 KV 쓰기 주기 누적 7.6 %(주기 말 예상 35.8 %). 같은 날 DO·Queues·Observability 추가, 대시보드(10-25 ~ 10-30) 대조 — 전 항목 ±0.1 % 안(R2 저장 0.47 GB-월·DO Duration 14.55 GB-s·Queues 76,492 일치, 로그 95,128 ≈ 0.09M).

### 6.1 비용 회로 차단기(킬 스위치, ADR-0104)
- **감시**: `usage.yml` 30분마다 → `cf-usage.ts --github-issue --kill-switch`. **트리거 = Cloudflare Cron Worker `sanpo-usage-cron`**(`apps/usage-cron`, `*/30` → GitHub `workflow_dispatch`, ADR-0106) — GitHub 예약 실행(13·43분)은 백업(실측 하루 3–4회만 실행). 저장소 변수 `USAGE_CRON_ACTIVE=true`이면 직전 성공 실행과 2시간 넘게 벌어질 때 라벨 `cf-usage-watchdog` 이슈. 조건 = ours 지표 > 90 % **또는** account 주기 말 예상 추가 요금 > $1(카운터 외삽은 경과 3일 하한). 충족 → 라벨 `cf-kill-switch` 이슈(원인·수치·조치) + 시크릿 `CF_KILLSWITCH_TOKEN`이 있으면 존 WAF 규칙 `sanpo-kill-switch` 켬(없으면 차단 건너뜀 — 이슈에 표시).
- **트리거 설치(사람 1회 + 배포)**: ① GitHub → Settings(계정) → Developer settings → Fine-grained tokens → Generate: Repository access = Only `kolom1234/tokyoOpenWorld`, Permissions → Repository → **Actions: Read and write**(그 밖 없음), 만료 1년 권장 ② `pnpm --filter @sanpo/usage-cron deploy` ③ `pnpm --filter @sanpo/usage-cron exec wrangler secret put GITHUB_DISPATCH_TOKEN`(값 붙여 넣기 — 출력되지 않음) ④ 다음 :00/:30 뒤 Actions에 `workflow_dispatch` 실행 확인 → `gh variable set USAGE_CRON_ACTIVE --body true`. PAT를 바꿀 때는 ③만.
- **트리거 실행 완료(2026-11-27, 사용자)**: Worker는 11-14 배포돼 있었고 secret만 없었다 → PAT(fine-grained, `kolom1234/tokyoOpenWorld`만, Actions: Read and write + Metadata 자동, 만료 2027-11-27) `wrangler secret put` → 13:30:00 UTC Cron → [usage `workflow_dispatch`](https://github.com/kolom1234/tokyoOpenWorld/actions/runs/46007691893) 13:30:31 성공(breaker ok, 예상 추가 $0.00) → `USAGE_CRON_ACTIVE=true`. 직전 GitHub 예약 실행은 05:20 UTC(8시간 공백) — ADR-0106 근거 재확인.
- **차단 범위**: `earthaimap.com`의 `/world/*`·`/api/*`만, Worker·R2 앞 엣지에서 503 `{"error":"maintenance"}`(Free 플랜이 사용자 응답을 거부하면 기본 403 페이지). 정적 게임 파일은 계속 → 게임 부팅 화면 "점검 중이에요".
- **토큰(사람, 최소 권한)**: My Profile → API Tokens → Create Custom Token → Permissions `Zone · WAF · Edit` + `Zone · Zone · Read`, Zone Resources = Include · Specific zone · earthaimap.com, TTL 선택 → GitHub Secret `CF_KILLSWITCH_TOKEN`(+ 선택 Actions 변수 `CF_ZONE_ID` = 존 Overview의 Zone ID — 있으면 Zone Read 불필요). 로컬 조작은 같은 값을 환경 변수로 — 자동 감시에는 GitHub Secret만 필요하므로 PC에는 상시 저장하지 말고 조작할 때 그 셸에서만 넣는 것을 권장(사용자 환경 변수는 이 계정의 모든 프로세스가 읽는다; 유출 시 earthaimap.com WAF 규칙 변경·차단 가능, Workers·R2·결제 접근은 불가 — 2026-11-08 토큰 범위 점검).
- **명령**: `pnpm killswitch status`(두 규칙 상태), `ensure`(빠진 규칙을 비활성으로 생성 — 멱등, 기존 규칙 보존), `off`(해제), `on --confirm-production`(수동 차단), `--target staging-test`(staging 시험 규칙, host `staging.earthaimap.com`).
- **해제 절차(자동 재활성화 없음)**: ① 이슈의 원인 지표 확인(ours면 `pnpm errors`·Workers Logs·R2 지표로 남용 경로, account면 어느 프로젝트인지) ② 원인 차단(WAF 요청 제한·코드 수정·다른 프로젝트 조치) ③ 토큰 환경 변수가 있는 셸에서 `pnpm killswitch off` ④ `https://earthaimap.com` 부팅·`/api/world/current?fv=1` 200 확인 ⑤ 이슈 닫기. 같은 조건이 남아 있으면 다음 점검에서 다시 켜진다. Windows 기존 셸은 `$env:CF_KILLSWITCH_TOKEN = [Environment]::GetEnvironmentVariable('CF_KILLSWITCH_TOKEN', 'User')`로 값 출력 없이 불러온다.
- **staging 실검증 준비(사람, 1회)**: Workers & Pages → tokyo-sanpo-staging → Settings → Domains & Routes → Add → Custom domain `staging.earthaimap.com`(workers.dev는 존 WAF 밖). `/api/log` Origin 허용 목록에 포함됨.
- **실행 완료(2026-11-08, 사용자 승인)**: `TOKYO SANPO cost kill switch`(earthaimap.com 한정 WAF Edit·Zone Read, 만료 없음) → GitHub 저장소 Secret·Windows 사용자 환경 변수 등록, API active 확인. `ensure`로 두 규칙 생성(Free 존에서 사용자 응답 거부 → 기본 403), staging 도메인 연결. staging `/api/world/current?fv=1`·활성 빌드 `world.json` 200→403→200, `/`와 production current 200 유지. 최종 두 규칙 비활성(자동 감시는 활성). [usage 수동 실행](https://github.com/kolom1234/tokyoOpenWorld/actions/runs/42456075881) 성공·Secret 주입 확인·breaker ok(예상 추가 $0.00). production 강제 차단·자연 임계 초과는 시험하지 않음.
  **게임 화면(Claude 재검증, 같은 날)**: 첫 시도에서 점검 화면이 곧바로 "셰이더 준비 중"으로 덮였다(HUD 시스템이 `ready`·`error`만 끝 상태로 봄 — 월드 없이 선컴파일 진행 보고가 계속 덮어씀). `isEndStage`(점검 포함)로 고쳐 staging 재배포 → 켬: `/`·production 200 유지, 20 s 뒤에도 "점검 중이에요" + 안내만(진행 막대·세부 문구 없음) → 끔: 타이틀 정상(`docs/screenshots/followups/killswitch-staging-{blocked,restored}.jpg`). **production은 이 수정이 배포돼야 점검 화면이 유지된다**(그 전에 차단되면 API는 막히지만 화면은 "셰이더 준비 중"에서 멈춘 것처럼 보임).
- **보장 범위**: 실시간 과금 상한이 아니다. GitHub 예약·사용량 집계 지연 중 추가 사용이 가능하며, WAF가 막는 것은 위 production 호스트의 API·월드 요청뿐이다. 같은 계정 다른 프로젝트, 저장 비용, staging workers.dev 요청은 이 규칙으로 멈추지 않는다. 계정 예상 초과가 다른 프로젝트 때문이면 그 원인도 별도 조치한다.
- 추가 절감: `limits.cpu_ms = 50`, production 관측 샘플링 0.1(§2). Worker를 거치지 않는 월드 제공안 = ADR-0105(제안).

## 7. CI/CD (GitHub Actions)
| 워크플로 | 트리거 | 단계 |
|---|---|---|
| `ci.yml` | PR, main push | **check**(Node 24·22 매트릭스): `pnpm install --frozen-lockfile` → `pnpm check`(biome·tsc·depcruise·check-size) → `pnpm test` → `pnpm build`(게임 + worker dry-run) → `pnpm check:assets`(25 MiB/파일, 2만 파일). **e2e**: Playwright Chromium(headless shell) → `pnpm test:e2e`(게임 빌드 + `vite preview` → `?world=mini` 부트 스모크, 실패 시 trace 업로드). **records**: `pnpm codemap` 결과 ≠ 커밋본이면 실패, PR이면 `check:records`(api.ts↔모듈 카드 실패, 코드↔PROGRESS 경고). |
| `preview.yml` | PR | staging Worker에 `wrangler versions upload --preview-alias pr-<N>`(배포 아님) → 프리뷰 URL을 PR 코멘트 1개로 갱신. staging이 한 번도 배포되지 않았으면 안내 코멘트 후 성공 |
| `deploy.yml` | main push, 수동 | staging 빌드 → `wrangler deploy --env staging` → `/api/health` 스모크 → Environment `production` 수동 승인 → 재빌드 → `wrangler deploy` → `https://earthaimap.com` 스모크. production 잡은 환경에 Required reviewers가 없으면 배포 전 실패(자동 생성된 무보호 환경 방지). **최신 main만 승인 대상(ADR-0103 Amendment 1)**: 새 실행의 `supersede` 잡이 먼저 시작된 main 실행 중 끝나지 않은 것(승인 대기·staging 중·줄 서 있음)을 모두 취소하고(production이 배포 중인 실행만 둔다, `actions: write`, 요약에 취소·유지한 run id), staging 잡 끝에서 main이 앞서 나갔으면 production 잡을 건너뛰고(`latest` 출력 — 옛 실행 재실행·supersede API 실패 대비), production 잡 첫 단계가 `GITHUB_SHA ≠ main 머리`면 실패(마지막 방어), `refs/heads/main`이 아닌 수동 실행은 supersede·production 잡을 건너뛴다 |
- **보안 게이트·공급망(ADR-0103)**: `ci.yml`의 `security (gitleaks · dependency audit)` 잡 = gitleaks 8.30.1(공식 릴리스 tar.gz, SHA-256 고정 검증) 전체 이력 `--redact` + `pnpm audit --audit-level low`(lockfile만, 예외는 `pnpm.auditConfig.ignoreGhsas` + ADR 사유·만료). 외부 Actions는 전부 커밋 SHA 고정(주석 = 원래 태그), `.github/dependabot.yml`(github-actions·npm 주간, 7일 cooldown).
  기존 필수 체크 4개(`check (node 24)`·`check (node 22)`·`e2e (playwright chromium · world-mini)`·`records (codemap · module cards · PROGRESS)`)는 그대로. **새 잡을 필수로 만들려면(사람)**: GitHub → Settings → Rules → Rulesets → main 규칙 → Require status checks to pass → Add checks → `security (gitleaks · dependency audit)` → Save(한 번 이상 실행된 뒤 목록에 나온다). 주의: 필수로 만들면 새 권고가 공개된 날 모든 PR이 막힌다 — 그날 업그레이드하거나 예외(ADR)로 푼다.
- 시크릿이 없으면(포크 PR·Dependabot) preview/deploy는 존재 여부만 `secrets.X != ''`로 판정해 건너뛰고 성공. 시크릿은 wrangler 프로세스 env로만 전달(echo·인자 금지).
- 공용 셋업: `.github/actions/setup`(pnpm → Node → install), 스모크: `.github/scripts/smoke.sh`.
- **world-mini 픽스처(M01-T07, ADR-0019)**: `vite build`가 `tests/fixtures/world-mini`를 `dist/fixtures/world-mini/`로 복사 → PR preview·staging 정적 에셋(`/fixtures/*` = `Cache-Control: no-cache`). 게임은 `?world=mini`일 때만 이 경로를 쓴다. production 빌드는 `SANPO_WORLD_MINI=0`으로 복사 생략. **진단 도구 제외(ADR-0103)**: production 빌드는 `SANPO_DEBUG_TOOLS=0` → vite define `__SANPO_DEBUG_TOOLS__ = false` → `?ui-sandbox=1`·`?probe=decode|physics`·`?report=force` 분기와 그 동적 import 청크(ui-sandbox·decode-probe·physics-probe)가 번들에서 빠진다(`apps/game/test/debug-tools.test.ts`). `?spawn=`·`?debug=1`은 탐방·지원용으로 유지, staging·PR 프리뷰·e2e 빌드는 전부 포함.
- 시크릿: `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`. 월드 퍼블리시용 `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`는 **빌드 머신 로컬에만**(CI에 두지 않음).
  키가 없으면 퍼블리시는 같은 API 토큰으로 R2 REST 업로드 + 배포된 Worker HEAD 검증(ADR-0026).
- 월드 퍼블리시(빌드 머신, 호스트에서): `pnpm pipeline publish --build-id <id> --env dev|prod [--set-current] [--verify-url https://<worker>/world]` — 대상 = world.json·cells.idx·`L<n>/**.tkc`·`shared/materials/*`(manifest·KTX2, `image/ktx2`, M03-T06)·`shared/audio/*`·`shared/landcover/landcover.{json,png}`(`image/png`, M12-T04)·`global/*`(rail·시간표·지도·ODbL),
  검증만 `--verify-only --verify-url …`, 정리 `pnpm pipeline gc --env dev [--apply]`. 데이터 롤백 = `CURRENT_BUILD:v1`을 직전 buildId로(§8).
  게시 전 공유 에셋 3종 설치 확인 = `materials --build-id`·`audio --build-id`·`landcover --build-id`(컨테이너) — MVP 빌드 511파일. T11 staging 첫 게시는 audio를 빠뜨려 488파일이었다(설치 뒤 같은 id 재게시 — world.json 불변이라 캐시 문제 없음).
- ODPT 키는 파이프라인(오프라인 시간표 컴파일)에서만 사용. 런타임·클라이언트에 비밀값 없음.

## 8. 릴리스 호환성
- 클라이언트 번들은 지원 `formatVersion`을 상수로 가진다. `/api/world/current?fv=<n>`로 해당 포맷의 buildId를 받는다 → 코드와 데이터를 독립 배포 가능.
- 데이터 롤백 = KV 값을 직전 buildId로 되돌림(즉시).
- **production 테스트 가짜 Pointer Lock(2026-12-07, 사용자 위임 — Claude가 staging 확인 뒤 승인, 코드만)**: Deploy 20a306e(PR #93 — Playwright 스펙 가짜 Pointer Lock, 게임 코드 변경 없음 + PR #92 기록) staging 13:53 UTC → production 승인 14:26 UTC(KST 23:26) → 워크플로 production 스모크 통과, 월드 그대로(`20261201-86b5612-8d96b9f4`).
  스모크(headless 이어하기 재현 + 가짜 잠금 — 실제 Chrome에서 게임 잠금 true·실제 잠금 false): staging 걷기 2.2 m·C 자유 비행 25.9 m·구역 밖 자유 비행 18.1 m·C 뒤 걷기 2.5 m, production 걷기 2.0 m·C 자유 비행 25.7 m, 콘솔 오류 0. 실행 중 커서 클립 감시(GetClipCursor 100 ms) staging 1,804·production 901 샘플 모두 0회.
- **production 의존성 4차 갱신(2026-12-07, 사용자 위임 — Claude가 staging 확인 뒤 승인, 코드만)**: Deploy c12abc5(PR #92 — Dependabot #87–#91 묶음: Vite 8.4.0·wrangler 4.169.1·Biome 2.6.9·Vitest 5.1.2·noto-sans-jp 5.3.1·detect-gpu 6.0.33·proj4 2.23.0·suncalc 2.1.4) staging 12-07 11:21 UTC → production 승인 13:12 UTC(KST 22:12, `gh api …/pending_deployments` — 승인 기록은 소유자 계정) → 워크플로 production 스모크 통과, 월드 그대로(`20261201-86b5612-8d96b9f4`). 두 번들 새 엔트리·새 폰트 CSS(woff2 248개·JP 조각 124개 그대로).
  스모크(headless 이어하기 재현): staging·production 모두 구역 안 걷기 세이브 = 걷기 2.0–2.2 m·C = 자유 비행 23.8–25.9 m, 구역 밖 자유 비행 세이브 = 17.9–18.4 m, 콘솔 오류 0. C로 몸에 돌아와 걷기가 되기까지(몸 주변 콜라이더 8셀 적재) PR 프리뷰 #86(옛 의존성)·#92(새 의존성) 같은 staging 환경에서 3.3–3.4 s vs 1.2–3.1 s, production 3.3 s. 배포 직후 staging 도메인 측정 2회만 30–40 s — 원인 미확정이나 코드와 무관(같은 시각 옛 코드 production도 3–18 s로 흔들림, 1.5시간 뒤 staging 3.8 s).
- **production 이어하기 수정(2026-12-07, 사용자 승인 — 코드만)**: Deploy d0f1672(PR #86 — 저장 모드 복원·상세 구역 밖 걷기 금지·walk 나갈 때 몸 hold) staging 12-06 10:47 UTC → production 승인 12-07 09:57 UTC(KST 18:57) → 워크플로 production 스모크 통과, 월드 그대로(`20261201-86b5612-8d96b9f4`).
  스모크(headless 재현 스크립트 — IndexedDB `save/v2` 주입 → 타이틀 "이어서 걷기" → W/S/A/D → C): staging·production 모두 구역 밖 자유 비행 세이브 = 그 자리 자유 비행 17.9–18.2 m 이동, 구역 밖 걷기 세이브 = 30 m 위 자유 비행 18.2–18.4 m 이동, C = 서 있는 몸(높이 15.3 m)으로 돌아와 걷기 2.2–2.6 m, 콘솔 오류 0. 구역 안 걷기 세이브(production)도 그대로 걷기로 이어서 1.9 m 이동·C = 자유 비행 24.4 m.
- **production M12-T13 지면 알베도·상공 그림자(2026-12-06, 사용자 승인 — 코드만)**: Deploy 1cdd978(PR #85 — 지면 용도 알베도 보정 + 카메라 높이 비례 그림자 거리, ADR-0116) staging 12-04 12:59 UTC → production 승인 12-05 16:16 UTC(12-06 KST 01:16) → 두 번들에 새 코드(`groundScale`) 확인, 월드 그대로(`20261201-86b5612-8d96b9f4`).
  스모크(headless — 골든 기본값 변경 브랜치): 골든 6뷰(상공 2·지붕·요요기 경기장·거리 2) × staging·production 콘솔 오류 0, 로컬 최종본과 SSIM 상공·지붕·요요기 0.980–0.998(거리 2뷰 0.91–0.99 — 군중·차량), 그림자 거리 상공 1.1–1.4 km·거리 600 m, 뷰 ready production 16.5–19.2 s·staging 16.5–21.4 s, `roof maps slow` 0회.
- **production M12-T12 환경맵 지면(2026-12-04, 사용자 승인 — 코드만)**: Deploy f345917(PR #84 — 환경 큐브맵 지평선 아래 지면 휘도, ADR-0115) staging 13:00 UTC → production 승인 16:20 UTC(12-04 KST 01:20) → 두 번들에 새 코드(`setGroundDirect`) 확인, 월드 그대로(`20261201-86b5612-8d96b9f4`).
  스모크: 골든 6뷰(지붕 2·항공·도청 동쪽 면·거리 2) × staging·production 콘솔 오류 0, 로컬 수정본과 SSIM 지붕·항공 4뷰 0.994–0.998(거리 2뷰 0.92–0.98 — 군중·차량), 아주 어두운 화소(luma < 16) 0 %, 뷰 ready production 17.4–19.0 s·staging 19.1–27.1 s. staging `roof maps slow` 1회 = 트랜스코드 요청 2.50 ms(알려진 잔여 — ADR-0114 Amendment 3).
- **production M12-T11 지붕 띠 쓰기(2026-12-03, 사용자 승인 — 코드만)**: Deploy a236490(PR #81 — 층 쓰기 128 KB 띠·프레임당 한 걸음, ADR-0114 Amendment 3) staging 20:35 UTC → production 승인 09:31 UTC(12-03 KST 18:31) → 두 번들에 새 코드(` step ${`) 확인, 월드 그대로(`20261201-86b5612-8d96b9f4`).
  스모크: 지붕·항공 4뷰 × 3회씩(staging·production) 콘솔 오류 0·`roofs.settled` 24/24, 메인 스레드 최대의 중앙값 0.87 ms(수정 전 같은 환경 1.43 ms), ≥ 4 ms 0회, ⚠️ ≥ 2 ms 3회 = 모두 트랜스코드 요청(2.02–2.67 ms, setReady +0.7–1.6 s — 동기 작업은 88 KB 복사 + 머리 읽기라 할당 계기 GC로 추정), 층 쓰기 0회.
  배포 전 production 캡처와 SSIM 0.994–0.996(같은 코드 반복 0.994–0.997), 뷰 ready 평균 staging 22.3 s·production 20.9 s.
- **production M12-T11(2026-12-03, 사용자 승인)**: 순서 = 코드 먼저(Deploy #58 215dbee → 지붕 메인 스레드 수정 Deploy #59 5b17db5 production 승인 → earthaimap.com·staging 번들에 `MB GPU`·`settled` 확인, 옛 월드 골든 2뷰 오류 0·지붕 셀 0·첫 로드 28.00 MB) → `publish --build-id 20261201-86b5612-8d96b9f4 --env prod`(511파일 433.3 MB, 44.0 s, `--verify-url https://earthaimap.com/world` 검증 통과) → `current --env prod` 전환.
  current는 publish 직후 `BUILDS:v1` 옛 목록(KV 읽기 지연)을 만났고 ADR-0026 Amendment 1대로 `BUILD_FILES:<id>` 512경로로 확인해 경고와 함께 한 번에 전환(975 ms — 첫 실제 사용), 공개 API 반영 ≈ 18 s(15:17:01 → 15:17:19 UTC).
  스모크: 골든 5뷰(지붕 3 + 항공 2) × 2회 콘솔 오류 0·`roofs.settled`·지붕 층 9/18/19/23·배열 GPU 21.3 MB, staging과 SSIM 0.993–0.998, 지붕 메인 스레드 최대 0.65–1.44 ms(1회 2.95 ms), 뷰 ready 17.9–22.4 s,
  첫 로드 30.09 MB × 3(월드 28.20 + 기타 1.89 — 첫 표시 전 고정분 29.08 MB, 나무·임포스터 PNG ≈ 1.0 MB가 첫 표시 직후 끝나는 경쟁, ADR-0114 Amendment 2)·첫 표시 9.65–10.58 s(셰이더 컴파일 6.8–7.4 s).
  R2 `sanpo-world-prod` = 새 빌드(현재) + `20261129-cf653e0-8d96b9f4`(롤백) + `20261128-c87b196` + `20261126-9cf89ff` + `20261018-82db354` + `20261018-89ce0aa`(gc 후보 2), dev 8빌드(gc 후보 4) — 합계 ≈ 5.8 GB(무료 10 GB 안). 롤백 = `current --env prod --build-id 20261129-cf653e0-8d96b9f4`.
- **production M12-T10(2026-11-30, 사용자 승인)**: 순서 = 코드 먼저(GitHub Deploy ba51278 production 승인 → earthaimap.com 번들에 `_iatt` 확인 — 옛 월드와 호환) → `publish --build-id 20261129-cf653e0-8d96b9f4 --env prod`(511파일 423.2 MB, 77.1 s, `--verify-url https://earthaimap.com/world` 불일치 0) → `current --env prod` 전환. 처음 2번(publish 직후·1분 뒤) = `build … is not published` — publish가 쓴 KV `BUILDS:v1`을 곧바로 REST로 읽으면 약 2분 동안 옛 목록(KV 읽기 캐시 전파 지연 — 같은 때 처음 읽는 `BUILD_FILES:<id>`는 512경로로 보임), 포인터 그대로. 목록에 보인 뒤 재실행 573 ms, 공개 API 반영 ≈ 1분(11:00:33 → 11:01:32 UTC). T09 첫 호출의 원인 미확인 예외도 같은 자리(`cli-release.ts` → `setCurrentBuild`)라 같은 원인으로 본다. 같은 날 수정: 목록에 없으면 `BUILD_FILES:<id>`로 확인해 경고와 함께 전환한다(ADR-0026 Amendment 1). 스모크: 골든 6뷰(attach 3뷰·항공·서신주쿠·스크램블 밤) 콘솔 오류 0·부착물 ready(뷰별 수 = staging과 같음)·재질 49층 ready(GPU 107.0 MB), 첫 로드 26.86 MB(월드 26.11 MB)·첫 표시 9.9–11.1 s(3회, 셰이더 컴파일 6.9–7.1 s). 뷰 ready 34–99 s = 새 빌드 첫 요청의 엣지 MISS(R2) — 캐시가 데워진 뒤 다시 재면 항공 90.6 → 36.1 s·attach-house-street 98.7 → 40.6 s. 이날 엣지 단일 연결 4.3–5.0 MB/s(KIX·NRT, 재질 KTX2 HIT)라 뷰당 125–136 MB 전송 ≈ 30 s가 바닥. R2 `sanpo-world-prod` = 새 빌드(현재) + `20261128-c87b196-8d96b9f4`(롤백) + `20261126-9cf89ff-aa09c5ca` + `20261018-82db354-aa09c5ca` + `20261018-89ce0aa-aa09c5ca`(R2 합계 dev 7·prod 5빌드 ≈ 4.9 GB — 무료 10 GB 안).
- **production M12-T09(2026-11-30, 사용자 승인)**: 순서 = 코드 먼저(GitHub Deploy 1ee3cdf production 승인 → earthaimap.com 번들에 `layerSeed` 확인 — 옛 월드와 호환) → `publish --build-id 20261128-c87b196-8d96b9f4 --env prod`(511파일 420.1 MB, 39.9 s, `--verify-url https://earthaimap.com/world` 불일치 0) → `current --env prod` 전환(첫 호출은 KV 쓰기 전에 예외로 끝남 — 출력이 잘려 원인 미확인, 포인터 그대로. KV 클라이언트는 재시도가 없어 같은 명령 재실행 = 515 ms, 공개 API 반영 ≈ 1분). 스모크: 골든 5뷰(항공·서신주쿠·스크램블 밤·class-house·class-office) 콘솔 오류 0·재질 49층 ready(25.86 MB, GPU 107.0 MB), 재질 KTX2 `image/ktx2` 엣지 HIT, 첫 로드 27.86 MB(재질 = 첫 표시 뒤)·첫 표시 9.4–10.6 s(3회, 셰이더 컴파일 6.7–7.5 s). R2 `sanpo-world-prod` = 새 빌드(현재) + `20261126-9cf89ff-aa09c5ca`(롤백) + `20261018-82db354-aa09c5ca` + `20261018-89ce0aa-aa09c5ca`.
- **production M12(2026-11-27, 사용자 승인)**: 순서 = 코드 먼저(GitHub Deploy f772949 production 승인 → 번들에 `_SKY`·landcover 코드 확인) → `publish --build-id 20261126-9cf89ff-aa09c5ca --env prod`(511파일 412.4 MB, 37.1 s, `--verify-url https://earthaimap.com/world` 불일치 0) → `current --env prod` 전환(1.3 s, 공개 API 반영 8 s). 스모크: 골든 3뷰(항공·서신주쿠·스크램블 밤) 콘솔 오류 0, 월드 파일 엣지 HIT, landcover `image/png`, 첫 로드 27.9 MB·첫 표시 11.6–11.8 s(셰이더 컴파일 7.7 s — 열 상태). R2 `sanpo-world-prod` = 새 빌드(현재) + `20261018-82db354-aa09c5ca`(롤백 — 새 코드와 호환) + `20261018-89ce0aa-aa09c5ca`.
- **production 렌더 CPU 4차(2026-12-25, 사용자 위임 — Claude가 staging 확인 뒤 승인, 코드만)**: Deploy af2bb65(PR #112 — ADR-0124 합친 그리기·헛일 제거 + PR #111 배포 기록).
  staging 스모크 2회(번들 `index-7xJW6Rpa.js`): 부팅 11.1·10.0 s(같은 때 production 11.1 s), 걷기·비행·구역 밖·이어하기 정상, 콘솔 오류 0. production(`index-CrOeb_yi.js`): 부팅 11.0 s, 같은 항목 정상, 콘솔 오류 0.
  병합(12-23) 뒤 이틀은 승인 대기였다 — 병합만으로는 세션이 깨어나지 않는다.
- **production 장면 패스 GPU(2026-12-26, 사용자 위임 — Claude가 staging 확인 뒤 승인, 코드만)**: Deploy 08166ad(PR #113 — ADR-0125 그리기 순서 고정·셀 조각 컬링 + PR #112 배포 기록). 승인 17:08 UTC 12-25, 잡 완료 확인 17:14 이후.
  새 번들(엔트리 `index-BTHsU5Q2.js`), staging·production 걷기 2.7 m·C 자유 비행 28.3–28.4 m·구역 밖 28.0–28.1 m·C 뒤 2.7 m·이어하기 걷기, 배치 페이지 11, 콘솔 오류 0.
  부팅(걷기 진입) staging 첫 방문 14.0 s(엣지 MISS) → 번갈아 3회 staging 9.4–10.4 / 이전 production 9.9–11.0 s로 차이 없음, 배포 뒤 production 12.2 s.
- **production 국토지리원 승인번호 표시(2026-12-30, 사용자 요청 — Claude가 staging 확인 뒤 승인, 코드만)**: Deploy fed9d39(PR #118 — 측량법 승인 문구 `R 8JHs 697` 화면·포토 모드·저장 사진·크레딧 + JMP2.0 메타데이터 + PR #117 배포 기록). 승인 14:49 UTC.
  staging(`index-BYgcrGBt.js`)·production(`index-qyLilFey.js`): 네 곳 모두 승인 문구 확인, 걷기 2.6·2.7 m, C 자유 비행 28.2–28.3 m, 이어하기 걷기, 콘솔 오류 0. 부팅 staging 12.0 · 이전 production 11.3 · 새 production 10.7 s.
  staging 배포 직후 약 1분은 옛 엔트리·옛 `/credits.json`이 섞여 나왔다(크레딧에 문구가 빠져 보임) — 엔트리 이름이 배포 로그와 같은지 본 뒤 확인할 것.
- **production 첫 포토 모드·첫 3인칭 멈춤 제거(2026-12-27, 사용자 위임 — Claude가 staging 확인 뒤 승인, 코드만)**: Deploy ef8bb2c(PR #117 — ADR-0129 미리 만든 셰이더 재사용·그림자 파이프라인 비동기 + PR #116 배포 기록).
  staging(`index-CdWY99O3.js`)·production(`index-C-ZvQrob.js`): 콘솔 오류 0. 확인 내내 같은 컴퓨터의 다른 작업이 CPU를 ≈ 100 % 써서 입장 직후 5–9 s 멈춤이 **두 버전 모두** 나왔고, 그때 누른 키가 밀려 스모크의 이동 거리가 몇 번 어긋났다(staging 4회 중 2회 정상, 배포 뒤 production 2회는 콘솔 오류 0이지만 첫 키가 밀림). 부하 없는 상태의 배포 번들 확인은 하지 못했다 — 부하 없는 비교는 배포 전 dev 서버 것(ADR-0129)뿐이다.
  그래서 같은 부하에서 번갈아 비교해 판정했다 — 첫 포토 모드 최장 프레임 이전 3.0–5.9 s(4회) → 59–65 ms(5회), C 전환 58–2279 → 17–621 ms. 배포 뒤 production: 포토 61 · V 26 · C 19 ms. 배포 전 production은 부하가 없을 때 첫 포토 모드 330 ms, 부하가 막 시작될 때 첫 V 381 ms였다.
- **production 첫 메뉴 멈춤 제거(2026-12-27, 사용자 위임 — Claude가 staging 확인 뒤 승인, 코드만)**: Deploy b542153(PR #116 — ADR-0128 메뉴 모양을 로딩 화면에서 미리 그리기 + PR #115 배포 기록).
  staging(`index-BWP2Bo6R.js`)·production(`index-uKDaS3zh.js`): 부팅 9.0–13.6 · 9.7 s, 걷기·C 자유 비행·구역 밖·이어하기 정상, 콘솔 오류 0. 첫 Esc 최장 프레임(새 프로필) production 전 611 · 614 → staging 32 · 35 ms.
  배포 뒤 production은 GPU가 발열로 느려진 상태에서 쟀다(변경 전 코드 316 · 467, production 63 · 74 ms). staging 스모크 첫 2회는 이동 거리가 짧았으나(0–22 m) production과 번갈아 3회씩에서는 재현되지 않았다.
  배포 직후 몇 초는 엣지가 이전 HTML을 준다 → 배포 확인은 엔트리 파일 이름이 바뀐 것을 본 뒤에 한다.
- **production 남은 멈춤 제거(2026-12-27, 사용자 위임 — Claude가 staging 확인 뒤 승인, 코드만)**: Deploy 64bc672(PR #115 — ADR-0127 창 크기 변경·첫 키 입력·로딩 중 캔버스 + PR #114 배포 기록).
  staging(`index-vMT2zvf3.js`)·production(`index-hkUVw9x0.js`): 부팅 9.0 · 10.2 s, 걷기·C 자유 비행·구역 밖·이어하기 정상, 콘솔 오류 0.
  production 전 → 후(1080p, 자동 재생 금지 정책): 창 크기 변경 최장 프레임 7,089 → 32 ms(새 파이프라인 21 → 0), 첫 키 입력 226 → 29 ms(소리 켜짐 226 → 707 ms), 로딩 중 1 s 넘는 작업 2,373 ms → 없음.
- **production 프레임당 제출 한 번(2026-12-26, 사용자 위임 — Claude가 staging 확인 뒤 승인, 코드만)**: Deploy 679fbf1(PR #114 — ADR-0126 프레임 큐·해 질 녘 멈춤 제거 + PR #113 배포 기록).
  staging(`index-yk_G5_ES.js`)·production(`index-Cxm_Qqpf.js`): 부팅 11.3 · 11.6 s, 걷기·C 자유 비행·구역 밖·이어하기 정상, 콘솔 오류 0.
  배포본 비교(1080p, 시계를 낮 → 밤으로 옮김): 프레임당 제출 31 → 1회, 최장 프레임 1,683 → 47 ms, 새 셰이더 63 → 0개.
- **production 셀 엣지 압축(2026-12-23, 사용자 위임 — Claude가 staging 확인 뒤 승인, 코드만)**: Deploy 40b7183(PR #111 — ADR-0123 셀·이진 에셋 Content-Type → 엣지 zstd·br, 전송량 측정 고침 + PR #110 배포 기록).
  - 진행: staging 16:54:52 UTC → production 승인 17:01:24 UTC → production 잡 17:02:51 UTC(KST 12-23 02:02). 월드 그대로(`20261201-86b5612-8d96b9f4`, 재게시·캐시 비우기 없음).
  - 전송량(`GOLDEN_BOOT=1`, 콜드 캐시, 각 1회): 첫 표시까지 production 30.12(배포 전) → **22.84 MB**(staging 22.87), 첫 표시 18 s 뒤 누적 133.24 → **93.34 MB**(staging 93.38).
    셀 L0·L1·L2 하나씩 zstd·br·gzip·identity 모두 푼 바이트 = 원본(sha256), identity Content-Length 유지.
  - 스모크(타이틀 → 새 산책 → 이어하기): 새 엔트리 staging `index-CvXo5dgF.js`·production `index-DYg4ZDQZ.js`. staging 2회·배포 전 production 1회·배포 뒤 production 1회 모두 걷기·C 비행·구역 밖·C 뒤 걷기·이어하기 정상, 콘솔 오류 0.
  - 입장(타이틀 → 걷기) 시간, 전원 연결: 번갈아 4쌍 = 새(staging) 12.7·10.0·13.2·13.3 / 옛(production) 13.2·11.3·14.5·14.4 s. 배포 뒤 production 12.1·14.5·13.2·13.8 s. 스모크 안에서는 새 14.6·16.6·17.1 / 옛 12.2 s로 더 길었지만 번갈아 잰 값에서는 차이가 없다.
- **production 렌더 CPU 3차 Amendment 3(2026-12-22, 사용자 승인 — Claude가 staging 확인 뒤 게이트 승인, 코드만)**: Deploy 54c7c5d(PR #110 — ADR-0122 Amendment 3 페이지 GPU 버퍼 직접·CPU 배열 없음 + PR #108 배포 기록).
  - 진행: staging 11:22 UTC → production 승인 11:47:04 UTC → production 잡 11:47:45 UTC(KST 20:47). 월드 그대로(`20261201-86b5612-8d96b9f4`).
  - 스모크(headless 타이틀 → 새 산책 + 가짜 잠금 → 다시 불러 이어하기): 새 엔트리 staging `index-Dlnjje7o.js`·production `index-CSGTK-dS.js`. JS 힙 = 걷기·비행 뒤 한 번 읽은 값(최대 아님).
    staging 2회: 부팅 → 걷기 14.8·27.6 s, 걷기 2.2·2.1 m, C 자유 비행 28.1·27.3 m, 구역 밖 28.0·28.2 m, C 뒤 걷기 1.0·2.7 m, JS 힙 409·407 MB, 이어하기 정상(2회째). 같은 때 production(옛 코드) 31.3 s·1.0·28.2·28.4·2.6 m·1,157 MB.
    배포 뒤 production 31.7 s·2.5·27.6·28.6·1.3 m·362 MB, 이어하기 정상. 모든 회차 페이지 11·인스턴스 233·콘솔 오류 0.
  - ⚠️ 부팅이 평소(11–13 s)보다 느린 것은 노트북이 배터리로 돈 탓: 부팅만 번갈아 2쌍 = 새 28.3·30.2 / 옛 30.9·29.0 s, 두 코드 모두 셰이더 컴파일 18–20 s(전원 연결 ≈ 7 s).
  - 이전 배포들의 스모크는 이어하기를 실제로 확인하지 못했다(스크립트가 버튼을 기다리지 않아 늘 `no-save`) — 이번에 고쳤다.
- **production 렌더 CPU 3차 Amendment 2(2026-12-20, 사용자 위임 — Claude가 staging 확인 뒤 승인, 코드만)**: Deploy 5d5ceee(PR #108 — ADR-0122 Amendment 2 페이지 노드 빌드 공유 three 패치 + PR #101 배포 기록).
  - 진행: staging 13:14 UTC(12-19) → production 승인 15:48 UTC → production 잡 15:49 UTC(KST 2026-12-20 00:49). 월드 그대로(`20261201-86b5612-8d96b9f4`).
  - 스모크(headless 타이틀 → 새 산책 + 가짜 잠금): 새 엔트리 staging `index-BNoDoSZD.js`·production `index-BSr99JoL.js`.
    staging 부팅 → 걷기 12.0 s, 걷기 2.6 m·C 자유 비행 28.3 m·구역 밖 28.0 m·C 뒤 걷기 2.7 m, 배치 페이지 11·인스턴스 233(사용 348 MB), 콘솔 오류 0. 같은 때 production(옛 코드) 13.3 s·2.6·28.5·28.1·2.7 m.
    배포 뒤 production 11.4 s·2.6·28.4·28.0·2.7 m·페이지 11, 콘솔 오류 0.
- **production 렌더 CPU 3차 2단계(2026-12-19, 사용자 위임 — Claude가 staging 확인 뒤 승인, 코드만)**: Deploy 22211e7(PR #101 — ADR-0122 Amendment 1 파사드·랜드마크·HLOD 배치·인스턴스 데이터·쌍둥이·스테이징 업로드 + PR #100 배포 기록).
  - 진행: staging 18:33 UTC(12-12) → (승인 대기 7일) → production 승인 12:18 UTC(12-19) → production 잡 12:19 UTC(KST 21:19). 월드 그대로(`20261201-86b5612-8d96b9f4`).
  - 스모크(headless 타이틀 → 새 산책 + 가짜 잠금): 새 엔트리 staging `index-C_ePXjP-.js`·production `index-goW8Mcfq.js`.
    staging 부팅 → 걷기 15.5 s, 걷기 2.5 m·C 자유 비행 28.3 m·구역 밖 28.1 m·C 뒤 걷기 2.7 m, 배치 페이지 11·인스턴스 233(사용 348 MB), 콘솔 오류 0. 같은 때 production(옛 코드) 15.8 s·2.5·29.5·28.0·2.6 m.
    배포 뒤 production: 첫 회 66.3 s·C 뒤 걷기 0 m(엣지 MISS + 로컬 e2e 동시 실행), 다시 15.3 s·2.5·28.2·28.2·2.7 m·페이지 11, 콘솔 오류 0.
- **production 렌더 CPU 3차 1단계(2026-12-13, 사용자 위임 — Claude가 staging 확인 뒤 승인, 코드만)**: Deploy a66194b(PR #100 — ADR-0122 L0 지면·노면 표시·전선 BatchedMesh 페이지 + PR #99 배포 기록).
  - 진행: staging 15:20 UTC(12-12) → production 승인 16:32 UTC → production 잡 완료(KST 2026-12-13 01:3x). 월드 그대로(`20261201-86b5612-8d96b9f4`).
  - 스모크(headless 타이틀 → 새 산책 + 가짜 잠금, 새 스크립트 — 2 s씩 눌러 비행 거리가 예전 이어하기 재현(≈ 24·18 m)보다 길다): 새 엔트리 staging `index-B3fn0FL9.js`·production `index-Db3Tb6Hs.js`.
    staging 부팅 → 걷기 10.7 s, 걷기 2.5 m·C 자유 비행 28.3 m·구역 밖 28.1 m·C 뒤 걷기 2.7 m, 배치 페이지 4·인스턴스 64(사용 47.3 MB), 콘솔 오류 0. 같은 때 production(옛 코드) 11.0 s·2.7·28.2·28.1·2.7 m.
    배포 뒤 production: 첫 회 부팅 74.7 s·C 뒤 걷기 0 m(배포 직후 엣지 MISS — §8 production 공개 때와 같은 현상), 다시 12.3 s·2.5·28.1·28.0·2.7 m·배치 페이지 4, 콘솔 오류 0.
- **production 군중 팩 우선 적재(2026-12-12, 사용자 요청 — Claude가 staging 확인 뒤 승인, 코드만)**: Deploy 2832ae6(PR #99 — ADR-0121 배경 셀 'low'·군중 팩 동안 HLOD·먼 L0 보류·머티리얼·나무·간판은 군중 팩 뒤 + PR #98 배포 기록).
  - 진행: staging 15:58 UTC(12-11) → production 승인 → production 잡 16:02 UTC(KST 2026-12-12 01:02). 월드 그대로(`20261201-86b5612-8d96b9f4`).
  - DevTools 300 KB/s(걷기 진입 → 근경 군중 등장): PR 프리뷰 #98 98 s → #99 25 s, production 24 s(걷기 진입 101 s).
    단계별 시도(91·94·100 s)는 ADR-0121 — DevTools 스로틀은 우선순위를 무시하고 똑같이 나눠, 클라이언트 보류가 필요했다.
  - 빠른 망: 걷기 진입 10–11 s 그대로, 군중 1.5–1.9 s(production 0.9 s), 머티리얼 완료 +1.4 s(4.3–4.6 → 5.7–6.0 s, production 4.8 s).
  - 스모크(headless 이어하기 재현 + 가짜 잠금): 새 엔트리 staging `index-BejzBaa_.js`·production `index-gnT6cpyY.js`.
    staging 걷기 2.1 m·C 자유 비행 23.9 m·구역 밖 18.2 m·C 뒤 걷기 2.5 m, production 1.9·25.3·18.2·2.6 m, 콘솔 오류 0, 군중 949–950·차량 90.
- **production 사람·차량 없음 수정(2026-12-11, 사용자 보고 — Claude가 staging 확인 뒤 승인, 코드만)**: Deploy f273e79(PR #98 — ADR-0120 워커 스크립트 선로딩 + PR #97 배포 기록·GSI 회신 기록).
  - 진행: staging 13:23 UTC(12-10) → 부팅 A/B 뒤 production 승인 → production 잡 14:36 UTC(12-11, KST 23:36). 월드 그대로(`20261201-86b5612-8d96b9f4`).
  - 증상(느린 망 ≈ 160 KB/s): 옛 코드(production·PR 프리뷰 #97) = sim 틱 0·차량 0·근경 군중 0, 걷기 0 m(physics 워커 3.6 MB가 요청 뒤 123 s에 도착).
    빠른 망에서는 옛 코드도 정상이다 — 스트리밍이 금방 끝나 워커 스크립트가 뒤늦게라도 온다.
  - 수정본(느린 망, PR 프리뷰 #98): 워커가 캐시에서 뜬다(physics 7 s). 걷기 진입 직후 차량 90, 군중 팩(3.9 MB) 도착 뒤 950명(걷기 + 70 s).
  - 부팅 A/B(프리뷰 #97 ↔ #98, 같은 호스트·버킷, 걷기 모드까지): 빠른 망 12·18·10 s ↔ 14·13·8 s, 느린 망 173·>290 s ↔ 239·119 s → 잡음 안.
    걷기 전 받은 양 28.8 → 30.0 MB(선로딩 +1.2 MB).
  - 스모크(headless 이어하기 재현 + 가짜 잠금): 새 엔트리 staging `index-D3OeyYSg.js`·production `index-BiMVj99W.js`.
    staging 걷기 1.9 m·C 자유 비행 24.3 m·구역 밖 17.9 m·C 뒤 걷기 2.6 m, production 1.9·23.2·17.9·2.6 m, 콘솔 오류 0.
    production `?perf=1` 틱 601·근경 군중 950·차량 90, `/basis/ktx2-worker.js` `Cache-Control: public, max-age=3600`.
- **production 렌더 CPU 2차(2026-12-10, 사용자 위임 — Claude가 staging 확인 뒤 승인, 코드만)**: Deploy 2622552(PR #97 — ADR-0119 균일 배열은 바뀔 때만 업로드, three 패치 + PR #96 배포 기록).
  - 진행: staging 18:06 UTC(12-09) → production 승인 → production 잡 18:12 UTC(KST 2026-12-10 03:12). 월드 그대로(`20261201-86b5612-8d96b9f4`).
  - 스모크(headless 이어하기 재현 + 가짜 잠금): 새 엔트리 staging `index-_2HpgO46.js`·production `index-B4sJbjb5.js`.
    staging 걷기 1.9 m·C 자유 비행 24.5 m·구역 밖 18.5 m·C 뒤 걷기 2.5 m, production 1.9·23.2·18.2·2.5 m, 콘솔 오류 0.
  - 골든(API 월드) 스크램블·요요기 상공 콘솔 오류 0, 로컬 패치본과 SSIM staging 0.978·0.994·production 0.980·0.994(보행자 위치 차). PR 프리뷰 #97도 같음.
- **production M12-T14 수관 색·자기 그늘(2026-12-08, 사용자 위임 — Claude가 staging 확인 뒤 승인, 코드만)**: Deploy b644b4e(PR #96 — ADR-0118 잎 밝기·수관 자기 그늘·수관 아래 지면 그늘 + PR #95 배포 기록).
  - 진행: staging 15:50 UTC → production 승인 → production 잡 15:55 UTC(KST 2026-12-09 00:55). 월드 그대로(`20261201-86b5612-8d96b9f4`).
  - 스모크(headless 이어하기 재현 + 가짜 잠금): 새 엔트리 staging `index-Do_ckx_E.js`·production `index-BD1waSyQ.js`.
    staging 걷기 1.9 m·C 자유 비행 23.8 m·구역 밖 17.9 m·C 뒤 걷기 1.9 m, production 1.9·24.3·18.2·2.6 m, 콘솔 오류 0.
  - 골든(API 월드) 요요기 상공·메이지 大鳥居 콘솔 오류 0. 잎 화소가 로컬과 같다(상공 숲 휘도 p50 117, 메이지 (62,90,36) p10 / p50 48 / 76–77). PR 프리뷰 #96도 같음.
- **production 렌더 CPU 1차(2026-12-08, 사용자 위임 — Claude가 staging 확인 뒤 승인, 코드만)**: Deploy 8a8a1ec(PR #95 — ADR-0117 행렬 1회·패드 폴링·LOD 간격·풀 부분 재작성 + PR #94 성능 재측정·포토 DOF 테스트 순서).
  - 진행: #94 병합(7cec667)의 Deploy는 #95에 밀려 취소(supersede). staging 14:30 UTC → production 승인 14:30 UTC → production 잡 14:34 UTC(KST 23:34). 월드 그대로(`20261201-86b5612-8d96b9f4`).
  - 스모크(headless 이어하기 재현 + 가짜 잠금): 새 엔트리 staging `index-0wHj6H5T.js`·production `index-Cq9ETGih.js`(둘 다 `gamepadconnected` 포함).
    staging 걷기 2.1 m·C 자유 비행 24.5 m·구역 밖 자유 비행 17.7 m·C 뒤 걷기 2.5 m, production 1.9·24.9·17.9·2.6 m, 콘솔 오류 0. PR 프리뷰 #95도 걷기 1.9 m·자유 비행 24.2 m·오류 0.
- **production 공개(2026-10-19, 사용자 승인)**: https://earthaimap.com — Worker `tokyo-sanpo`(병합 커밋 a752cd7, GitHub Deploy 승인) + 커스텀 도메인(Workers Domains API, 약 70 s 뒤 인증서·응답). R2 `sanpo-world-prod` = `20261018-82db354-aa09c5ca`(현재, 509파일) + `20261018-89ce0aa-aa09c5ca`(롤백용, 506파일), 공개 도메인 경유 검증 불일치 0. 롤백 리허설: 이전 빌드 반영 4 s, 원복 5 s ✅. 공개 URL 스모크(실제 GPU, 캐시 없는 새 컨텍스트): 첫 로드 25.6–26.0 MB ✅, 첫 표시 엣지 캐시 HIT 8.5–12.1 s(3회 중 1회 12.1 s ⚠️ — 셰이더 컴파일 7.7–8.9 s, 노트북 발열 상태), 배포 직후 첫 방문(엣지 MISS)은 14.9–33 s ⚠️. `/api/weather` 404(LIVE_WEATHER=false), 픽스처 없음(SPA 기본 페이지), 크레딧·ODbL·OSS 전문 200, 실제 창 콘솔 오류 0. 도메인은 wrangler.jsonc가 아닌 API로 붙였다(배포가 지우지 않음 — 다시 만들 때는 §9 표 4단계).
- 현재(2026-12-27, M12-T11 B1 지붕 사진 + T12 환경맵 지면 + T13 지면 알베도·상공 그림자 + 이어하기 수정 + 의존성 4차 갱신 + 테스트 가짜 Pointer Lock + 렌더 CPU 1차 + T14 수관 색 + 렌더 CPU 2차 + 워커 선로딩 + 군중 팩 우선 + 렌더 CPU 3차 1·2단계·Amendment 2·3 + 셀 엣지 압축 + 렌더 CPU 4차 + 장면 패스 GPU): staging = production = `20261201-86b5612-8d96b9f4`(T10 구성 + L0 `roofs.map` 116셀 KTX2 10.2 MB·`_FACADE` bit2 — L0 285.85 → 295.93 MB, 511파일 433.3 MB, validate 0; staging 업로드 41.2 s·production 44.0 s, 두 `--verify-url` 모두 통과), 코드 ef8bb2c(main, PR #117 — 첫 포토 모드·첫 3인칭 멈춤 제거 ADR-0129, 2026-12-27 production; 그 전 b542153 PR #116 — 첫 메뉴 멈춤 제거 ADR-0128, 64bc672 PR #115 — 남은 멈춤 제거 ADR-0127, 679fbf1 PR #114 — 프레임당 제출 한 번 ADR-0126, 08166ad PR #113 — 장면 패스 GPU ADR-0125; af2bb65 PR #112 — 렌더 CPU 4차 ADR-0124, 40b7183 PR #111 — 셀 엣지 압축 ADR-0123, 54c7c5d PR #110 — 렌더 CPU 3차 페이지 GPU 버퍼 직접 ADR-0122 Amendment 3, 5d5ceee PR #108 — 페이지 노드 빌드 공유 three 패치 ADR-0122 Amendment 2, 22211e7 PR #101 — 2단계 파사드·랜드마크·HLOD 배치 ADR-0122 Amendment 1, a66194b PR #100 — 1단계 ADR-0122, 2832ae6 PR #99 — 군중 팩 우선 적재 ADR-0121, f273e79 PR #98 — 워커 스크립트 선로딩 ADR-0120, 2622552 PR #97 — 렌더 CPU 2차 ADR-0119, b644b4e PR #96 — M12-T14 수관 색, 8a8a1ec PR #95 — 렌더 CPU 1차 + PR #94 성능 재측정, 20a306e PR #93 — 테스트 가짜 Pointer Lock, c12abc5 PR #92 — Dependabot #87–#91 묶음, d0f1672 PR #86 — 이어하기 모드 복원, 1cdd978 PR #85 — 지면 알베도 보정·상공 그림자 거리, f345917 PR #84 — 환경맵 지평선 아래 지면, a236490 PR #81 — 지붕 층 띠 쓰기).
  staging 첫 게시(2026-12-02, 코드 215dbee): 골든 5뷰 콘솔 오류 0·지붕 층 9–23·배열 GPU 21.3 MB, 로컬 `test-results/golden/t11-after`와 SSIM 0.969–0.993, ⚠️ 지붕 메인 스레드 최대 10회 중 2회 > 4 ms(5.6·6.6 ms) → ADR-0114 Amendment 2, 첫 로드 30.37 MB × 3·첫 표시 9.26–9.38 s.
  수정 뒤 staging(2026-12-03, 5b17db5): 지붕 4뷰 × 5회 콘솔 오류 0·`roofs.settled`, 메인 스레드 최대 20회 중 18회 0.78–1.81 ms(튀는 값 2.49·4.81 ms 각 1회), 수정 전 캡처와 SSIM 0.984–0.995, 첫 로드 30.09–30.10 MB × 3(월드 28.20 + 기타 1.89)·첫 표시 10.34–11.18 s(셰이더 컴파일 7.0–7.8 s — 노트북 열 상태). production 확인은 위 production M12-T11.
- 이전(2026-11-30, M12-T10 A2 파사드 부착물): staging = `20261129-cf653e0-8d96b9f4`(T09 구성 + L0 props.inst 19–21 벽 실외기 83,328·배관 커버 54,016·선홈통 32,423 — L0 282.75 → 285.85 MB, 511파일 423.2 MB, validate 0, dev 버킷, 업로드 78.6 s, `--verify-url https://staging.earthaimap.com/world` 불일치 0), 코드 ba51278(main, PR #68 — 번들에 `_iatt`). 실제 GPU staging 골든 11뷰(T10 9뷰 + 항공·스크램블 밤) 콘솔 오류 0·부착물 ready(뷰별 수 = 로컬과 같음)·재질 49층 ready, 로컬 `docs/screenshots/M12/T10/after/`와 같음(SSIM 0.84–0.99 — 차이 = 차·사람·나무 흔들림), 첫 로드 26.87–26.92 MB(월드 26.11 MB = T09 +0.13 MB)·첫 표시 9.95–12.0 s(3회, 셰이더 컴파일 6.7–7.1 s). ⚠️ 이날 뷰 ready 33–55 s(T09 staging 15–20 s) — 엣지 캐시 HIT 뒤 다시 재도 35 s, 같은 때 production(옛 코드·월드)도 36 s·첫 표시 11.5 s·기타 전송 0.75 MB(T09 때 1.89 MB) → 회선·엣지 경로(KIX·HKG 번갈아) 상태, 릴리스와 무관. 옛 번들은 새 골든뷰 id를 모른다(`?view=attach-*` = `data-error` — views.json은 번들 동적 import). production 반영 = 2026-11-30(위 production M12-T10) — 코드 Deploy 먼저(옛 코드 + 새 월드 = 부착물 없음, 새 코드 + 옛 월드 = 발코니 생활감만 — 어느 쪽도 깨지지 않음), 그다음 prod 버킷 publish → KV current. 롤백 = `current --env prod --build-id 20261128-c87b196-8d96b9f4`.
- 이전(2026-11-29, M12-T09 A1 외장재): staging = `20261128-c87b196-8d96b9f4`(M12 구성 + 머티리얼 32 → 49층 25.86 MB(ambientCG CC0 17종, 그룹 `stone`, manifest `layerSeed`·`measuredOnly`) + 새 레이어 평균색으로 다시 맞춘 실측 tint, 511파일 420.1 MB, validate 0, dev 버킷, 업로드 46.9 s, `--verify-url https://staging.earthaimap.com/world` 불일치 0), 코드 1ee3cdf(main, PR #66). 실제 GPU staging 첫 로드 27.86 MB(재질은 첫 표시 뒤 — 부팅 중 0 MB)·첫 표시 8.8–9.5 s ✅(3회), 골든 9뷰(T09 8뷰 + 스크램블 밤) 콘솔 오류 0·재질 49층 ready·GPU 107.0 MB, 로컬 `docs/screenshots/M12/T09/after/`와 파사드 같음(차이 = 차·사람·나무 흔들림). production 반영 = 2026-11-30(위 production M12-T09) — 코드 Deploy 먼저(옛 코드 + 새 월드 = `layerSeed` 무시 → 실측 tint가 고른 레이어와 어긋남), 그다음 prod 버킷 publish → KV current. 새 코드는 옛 월드와 호환(`stone` 없음 → concrete 범위, `layerSeed` 없음 = 0).
- 이전(2026-11-27, M12 S1–S6): staging = `20261126-9cf89ff-aa09c5ca`(M12: L0 `_SKY` 하늘 가시도 + 실측 파사드 tint + L1 원경 나무 + **shared/landcover/**(토지피복 PNG 2.59 MB·json — publish 목록에 추가, `image/png`) + 나머지는 M11과 같은 구성, 511파일 412.4 MB, validate 0, dev 버킷, 업로드 36.8 s), 코드 7aec03c(main — 같은 트리로 빌드 9cf89ff = 파이프라인 수정만). 실제 GPU staging 첫 로드 27.9 MB·첫 표시 8.7 s ✅(골든 3뷰 콘솔 오류 0). production 반영 = 사용자 승인 대기 — 코드 Deploy가 먼저(M12 이전 코드 + 새 월드 = L1·L0 나무 겹침), 그다음 prod 버킷 publish → KV current. 새 코드는 옛 월드와 호환(`_SKY` 없음 = 255, landcover 없음 = 생략).
- 이전(2026-10-19, M11): staging = `20261018-82db354-aa09c5ca`(MVP L0 294 + HLOD 177 + 머티리얼 32층 + 오디오 22 + map.pmtiles 1.45 MB + **global/odbl/** ODbL 묶음 36,558 피처 1.86 MB + 로마자 방위 하이픈 지명, 509파일 396.5 MB, validate 0, dev 버킷), 코드 82db354(Worker 버전 f408b963 — 오류 보고 LOGS = sanpo_errors_staging). 실제 GPU staging 첫 로드 26.7 MB·첫 표시 7.0–9.1 s ✅. dev gc(7일 규칙) 2026-10-19 — 2026-10-11 빌드 2개 삭제.
- 이전(2026-10-18, M10 T01–T06): staging = `20261018-89ce0aa-aa09c5ca`(MVP L0 294 + HLOD 177 + 머티리얼 32층 18.18 MB + shared/audio 22파일 + cell meta placeNames(지명) + **global/map.pmtiles 1.45 MB**(지도, 자체 MVT·PMTiles v3), 506파일 394.7 MB, dev 버킷), 코드 506b321(Worker 버전 b8646e66) — `/credits.json`·`/oss-licenses.json`은 게임 정적 에셋(vite `sanpo-credits`). 배포 CSP `connect-src 'self'`는 `data:` fetch도 막는다(세이브 가져오기 썸네일 = atob 디코드). dev 버킷 gc(7일 규칙) 2026-10-18 — 대상 0개.
- 이전(2026-10-18, M08 T01–T04): staging = `20261017-18986b3-cba213ec`(MVP L0 294 + HLOD 177 + 머티리얼 + shared/audio + cell meta interactables 카셰어 147·공유자전거 117, 505파일 392.9 MB, dev 버킷), 코드 8a1e136(Worker 버전 d396d21e). 엔진 워클릿 = 별도 같은 출처 에셋 `assets/engine-worklet-*.js`(CSP script-src 'self'). dev 버킷 gc(7일 규칙) 2026-10-18 — 2026-10-04·05 빌드 3개.
- 이전(2026-10-12, M09 T01–T05 + M07-T06): staging = `20261011-a095dfd-cba213ec`(MVP L0 294 + HLOD 177 + 머티리얼 + **shared/audio 22파일 5.04 MB**(Opus, `audio/ogg`) + lights.bin·audio.json, 505파일 392.9 MB, dev 버킷), 코드 d942e68(Worker 버전 80c70e87) — 실제 GPU 첫 로드 26.4 MB·첫 표시 10.2–11.9 s ⚠️. 직전 `20261011-a037427-aefbe9ff`(T03 중간 배포). dev 버킷 gc(7일 규칙) 2026-10-12 — 2026-10-04 이전 13개 빌드 삭제(REST 429 → 5분 간격 재실행).
- 이전(2026-10-05, M06-T03–T07): staging = `20261004-ed3d33c-8de63322`(MVP L0 294 + HLOD 177 + 머티리얼, nav.bin·lanes.bin(점 4 m)·신호 코드 v2 포함, 478파일 376.4 MB, dev 버킷), 코드 ed3d33c(Worker 버전 a942c765) — 실제 GPU 첫 표시 7.15–7.94 s·첫 로드 23.3–24.5 MB. 직전 `20261004-f0ae5ab-8de63322`(M06 사전). 옛 빌드 gc는 2026-10-06 이후(7일 규칙).
- 이전(2026-09-30, M04-T03): staging = `20260929-99bffa8-ec1646fc`(MVP L0 294 + HLOD + 머티리얼, collision.bin 포함, 478파일 260.5 MB, dev 버킷), 코드 f031f80(walk). 이전 `20260929-b84bfa1-ec1646fc`·`20260929-c9a28d3-ec1646fc`(M03-T06). 이전 `20260928-b2d1e36-7fb58d45`(M02-T07). production 데이터 없음(첫 prod 퍼블리시 전까지 `/api/world/current` = no_build → 스모크는 경고만).

## 9. 공개(production) 절차·롤백 (M11-T06)
**전제(사람)**: ① 국토지리원 측량법 제30조 사용 승인 ✅(2026-12-22, R 8JHs 697 — ATTRIBUTION `gsi-dem`·화면·저장 사진에 표시, 03 §6.1) ② PR 병합 ③ 각 production 쓰기 직전 사용자 확인.
요금제: Cloudflare 무료로 시작(사용자 결정 2026-10-19) → 현재 Workers Paid + R2 Paid(2026-10-31 확인) — 정적 에셋 요청은 무료·무제한, Worker는 `/world/*`·`/api/*`만, 포함량 점검 `usage.yml`(§6).

| 단계 | 명령/위치 | 확인 |
|---|---|---|
| 1. production 버킷 publish(직전 빌드 = 롤백 대상 포함 2개) | `pnpm pipeline publish --build-id <이전> --env prod` → `pnpm pipeline publish --build-id <새> --env prod` | 파일 수·MB 로그, KV `BUILDS:v1` 2개 |
| 2. KV 포인터 | `pnpm pipeline current --env prod --build-id <새>` | `pnpm pipeline current --env prod`(보기) |
| 3. 코드 배포 | main 병합 → GitHub Actions `Deploy`(staging 자동 → Environment `production` 승인 = 사용자 클릭) | `/api/health` 스모크(워크플로) |
| 4. 도메인 | `apps/worker/wrangler.jsonc` top-level `"routes": [{ "pattern": "earthaimap.com", "custom_domain": true }]` → 배포가 DNS·인증서 생성. 토큰 권한이 모자라면 대시보드: Workers & Pages → tokyo-sanpo → Settings → Domains & Routes → Add → Custom domain → `earthaimap.com` | `https://earthaimap.com/api/health` |
| 4b. www → apex 301(ADR-0102, 대시보드) | ① DNS → Records → Add: `AAAA`, Name `www`, IPv6 `100::`, Proxied(주황) ② Rules → Redirect Rules → Create: 조건 `(http.host eq "www.earthaimap.com")`, URL redirect → Dynamic `concat("https://earthaimap.com", http.request.uri.path)`, 301, Preserve query string ✅. Worker 커스텀 도메인으로 붙이지 않는다(정적 에셋이 먼저 응답해 `/`가 리다이렉트되지 않음) | `curl -sSI "https://www.earthaimap.com/a?b=1"` → 301 `Location: https://earthaimap.com/a?b=1`. 2026-10-31 설정·확인 ✅(`http://www…` 도 301 한 번에 `https://earthaimap.com/…`) |
| 5. 롤백 리허설 | `pnpm pipeline current --env prod --build-id <이전>` → `/api/world/current` 반영 확인 → `<새>`로 복귀 | 반영 시간(staging 실측 4–13 s + 엣지 ≤ 30 s, 브라우저 캐시 ≤ 30 s) |
| 6. 공개 URL 스모크 | `GOLDEN_BASE_URL=https://earthaimap.com GOLDEN_WORLD=api GOLDEN_BOOT=1 pnpm golden -g "boot transfer"` + 아래 체크리스트 | 첫 표시·전송 MB·오류 0 |

**롤백(문제가 생겼을 때)**
- 데이터(월드)만: `pnpm pipeline current --env prod --build-id <직전 buildId>` — 1분 안(KV 전파 수 초 + 엣지 캐시 ≤ 30 s + 브라우저 캐시 ≤ 30 s, ADR-0103). 목록은 `pnpm pipeline current --env prod`.
- 코드(Worker): `cd apps/worker && npx wrangler deployments list` → `npx wrangler rollback <version-id>`(즉시), 또는 GitHub Actions에서 직전 커밋의 Deploy 다시 실행. 대시보드: Workers & Pages → tokyo-sanpo → Deployments → 이전 버전 Rollback.
- 도메인을 잠시 내리기: 대시보드 Domains & Routes에서 `earthaimap.com` 제거 — production workers.dev·프리뷰 주소는 꺼져 있어(ADR-0103) 그동안 접근 경로가 없다(점검 화면이 필요하면 킬 스위치 ADR-0104).

**공개 직후 사람 확인 체크리스트(공개 URL)**
1. 첫 화면: 타이틀이 뜨고 "새 산책"·"이어하기"·"설정"·"크레딧"이 눌린다(한국어/일본어/영어 전환).
2. 걷기: 새 산책 → 시부야 스크램블에서 WASD·Shift·X, V 시점 전환, 마우스 시선(클릭 = 포인터 잠금, Esc = 일시정지 — 차·사람이 멈춘다).
3. 전철: 빠른 이동(M → 하라주쿠역) → 개찰구 통과 → 계단 F → 승강장 → 열차 문 앞 F 탑승 → T 빨리감기 → 신주쿠 하차.
4. 운전: R(차 부르기) → F 탑승 → W/S/A/D·L 전조등 → 정지 후 F 하차. B(자전거)도 한 번.
5. 지도: M → 확대·이동·레이어, 발견한 곳 빠른 이동. 화면 아래 `© OpenStreetMap contributors` 표기.
6. 포토: P → 노출·조리개(첫 DOF는 2–5 s 멈출 수 있음 ⚠️) → 셔터 → PNG 저장·도감에 사진.
7. 세이브: 몇 분 걸은 뒤 새로 고침 → "이어하기"가 같은 자리, 설정 → 세이브 내보내기/가져오기.
8. 소리: 첫 클릭 뒤 거리 소리·발소리·역 차임, 설정 볼륨·음소거, 설정 "효과음 자막".
9. 크레딧: 데이터 출처(PLATEAU·국토지리원(승인번호)·OSM·e-Stat·긴자선 미수록), 맨 위 ODbL 링크(README가 열림), OSS 라이선스 전문·제3자 고지 링크.
10. 오류: 이상하면 `pnpm errors --env production --hours 1`(오류 보고 1 % 샘플).

