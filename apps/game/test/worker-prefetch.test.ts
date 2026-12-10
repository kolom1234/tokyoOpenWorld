// 워커 스크립트 선로딩(ADR-0120): 대상 URL·본문 소비·실패 무시.
import { PHYSICS_WORKER_URL } from '@sanpo/physics';
import { SIM_WORKER_URL } from '@sanpo/sim';
import { DECODE_WORKER_URL } from '@sanpo/streaming';
import { describe, expect, it } from 'vitest';
import { prefetchScripts, workerScriptUrls } from '../src/worker-prefetch.ts';

describe('worker script prefetch', () => {
  it('lists physics and decode always, sim only when the crowd runs', () => {
    expect(workerScriptUrls({ sim: true })).toEqual([PHYSICS_WORKER_URL, DECODE_WORKER_URL, SIM_WORKER_URL]);
    expect(workerScriptUrls({ sim: false })).toEqual([PHYSICS_WORKER_URL, DECODE_WORKER_URL]);
    for (const u of workerScriptUrls({ sim: true })) expect(u).toMatch(/worker/);
  });

  it('reads every body to the end so the HTTP cache holds the whole script', async () => {
    const asked: string[] = [];
    const read: string[] = [];
    const fetchFn = (u: string): Promise<Response> => {
      asked.push(u);
      const r = new Response('x');
      const ab = r.arrayBuffer.bind(r);
      r.arrayBuffer = () => {
        read.push(u);
        return ab();
      };
      return Promise.resolve(r);
    };
    await prefetchScripts(['/a.js', '/b.js'], fetchFn);
    expect(asked).toEqual(['/a.js', '/b.js']);
    expect(read).toEqual(['/a.js', '/b.js']);
  });

  it('ignores failures (the worker then fetches its own script)', async () => {
    const fetchFn = (u: string): Promise<Response> =>
      u === '/bad.js' ? Promise.reject(new Error('offline')) : Promise.resolve(new Response('x'));
    await expect(prefetchScripts(['/bad.js', '/ok.js'], fetchFn)).resolves.toBeUndefined();
  });
});
