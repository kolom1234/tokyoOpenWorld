// 부팅 전송량(14 §2 초기 다운로드): 첫 표시 **시각까지 끝난** 요청의 실제 전송 바이트를 종류별로 — `pnpm perf`·`GOLDEN_BOOT=1` 공용.
// 첫 표시 시각은 페이지 안 MutationObserver가 잡는다: Playwright 단언은 최대 1 s 간격으로 물어봐서, 로컬 서버에서는 그 사이 끝난
// 배경 셀 수십 MB까지 셌다(2026-12-19 perf-latest 132 MB — 같은 화면이 staging에서는 30 MB). ADR-0123
import type { Page, Request } from '@playwright/test';

export type TransferKind = 'world' | 'materials' | 'assets' | 'code';
export type TransferMB = Record<TransferKind, number>;

export interface BootTransfer {
  /** 첫 표시까지(goto 시작부터, 초). */
  firstDisplayS: number;
  /** 첫 표시까지 끝난 요청의 전송량(종류별 MB, 헤더 포함). */
  toDisplay: TransferMB;
  /** 지금까지 끝난 모든 요청(첫 표시 뒤 배경 스트리밍 포함). */
  total: TransferMB;
}

const CODE_RE = /\.(?:[cm]?[jt]sx?|css|html|wasm)$/;

/** URL → 종류. 코드 = 번들·워커·스타일·문서(dev 서버의 모듈·`?import` 껍데기 포함). */
export function kindOf(url: string): TransferKind {
  const u = new URL(url);
  const p = u.pathname;
  if (/^\/(?:local-world|world|fixtures)\//.test(p)) return p.includes('/materials/') ? 'materials' : 'world';
  if (p === '/' || p.startsWith('/@') || p.startsWith('/api/') || u.searchParams.has('import')) return 'code';
  return CODE_RE.test(p) ? 'code' : 'assets';
}

export interface Finished {
  kind: TransferKind;
  bytes: number;
  /** 응답이 끝난 시각(epoch ms). */
  endMs: number;
}

/** 끝난 시각이 `untilMs` 이하인 요청의 종류별 합(MB). */
export function sumTransfer(done: readonly Finished[], untilMs = Number.POSITIVE_INFINITY): TransferMB {
  const out: TransferMB = { world: 0, materials: 0, assets: 0, code: 0 };
  for (const f of done) if (f.endMs <= untilMs) out[f.kind] += f.bytes / 1e6;
  return out;
}

export const totalMB = (t: TransferMB): number => t.world + t.materials + t.assets + t.code;

/** 첫 표시(`#app[data-rendered-cells]` ≥ 1)의 epoch ms를 전역에 적는다(페이지 안에서 실행). */
function displayProbe(): void {
  const g = globalThis as { __SANPO_FIRST_DISPLAY__?: number };
  const seen = () => /[1-9]/.test(document.querySelector('#app')?.getAttribute('data-rendered-cells') ?? '');
  const ob = new MutationObserver(() => {
    if (!seen()) return;
    g.__SANPO_FIRST_DISPLAY__ = performance.timeOrigin + performance.now();
    ob.disconnect();
  });
  ob.observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-rendered-cells'] });
}

async function finished(r: Request, seenMs: number): Promise<Finished> {
  const s = await r.sizes();
  const t = r.timing();
  // responseEnd = startTime 기준 상대 ms(모르면 -1 → 이벤트를 받은 시각).
  const endMs = t.startTime > 0 && t.responseEnd > 0 ? t.startTime + t.responseEnd : seenMs;
  // 메모리·디스크 캐시 적중(같은 워커 스크립트 여러 번)은 본문 크기가 음수로 나온다 → 전송 0.
  return { kind: kindOf(r.url()), bytes: Math.max(0, s.responseBodySize + s.responseHeadersSize), endMs };
}

/** goto 전에 부른다. 반환 함수 = 첫 표시를 기다린 뒤 전송량(`tailMs`만큼 더 기다려 `total`에 배경 스트리밍을 담는다). */
export async function watchBoot(page: Page): Promise<(tailMs?: number) => Promise<BootTransfer>> {
  const done: Finished[] = [];
  const pending: Promise<void>[] = [];
  await page.addInitScript(displayProbe);
  page.on('requestfinished', (r) => {
    // 컨텍스트를 닫은 뒤 sizes()가 거부되는 요청은 이미 센 뒤라 무시.
    pending.push(
      finished(r, Date.now()).then(
        (f) => void done.push(f),
        () => undefined,
      ),
    );
  });
  const t0 = Date.now();
  return async (tailMs = 0) => {
    const h = await page.waitForFunction(
      () => (globalThis as { __SANPO_FIRST_DISPLAY__?: number }).__SANPO_FIRST_DISPLAY__,
      null,
      { timeout: 120_000 },
    );
    const displayMs = (await h.jsonValue()) as number;
    if (tailMs > 0) await page.waitForTimeout(tailMs);
    await Promise.all([...pending]);
    return {
      firstDisplayS: (displayMs - t0) / 1000,
      toDisplay: sumTransfer(done, displayMs),
      total: sumTransfer(done),
    };
  };
}
