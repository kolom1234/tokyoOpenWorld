// 부팅 전송량 분류·합산(boot-transfer.ts) — 첫 표시 뒤 끝난 요청이 초기 다운로드에 섞이지 않는다(ADR-0123).
import { describe, expect, it } from 'vitest';
import { kindOf, sumTransfer, totalMB } from './boot-transfer.ts';

describe('kindOf', () => {
  it('separates world data, materials, assets and code on deployed and dev URLs', () => {
    const at = (p: string) => kindOf(`https://example.test${p}`);
    expect(at('/world/b1/L0/0/-1.tkc')).toBe('world');
    expect(at('/world/b1/shared/materials/albedo.ktx2')).toBe('materials');
    expect(at('/local-world/shared/materials/orm.ktx2')).toBe('materials');
    expect(at('/local-world/L2/0/0.tkc')).toBe('world');
    expect(at('/assets/crowd-2omlCP2c.bin')).toBe('assets');
    expect(at('/assets/noto-sans-kr-112-wght-normal-x.woff2')).toBe('assets');
    expect(at('/assets/index-abc.js')).toBe('code');
    expect(at('/basis/basis_transcoder.wasm')).toBe('code');
    expect(at('/api/world/current?fv=1')).toBe('code');
    expect(at('/?world=local')).toBe('code');
    expect(at('/node_modules/.vite/deps/three_webgpu.js?v=1')).toBe('code');
    expect(at('/src/main.ts')).toBe('code');
    expect(at('/src/assets/trees/trees.glb?import&url')).toBe('code');
  });
});

describe('sumTransfer', () => {
  it('counts only requests that finished by the given time', () => {
    const done = [
      { kind: 'world', bytes: 20e6, endMs: 100 },
      { kind: 'code', bytes: 2e6, endMs: 50 },
      { kind: 'world', bytes: 60e6, endMs: 101 },
    ] as const;
    expect(sumTransfer(done, 100)).toEqual({ world: 20, materials: 0, assets: 0, code: 2 });
    expect(totalMB(sumTransfer(done))).toBe(82);
  });
});
