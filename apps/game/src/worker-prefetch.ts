// 워커 스크립트 선로딩(ADR-0120). Chrome은 `new Worker()` 스크립트를 최저 우선순위(VeryLow)로 요청하고, HTTP/3(Cloudflare)는 우선순위 순으로
// 보낸다 → 월드 타일(fetch = High)이 이어지는 동안 워커 스크립트가 몇 분씩 굶었다(sim 792 KB → 사람·차량 없음, physics 3.6 MB).
// 부팅 첫머리에 같은 URL을 fetch(High)로 받아 HTTP 캐시(`/assets/*` immutable)를 데워 두면 new Worker가 캐시에서 바로 뜬다.
import { PHYSICS_WORKER_URL } from '@sanpo/physics';
import { SIM_WORKER_URL } from '@sanpo/sim';
import { DECODE_WORKER_URL } from '@sanpo/streaming';

/** 이번 부팅에 뜰 워커 스크립트 — sim 워커는 군중(교통도 같은 워커)이 켜졌을 때만. */
export function workerScriptUrls(o: { sim: boolean }): string[] {
  return [PHYSICS_WORKER_URL, DECODE_WORKER_URL, ...(o.sim ? [SIM_WORKER_URL] : [])];
}

/** 본문까지 받아 캐시에 남긴다(실패는 무시 — 워커가 직접 받는다). 모두 끝나면 풀린다. */
export function prefetchScripts(
  urls: readonly string[],
  fetchFn: (u: string) => Promise<Response> = (u) => fetch(u),
): Promise<void> {
  const one = (u: string): Promise<void> =>
    fetchFn(u)
      .then((r) => r.arrayBuffer())
      .then(
        () => undefined,
        () => undefined,
      );
  return Promise.all(urls.map(one)).then(() => undefined);
}
