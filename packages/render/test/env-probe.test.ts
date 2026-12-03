// 환경 프로브(ADR-0115): takram 하늘 노드를 지평선 아래 지면 휘도로 감싸고, 지면 직사광 배율이 5 % 이상 바뀔 때만 큐브맵을 다시 굽는다.
import type { AtmosphereLight } from '@takram/three-atmosphere/webgpu';
import { SkyNode } from '@takram/three-atmosphere/webgpu';
import { Scene } from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import { attachEnvProbe } from '../src/internal/lighting/env-probe.ts';

interface EnvLike {
  skyNode: unknown;
  version: number;
}

function setup() {
  const scene = new Scene();
  const light = { indirect: { value: true } } as unknown as AtmosphereLight;
  const probe = attachEnvProbe(scene, light, 8);
  const env = scene.environmentNode as unknown as EnvLike;
  return { scene, light, probe, env };
}

describe('env probe ground fill (ADR-0115)', () => {
  it('wraps the takram sky node and turns off the light indirect term', () => {
    const { light, env } = setup();
    expect(env).not.toBeNull();
    expect(env.skyNode).not.toBeInstanceOf(SkyNode);
    expect((light as unknown as { indirect: { value: boolean } }).indirect.value).toBe(false);
  });

  it('re-bakes only when the ground direct factor moves by 5 % or more', () => {
    const { probe, env } = setup();
    const v0 = env.version;
    probe.setGroundDirect(0.97);
    expect(env.version).toBe(v0);
    probe.setGroundDirect(0.9);
    expect(env.version).toBe(v0 + 1);
    probe.setGroundDirect(0.88);
    expect(env.version).toBe(v0 + 1);
  });

  it('restores the scene and light on dispose', () => {
    const { scene, light, probe } = setup();
    probe.dispose();
    expect(scene.environmentNode).toBeNull();
    expect((light as unknown as { indirect: { value: boolean } }).indirect.value).toBe(true);
  });
});
