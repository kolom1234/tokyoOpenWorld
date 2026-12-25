// 배치 조각 컬링(ADR-0125): 보이는 삼각형을 빠뜨리지 않는다(무작위 카메라), 셀 앞→뒤, 이어진 조각 병합, HLOD 자식 페이드로 고르기, 그림자 패스 목록 분리.
import { createRng, hash32 } from '@sanpo/core';
import {
  type BatchedMesh,
  type Camera,
  type DataTexture,
  Frustum,
  Group,
  Matrix4,
  PerspectiveCamera,
  Vector3,
  Vector4,
  WebGPUCoordinateSystem,
} from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import { createMaterialLibrary } from '../src/internal/materials/library.ts';
import { createMaterialRegistry } from '../src/internal/materials/registry.ts';
import { type BatchKind, batchKinds, createCellBatches } from '../src/internal/scene/cell-batch.ts';
import { buildGeometry } from '../src/internal/scene/cell-node.ts';
import type { LayerRoot } from '../src/internal/scene/scene-graph.ts';
import { createEnvUniforms } from '../src/internal/weather/wetness.ts';

const O = { x: 0, y: 0, z: 0 };

/** 4×4 칸(64 m)마다 삼각형 하나, 조각 = 칸(행 우선 순서). `child`면 칸 번호 = 자식 번호. */
function tiled(materialId: string, child = false, clustered = true) {
  const pos: number[] = [];
  const ch: number[] = [];
  const boxes: number[] = [];
  for (let i = 0; i < 16; i++) {
    const x = (i % 4) * 64;
    const z = Math.floor(i / 4) * 64;
    pos.push(x + 8, 0, z + 8, x + 8, 4, z + 56, x + 56, 2, z + 8);
    ch.push(i, i, i);
    boxes.push(x + 8, 0, z + 8, x + 56, 4, z + 56);
  }
  const n = 48;
  return {
    materialId,
    attributes: {
      POSITION: { array: Float32Array.from(pos), itemSize: 3, normalized: false },
      NORMAL: { array: new Int8Array(n * 3).map((_, i) => (i % 3 === 1 ? 127 : 0)), itemSize: 3, normalized: true },
      _SURF: { array: new Uint8Array(n), itemSize: 1, normalized: false },
      ...(child ? { _CHILD: { array: Uint8Array.from(ch), itemSize: 1, normalized: false } } : {}),
    },
    index: Uint32Array.from({ length: n }, (_, i) => i),
    boundsLocal: { min: [8, 0, 8] as [number, number, number], max: [248, 4, 248] as [number, number, number] },
    ...(clustered
      ? {
          clusters: {
            ranges: Uint32Array.from({ length: 32 }, (_, i) => (i % 2 ? 3 : (i / 2) * 3)),
            boxes: Float32Array.from(boxes),
            ...(child ? { child: Uint8Array.from({ length: 16 }, (_, i) => i) } : {}),
          },
        }
      : {}),
  };
}

function setup() {
  const reg = createMaterialRegistry(createMaterialLibrary('/basis/'), createEnvUniforms());
  const roots = Object.fromEntries(
    ['terrain', 'road', 'building', 'override', 'prop', 'vegetation', 'dynamic', 'light'].map((k) => [k, new Group()]),
  ) as Record<LayerRoot, Group>;
  const size = { instances: 8, vertices: 4096, indices: 4096 };
  return createCellBatches(batchKinds(reg, roots).map((k): BatchKind => ({ ...k, size })));
}

function camera(eye: Vector3, at: Vector3, fov = 60, far = 5000): PerspectiveCamera {
  const c = new PerspectiveCamera(fov, 16 / 9, 0.1, far);
  c.coordinateSystem = WebGPUCoordinateSystem;
  c.position.copy(eye);
  c.lookAt(at);
  c.updateMatrixWorld(true);
  c.updateProjectionMatrix();
  return c;
}

