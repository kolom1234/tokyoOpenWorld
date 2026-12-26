// 그림자 파이프라인 비동기 생성(ADR-0129): 켜기 전에는 동기(three 패치의 목록이 없음), 켠 뒤에는 만들기 시작한 것이 끝나면 그림자를 다시 그리게 알린다.
import type { WebGPURenderer } from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import { createAsyncShadows } from '../src/internal/renderer/async-shadows.ts';

describe('async shadow pipelines', () => {
  it('stays synchronous until enabled, then redraws the shadow maps once the new pipelines are ready', async () => {
    const pipelines: { shadowPromises?: Promise<unknown>[] | null } = {};
    let redraws = 0;
    const s = createAsyncShadows({ _pipelines: pipelines } as unknown as WebGPURenderer, () => redraws++);
    s.afterFrame();
    expect(pipelines.shadowPromises).toBeUndefined();
    s.enable();
    s.afterFrame();
    await Promise.resolve();
    expect(redraws).toBe(0);
    const { promise, resolve } = Promise.withResolvers<void>();
    pipelines.shadowPromises?.push(promise, Promise.resolve());
    s.afterFrame();
    expect(pipelines.shadowPromises).toEqual([]);
    await Promise.resolve();
    expect(redraws).toBe(0);
    resolve();
    await new Promise((r) => setTimeout(r));
    expect(redraws).toBe(1);
  });
});
