// ADR-0124 야간 광원 풀: 켜진 광원만 `lit`에(가까운 순·월드 행렬 포함), 장면 그래프에는 광원을 달지 않는다. 클러스터 갱신은 켜진 광원이 없으면 한 번 비운 뒤 건너뛴다.
import { packCellKey } from '@sanpo/core';
import { LIGHT_KIND, LIGHT_SCHEDULE, type LightRecord } from '@sanpo/tile-format';
import ClusteredLightsNode from 'three/examples/jsm/tsl/lighting/ClusteredLightsNode.js';
import { type NodeFrame, PerspectiveCamera, PointLight, Vector3 } from 'three/webgpu';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PoolLightsNode } from '../src/internal/lighting/clustered.ts';
import { createNightLights } from '../src/internal/lighting/night-lights.ts';

const lamp = (x: number, z: number): LightRecord => ({
  kind: LIGHT_KIND.streetLamp,
  schedule: LIGHT_SCHEDULE.night,
  kelvin: 4000,
  posLocal: [x, 6, z],
  dirOct: [0, 0],
  lumen: 4000,
  range: 25,
});
const args = {
  camWF: { x: 0, y: 2, z: 0 },
  origin: { x: 100, y: 0, z: 0 },
  rebased: true,
  night: 1,
  gameMs: Date.UTC(2026, 11, 1, 12), // 21:00 JST
  dtS: 1,
  maxActive: 2,
};

describe('night light pool', () => {
  it('lists the nearest lit lights with world matrices, outside the scene graph', () => {
    const n = createNightLights(8);
    n.addCell(packCellKey(0, 0, 0), { x: 0, y: 0, z: 0 }, [lamp(60, 0), lamp(10, 0), lamp(30, 0), lamp(900, 0)]);
    n.update(args);
    expect(n.lit).toHaveLength(2); // maxActive
    const at = n.lit.map((l) => new Vector3().setFromMatrixPosition(l.matrixWorld).toArray());
    expect(at).toEqual([
      [-90, 6, 0],
      [-70, 6, 0],
    ]); // 렌더 원점 기준
    expect(n.lit.every((l) => l.intensity > 0 && l.parent === null)).toBe(true);
    let inScene = 0;
    n.root.traverse((o) => {
      if (o instanceof PointLight) inScene++;
    });
    expect(inScene).toBe(0);
    const lit = n.lit;
    n.update({ ...args, night: 0 });
    expect(lit).toHaveLength(0); // 같은 배열을 비운다(클러스터 노드가 참조를 쥔다)
    n.update(args);
    expect(lit).toHaveLength(2);
    n.setEnabled(false);
    n.update(args);
    expect(lit).toHaveLength(0);
    n.dispose();
  });
});

describe('PoolLightsNode', () => {
  afterEach(() => vi.restoreAllMocks());

  it('clears the clusters once, then skips until a light is lit or the grid changes', () => {
    const lit: PointLight[] = [];
    const node = new PoolLightsNode(16, lit);
    const self = node as unknown as {
      _compute: object | null;
      _cameraFar: { value: number };
      clusteredLights: unknown[];
    };
    let grid: object = {};
    // three 내부 메서드(d.ts에 없음)를 GPU 없이: 프로그램 = 지금 격자, 텍스처 채우기 = 그때 목록 길이만 기록.
    const proto = ClusteredLightsNode.prototype as unknown as Record<
      'updateProgram' | 'updateLightsTexture',
      (this: typeof self) => void
    >;
    vi.spyOn(proto, 'updateProgram').mockImplementation(() => {
      self._compute = grid;
    });
    const seen: number[] = [];
    vi.spyOn(proto, 'updateLightsTexture').mockImplementation(function (this: typeof self) {
      seen.push(this.clusteredLights.length);
    });
    const compute = vi.fn();
    const camera = new PerspectiveCamera(60, 1, 0.1, 5000);
    const frame = { renderer: { compute }, camera } as unknown as NodeFrame;
    node.updateBefore(frame);
    node.updateBefore(frame);
    expect(compute).toHaveBeenCalledTimes(1);
    camera.far = 9000;
    node.updateBefore(frame);
    expect(compute).toHaveBeenCalledTimes(1);
    expect(self._cameraFar.value).toBe(9000);
    lit.push(new PointLight());
    node.updateBefore(frame);
    node.updateBefore(frame);
    expect(compute).toHaveBeenCalledTimes(3); // 켜져 있으면 카메라가 움직이므로 매 프레임
    lit.length = 0;
    node.updateBefore(frame);
    node.updateBefore(frame);
    expect(compute).toHaveBeenCalledTimes(4);
    grid = {}; // 화면 크기 변경 = 새 격자
    node.updateBefore(frame);
    expect(compute).toHaveBeenCalledTimes(5);
    expect(seen).toEqual([0, 1, 1, 0, 0]);
    expect(self.clusteredLights).toEqual([]); // 풀 목록은 갱신하는 동안만 빌려준다
  });
});
