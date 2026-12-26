// 셰이더 키가 흔들리지 않는지(ADR-0126·0127) — 키가 바뀌면 렌더 객체를 전부 다시 만들어 수 초 멈춘다.
import { attributeArray, float } from 'three/tsl';
import { describe, expect, it } from 'vitest';
import { CLUSTER_GRID, PoolLightsNode } from '../src/internal/lighting/clustered.ts';
import { createNightLights } from '../src/internal/lighting/night-lights.ts';

describe('shader key stability', () => {
  it('keeps the night fill light in the scene by day (intensity 0, never hidden)', () => {
    const n = createNightLights(4);
    const at = (night: number) => {
      const o = { x: 0, y: 0, z: 0 };
      n.update({ night, gameMs: 0, dtS: 1, camWF: { x: 0, y: 20, z: 0 }, origin: o, maxActive: 4, rebased: false });
      return { visible: n.fill.visible, intensity: n.fill.intensity };
    };
    expect(at(0)).toEqual({ visible: true, intensity: 0 });
    expect(at(1).visible).toBe(true);
    expect(at(1).intensity).toBeGreaterThan(0);
    expect(at(0)).toEqual({ visible: true, intensity: 0 });
    n.dispose();
  });

  it('does not let the cleared-cluster marker into the lights cache key', () => {
    const node = new PoolLightsNode(4, []);
    const key = node.getCacheKey(true);
    (node as unknown as { _clearedFor: object | null })._clearedFor = float(1);
    expect(node.getCacheKey(true)).toBe(key);
  });

  it('builds the light grid once — a window resize must not rebuild every material', () => {
    const node = new PoolLightsNode(4, []);
    const self = node as unknown as { _compute: object | null; _gridDimensions: { value: { x: number; y: number } } };
    node.updateProgram();
    const compute = self._compute;
    const key = node.getCacheKey(true);
    expect(compute).not.toBeNull();
    expect(self._gridDimensions.value).toMatchObject(CLUSTER_GRID);
    node.updateProgram(); // 창 크기가 바뀐 다음 프레임 — 그리기 버퍼 크기를 보지 않는다
    expect(self._compute).toBe(compute);
    expect(node.getCacheKey(true)).toBe(key);
  });

  it('gives storage arrays a numeric element count (three patch)', () => {
    const node = attributeArray(new Int32Array(32), 'ivec4') as unknown as { bufferCount: unknown };
    expect(node.bufferCount).toBe(8);
  });
});
