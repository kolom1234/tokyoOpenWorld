// 첫 표시 뒤 적재 순서(ADR-0121): 머티리얼·지면 분류는 군중 팩 뒤(최대 대기 시간이 지나면 함께).
import { createLogger } from '@sanpo/core';
import type { RenderService } from '@sanpo/render';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { afterCrowdPack, type LateState, loadAfterCrowd } from '../src/world-late.ts';

const log = createLogger({ level: 'error' });

function fakes() {
  const calls: string[] = [];
  const render = {
    loadMaterials: async (u: string) => void calls.push(`materials ${u}`),
    loadLandcover: async (u: string) => void calls.push(`landcover ${u}`),
    loadTrees: async () => void calls.push('trees'),
    loadSignage: async () => void calls.push('signage'),
  } as unknown as RenderService;
  const late = { materialsSettled: false, treesSettled: false, signsSettled: false } as LateState;
  return { calls, render, late };
}

describe('late asset order', () => {
  afterEach(() => vi.useRealTimers());

  it('starts materials, landcover, trees and signage only after the crowd pack settles', async () => {
    const { calls, render, late } = fakes();
    let finish!: () => void;
    const pack = new Promise<void>((r) => {
      finish = r;
    });
    const urls = { materials: '/m.json', landcover: '/lc.png' };
    loadAfterCrowd(render, urls, late, log, { trees: true }, afterCrowdPack(pack));
    await Promise.resolve();
    expect(calls).toEqual([]);
    finish();
    await vi.waitFor(() => expect(late.materialsSettled && late.treesSettled && late.signsSettled).toBe(true));
    expect(calls).toEqual(['materials /m.json', 'landcover /lc.png', 'trees', 'signage']);
  });

  it('stops waiting for a slow crowd pack after maxMs', async () => {
    vi.useFakeTimers();
    let released = false;
    void afterCrowdPack(new Promise(() => undefined), 45_000).then(() => {
      released = true;
    });
    await vi.advanceTimersByTimeAsync(44_000);
    expect(released).toBe(false);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(released).toBe(true);
  });

  it('a failed crowd pack still releases the gate; trees off settles at once', async () => {
    const { calls, render, late } = fakes();
    const pack = Promise.reject(new Error('offline')).catch(() => undefined);
    loadAfterCrowd(render, { materials: '/m.json' }, late, log, { trees: false }, afterCrowdPack(pack));
    expect(late.treesSettled).toBe(true);
    await vi.waitFor(() => expect(late.materialsSettled && late.signsSettled).toBe(true));
    expect(calls).toEqual(['materials /m.json', 'signage']);
  });
});