interface Draws {
  _multiDrawStarts: Int32Array;
  _multiDrawCounts: Int32Array;
  _multiDrawCount: number;
  _multiDrawBytesPerElement: number;
  _indirectTexture: DataTexture;
}
/** 그리기 목록 = [인스턴스, 색인 시작, 개수][]. */
function drawsOf(m: BatchedMesh): [number, number, number][] {
  const d = m as unknown as Draws;
  const ids = d._indirectTexture.image.data as Uint32Array;
  return Array.from({ length: d._multiDrawCount }, (_, i) => [
    ids[i] as number,
    (d._multiDrawStarts[i] as number) / d._multiDrawBytesPerElement,
    d._multiDrawCounts[i] as number,
  ]);
}
const render = (m: BatchedMesh, c: Camera): [number, number, number][] => {
  m.updateMatrixWorld(true);
  m.onBeforeRender(null as never, null as never, c, null as never, null as never, null as never);
  return drawsOf(m);
};
const total = (d: readonly (readonly [number, number, number])[]) => d.reduce((a, [, , n]) => a + n, 0);

describe('batch culling', () => {
  it('never drops a triangle that touches the frustum, and drops most of what is outside', () => {
    const batches = setup();
    const at = [0, 1, 2, 3].map((i) => ({ x: (i % 2) * 256 - 256, y: 0, z: Math.floor(i / 2) * 256 - 256 }));
    const hs = at.map((o) => batches.add('l0-ground', buildGeometry(tiled('terrain_ground')), o, O));
    const page = hs[0]?.page as unknown as BatchedMesh;
    const rng = createRng(hash32(125, 1));
    const frustum = new Frustum();
    const m = new Matrix4();
    const pos = tiled('terrain_ground').attributes.POSITION.array;
    let drawn = 0;
    for (let k = 0; k < 200; k++) {
      const eye = new Vector3(rng.next() * 512 - 256, 1 + rng.next() * 80, rng.next() * 512 - 256);
      const c = camera(eye, new Vector3(rng.next() * 512 - 256, rng.next() * 20, rng.next() * 512 - 256), 50, 400);
      const d = render(page, c);
      drawn += total(d);
      m.multiplyMatrices(c.projectionMatrix, c.matrixWorldInverse);
      frustum.setFromProjectionMatrix(m, c.coordinateSystem);
      hs.forEach((h, i) => {
        const o = at[i] as (typeof at)[number];
        for (let t = 0; t < 16; t++) {
          const inside = [0, 1, 2].some((v) => {
            const p = t * 9 + v * 3;
            return frustum.containsPoint(
              new Vector3((pos[p] as number) + o.x, (pos[p + 1] as number) + o.y, (pos[p + 2] as number) + o.z),
            );
          });
          if (!inside) continue;
          const start = i * 64 + t * 3; // 색인은 셀마다 64 맞춤
          expect(d.some(([id, s, n]) => id === h?.instanceId && s <= start && start + 3 <= s + n)).toBe(true);
        }
      });
    }
    expect(drawn / (200 * 4 * 48)).toBeLessThan(0.5);
  });

  it('draws near cells first and merges contiguous clusters into one draw', () => {
    const batches = setup();
    const far = batches.add('l0-ground', buildGeometry(tiled('terrain_ground')), { x: -128, y: 0, z: -900 }, O);
    const near = batches.add('l0-ground', buildGeometry(tiled('terrain_ground')), { x: -128, y: 0, z: -500 }, O);
    if (!far || !near) throw new Error('unreachable');
    const page = near.page as unknown as BatchedMesh;
    expect(render(page, camera(new Vector3(0, 100, 0), new Vector3(0, 0, -600), 90))).toEqual([
      [near.instanceId, 64, 48],
      [far.instanceId, 0, 48],
    ]);
    // 셀 안에서 서쪽(−X)을 볼 때: 서쪽 조각만(행마다 이어진 조각끼리 한 번).
    const side = render(page, camera(new Vector3(-20, 10, -372), new Vector3(-400, 0, -372), 40));
    expect(side.every(([id]) => id === near.instanceId)).toBe(true);
    expect(total(side)).toBeGreaterThan(0);
    expect(total(side)).toBeLessThan(48);
    expect(side.length).toBeLessThan(total(side) / 3); // 조각 수보다 적은 그리기
    batches.remove(near);
    expect(render(page, camera(new Vector3(0, 100, 0), new Vector3(0, 0, -600), 90))).toEqual([
      [far.instanceId, 0, 48],
    ]);
  });

  it('draws whole cells when a primitive has no clusters', () => {
    const batches = setup();
    const h = batches.add(
      'l0-ground',
      buildGeometry(tiled('terrain_ground', false, false)),
      { x: 0, y: 0, z: -300 },
      O,
    );
    const page = h?.page as unknown as BatchedMesh;
    expect(render(page, camera(new Vector3(0, 10, 0), new Vector3(0, 0, -100)))).toEqual([[0, 0, 48]]);
    expect(render(page, camera(new Vector3(0, 10, 0), new Vector3(0, 0, 100)))).toEqual([]);
  });

  it('splits a fading HLOD cell: opaque page = fully shown children, dither twin = fading ones, hidden ones nowhere', () => {
    const batches = setup();
    const o = { x: -128, y: 0, z: -400 };
    const h = batches.add('hlod-ground', buildGeometry(tiled('terrain_ground', true)), o, O);
    const w = batches.add('hlod-ground', buildGeometry(tiled('terrain_ground', true, false)), o, O); // 조각 없는 셀
    const twin = h?.page.twin;
    if (!h || !w || !twin) throw new Error('unreachable');
    const fades = [new Vector4(0, 0, 1, 0.5), ...[1, 1, 1].map(() => new Vector4(1, 1, 1, 1))];
    h.userData.hlodFade = fades;
    w.userData.hlodFade = fades;
    batches.setAlt(h, true);
    batches.setAlt(w, true);
    batches.sync();
    const c = camera(new Vector3(0, 100, 0), new Vector3(0, 0, -400), 90);
    const page = h.page as unknown as BatchedMesh;
    expect(render(page, c)).toEqual([
      [h.instanceId, 6, 3], // 자식 2
      [h.instanceId, 12, 36], // 자식 4..15
    ]);
    // 자식을 모르는 셀은 통째로 디더가 그린다.
    expect(render(twin as unknown as BatchedMesh, c)).toEqual([
      [h.instanceId, 9, 3],
      [w.instanceId, 64, 48],
    ]);
    (fades[0] as Vector4).w = 1;
    batches.setAlt(h, false);
    batches.setAlt(w, false);
    batches.sync();
    expect(render(page, c)).toEqual([
      [h.instanceId, 6, 42],
      [w.instanceId, 64, 48],
    ]);
    expect(twin.visible).toBe(false);
  });

  it('keeps the scene draw list when a shadow pass runs in the middle of the scene pass', () => {
    const batches = setup();
    const h = batches.add('l0-facade', buildGeometry(tiled('facade_default')), { x: 0, y: 0, z: -300 }, O);
    const page = h?.page as unknown as BatchedMesh;
    const main = render(page, camera(new Vector3(100, 10, 0), new Vector3(100, 0, -100), 20));
    const tex = (page as unknown as Draws)._indirectTexture;
    page.onBeforeShadow(
      null as never,
      null as never,
      null as never,
      null as never,
      null as never,
      null as never,
      null as never,
    );
    expect(render(page, camera(new Vector3(0, 10, 0), new Vector3(0, 0, 100)))).toEqual([]);
    expect((page as unknown as Draws)._indirectTexture).not.toBe(tex);
    page.onAfterShadow(
      null as never,
      null as never,
      null as never,
      null as never,
      null as never,
      null as never,
      null as never,
    );
    expect((page as unknown as Draws)._indirectTexture).toBe(tex);
    expect(drawsOf(page)).toEqual(main);
  });
});
