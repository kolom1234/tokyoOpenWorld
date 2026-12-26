// 켜기 절차(ADR-0127): 적재 중 prepare()가 무음 컨텍스트를 만들고, 제스처마다 unlock()이 resume()만 청한다.
import { createLogger } from '@sanpo/core';
import { describe, expect, it, vi } from 'vitest';
import { createAudio } from '../src/index.ts';

/** 무엇을 불러도 자신을 돌려주는 오디오 노드 — 그래프 연결만 흉내 낸다. */
function node(): unknown {
  const self: unknown = new Proxy(() => self, {
    get: (_t, k) => (k === 'then' ? undefined : k === Symbol.toPrimitive ? () => 0 : self),
    set: () => true,
    apply: () => self,
  });
  return self;
}

function fakeContext() {
  const waiting: (() => void)[] = [];
  const own: Record<string, unknown> = {
    sampleRate: 1000,
    currentTime: 0,
    resume: vi.fn(() => new Promise<void>((ok) => waiting.push(ok))),
    suspend: vi.fn(() => Promise.resolve()),
    close: vi.fn(() => Promise.resolve()),
    createBuffer: (_c: number, n: number) => ({ getChannelData: () => new Float32Array(n) }),
    audioWorklet: { addModule: () => new Promise(() => {}) },
  };
  const any = node() as Record<string, unknown>;
  const ctx = new Proxy(own, { get: (t, k: string) => (k in t ? t[k] : any[k]) }) as unknown as AudioContext;
  return {
    ctx,
    resume: own.resume as ReturnType<typeof vi.fn>,
    suspend: own.suspend as ReturnType<typeof vi.fn>,
    allow: () => {
      for (const f of waiting.splice(0)) f();
    },
  };
}

const make = () => {
  const f = fakeContext();
  const createContext = vi.fn(() => f.ctx);
  const fetchFn = vi.fn(() => new Promise<Response>(() => {}));
  return { ...f, createContext, fetchFn, audio: createAudio({ log: createLogger(), createContext, fetchFn }) };
};

describe('audio unlock', () => {
  it('prepares a silent context while loading; the first input only resumes it', async () => {
    const t = make();
    t.audio.prepare();
    t.audio.prepare();
    expect(t.createContext).toHaveBeenCalledTimes(1);
    expect(t.suspend).not.toHaveBeenCalled(); // 멈추면 장치를 다시 여느라 첫 소리가 늦다
    expect(t.resume).not.toHaveBeenCalled();
    expect(t.audio.state).toBe('locked');
    const done = t.audio.unlock();
    expect(t.resume).toHaveBeenCalledTimes(1); // 제스처 처리 안에서 바로(Safari)
    t.allow();
    await done;
    expect(t.audio.state).toBe('running');
    expect(t.createContext).toHaveBeenCalledTimes(1);
  });

  it('asks again on the next input when the first one was not allowed to start sound', async () => {
    const t = make();
    void t.audio.unlock(); // Esc — 허락되지 않아 끝나지 않는다
    expect(t.audio.state).toBe('locked');
    const second = t.audio.unlock();
    expect(t.resume).toHaveBeenCalledTimes(2);
    t.allow();
    await second;
    expect(t.audio.state).toBe('running');
    await t.audio.unlock();
    expect(t.resume).toHaveBeenCalledTimes(2);
  });

  it('becomes unavailable when the context cannot be created', async () => {
    const audio = createAudio({
      log: createLogger(),
      createContext: () => {
        throw new Error('no device');
      },
    });
    audio.prepare();
    expect(audio.state).toBe('unavailable');
    await audio.unlock();
    expect(audio.state).toBe('unavailable');
  });
});
