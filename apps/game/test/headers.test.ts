// 정적 에셋 헤더(public/_headers, docs/13 §3): 문서 응답 정책 헤더와 HSTS 중복 방지(ADR-0102), 프레이밍 금지(F06, ADR-0103).
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/** `_headers`를 경로 패턴 → (헤더 이름 소문자 → 값) 블록으로 읽는다. `! 이름` 분리 줄은 건너뛴다. */
function parseHeaders(text: string): Map<string, Map<string, string>> {
  const blocks = new Map<string, Map<string, string>>();
  let current: Map<string, string> | undefined;
  for (const line of text.split(/\r?\n/)) {
    if (line.trim() === '' || line.startsWith('#')) continue;
    if (!/^\s/.test(line)) {
      current = new Map();
      blocks.set(line.trim(), current);
      continue;
    }
    const m = /^\s+([^!:\s][^:]*):\s*(.*)$/.exec(line);
    if (m && current) current.set(m[1]?.toLowerCase() ?? '', m[2] ?? '');
  }
  return blocks;
}

const blocks = parseHeaders(readFileSync(resolve(import.meta.dirname, '../public/_headers'), 'utf8'));

describe('public/_headers', () => {
  it('sends referrer and permissions policies on every document', () => {
    const all = blocks.get('/*');
    expect(all?.get('referrer-policy')).toBe('strict-origin-when-cross-origin');
    const policy = all?.get('permissions-policy') ?? '';
    for (const off of ['camera', 'microphone', 'geolocation', 'payment']) expect(policy).toContain(`${off}=()`);
    // 게임이 쓰는 기능(게임패드·전체 화면·오디오 자동 재생)은 끄지 않는다.
    for (const used of ['gamepad', 'fullscreen', 'autoplay']) expect(policy).not.toContain(used);
  });

  it('forbids framing and locks base/form targets on documents (F06)', () => {
    const all = blocks.get('/*');
    const csp = all?.get('content-security-policy') ?? '';
    for (const d of [
      "frame-ancestors 'none'",
      "base-uri 'none'",
      "form-action 'self'",
      "script-src 'self' 'wasm-unsafe-eval'",
    ])
      expect(csp).toContain(d);
    expect(csp).not.toContain("'unsafe-eval'");
    expect(all?.get('x-frame-options')).toBe('DENY');
    // KTX2 트랜스코더 워커만 별도 CSP('unsafe-eval', ADR-0032) — 범위는 그 파일 하나.
    const ktx2 = blocks.get('/basis/ktx2-worker.js')?.get('content-security-policy') ?? '';
    expect(ktx2).toContain("'unsafe-eval'");
    const withEval = [...blocks].filter(([, h]) => /'unsafe-eval'/.test(h.get('content-security-policy') ?? ''));
    expect(withEval.map(([p]) => p)).toEqual(['/basis/ktx2-worker.js']);
  });

  it('labels binary assets with an edge-compressible type, same as world cells (ADR-0123)', () => {
    const cell = /CELL_CONTENT_TYPE = '([^']+)'/.exec(
      readFileSync(resolve(import.meta.dirname, '../../worker/src/routes/world.ts'), 'utf8'),
    )?.[1];
    expect(cell).toBeTruthy();
    for (const p of ['/assets/*.bin', '/assets/*.glb']) expect(blocks.get(p)?.get('content-type')).toBe(cell);
  });

  it('lets the prefetched KTX2 bootstrap be reused without revalidation (ADR-0120)', () => {
    // new Worker 요청은 최저 우선순위 — no-cache면 재검증이 월드 타일 뒤에서 굶는다. 해시 없는 이름이라 1시간만.
    const cc = blocks.get('/basis/ktx2-worker.js')?.get('cache-control') ?? '';
    expect(cc).toMatch(/max-age=(\d+)/);
    const maxAge = Number(/max-age=(\d+)/.exec(cc)?.[1]);
    expect(maxAge).toBeGreaterThan(0);
    expect(maxAge).toBeLessThanOrEqual(3600);
    expect(cc).not.toContain('no-cache');
  });

  it('leaves HSTS to the Cloudflare zone setting (no duplicate header)', () => {
    for (const headers of blocks.values()) expect(headers.has('strict-transport-security')).toBe(false);
  });
});
