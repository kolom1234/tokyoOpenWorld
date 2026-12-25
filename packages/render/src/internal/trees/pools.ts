// 나무 풀(M05-T04): Mesh + InstancedBufferGeometry(InstancedMesh 아님 — three r186은 InstancedMesh마다 노드 빌드를 따로 해서, 같은 머티리얼·속성 배치의
// 풀들이 셰이더 빌드를 공유하게). 한 풀의 수피·잎 기하가 인스턴스 속성 `_ipos`·`_iext`를 공유한다. see ADR-0052
// WebGPU는 수종 풀들을 LOD마다 묶어 렌더 객체 2개(수피·잎)로 그린다(makeTreePools merged — 풀 = 공용 인스턴스 버퍼의 구간, ADR-0124).
import type { Vec3d } from '@sanpo/core';
import {
  BufferAttribute,
  BufferGeometry,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  type Material,
  Mesh,
} from 'three/webgpu';
import { createMultiDraw, type DrawPart, mergeParts, type VertexAttributes } from '../scene/multi-draw.ts';
import { DRAW_ORDER } from '../scene/scene-graph.ts';
import { mergeUpdateRange } from '../scene/stable-prefix.ts';
import type { TreeBlock, TreeSlice } from './blocks.ts';

export interface TreePool {
  /** 이 풀만의 메시·기하(합친 풀은 비어 있다 — 메시는 묶음의 것). */
  meshes: Mesh[];
  geos: InstancedBufferGeometry[];
  ipos: InstancedBufferAttribute;
  iext: InstancedBufferAttribute;
  /** 인스턴스 버퍼 안 구간(혼자 쓰면 0부터 전부). */
  readonly base: number;
  readonly cap: number;
  /** GPU 그리기 수(수피·잎 = 2, 임포스터 = 1). */
  readonly draws: number;
  /** 그리는 인스턴스 수 — setCount로만 바꾼다. */
  readonly count: number;
  setCount(n: number): void;
}

function instanced(
  base: BufferGeometry,
  ipos: InstancedBufferAttribute,
  iext: InstancedBufferAttribute,
): InstancedBufferGeometry {
  const g = new InstancedBufferGeometry();
  for (const name of ['position', 'normal', 'uv'] as const) g.setAttribute(name, base.getAttribute(name));
  if (base.index) g.setIndex(base.index);
  g.setAttribute('_ipos', ipos);
  g.setAttribute('_iext', iext);
  g.instanceCount = 0;
  return g;
}

/** 임포스터 사각형(−1..1, uv 0..1, +Z 법선). */
export function impostorQuad(): BufferGeometry {
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(Float32Array.from([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]), 3));
  g.setAttribute('normal', new BufferAttribute(Float32Array.from([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]), 3));
  g.setAttribute('uv', new BufferAttribute(Float32Array.from([0, 0, 1, 0, 1, 1, 0, 1]), 2));
  g.setIndex([0, 1, 2, 0, 2, 3]);
  return g;
}

export function makeTreePool(
  name: string,
  cap: number,
  parts: { base: BufferGeometry; material: Material }[],
  shadow: boolean,
): TreePool {
  const ipos = new InstancedBufferAttribute(new Float32Array(cap * 4), 4);
  const iext = new InstancedBufferAttribute(new Float32Array(cap * 4), 4);
  const geos = parts.map((p) => instanced(p.base, ipos, iext));
  const meshes = parts.map((p, i) => {
    const m = new Mesh(geos[i], p.material);
    m.name = `${name}/${p.material.name}`;
    m.frustumCulled = false;
    m.matrixAutoUpdate = false;
    m.castShadow = shadow;
    // 그림자 받기도 상세 LOD만 — 간략·임포스터는 화소마다 4단 캐스케이드 표본이 숲 비용의 큰 몫(측정), 멀리선 안 보인다.
    m.receiveShadow = shadow;
    m.renderOrder = DRAW_ORDER.vegetation;
    return m;
  });
  let count = 0;
  return {
    meshes,
    geos,
    ipos,
    iext,
    base: 0,
    cap,
    draws: parts.length,
    get count() {
      return count;
    },
    setCount(n) {
      count = n;
      for (const g of geos) g.instanceCount = n;
    },
  };
}

/** 수종 하나의 풀 재료. */
export interface TreePoolSpec {
  name: string;
  bark: BufferGeometry;
  leaf: BufferGeometry;
}

const partOf = (g: BufferGeometry): { attributes: VertexAttributes; index: BufferAttribute } => ({
  attributes: {
    position: g.getAttribute('position'),
    normal: g.getAttribute('normal'),
    uv: g.getAttribute('uv'),
  } as Record<string, BufferAttribute>,
  index: g.index as BufferAttribute,
});

/** 같은 LOD의 수종 풀들. merged = 수피 메시 1개 + 잎 메시 1개가 모든 수종을 그린다(WebGPU), 아니면 수종마다 메시 2개. */
export function makeTreePools(
  name: string,
  cap: number,
  specs: readonly TreePoolSpec[],
  m: { bark: Material; leaf: Material },
  shadow: boolean,
  merged: boolean,
): { pools: TreePool[]; meshes: Mesh[] } {
  if (!merged || specs.length === 0) {
    const pools = specs.map((s) =>
      makeTreePool(
        s.name,
        cap,
        [
          { base: s.bark, material: m.bark },
          { base: s.leaf, material: m.leaf },
        ],
        shadow,
      ),
    );
    return { pools, meshes: pools.flatMap((p) => p.meshes) };
  }
  const ipos = new InstancedBufferAttribute(new Float32Array(specs.length * cap * 4), 4);
  const iext = new InstancedBufferAttribute(new Float32Array(specs.length * cap * 4), 4);
  const draws = (['bark', 'leaf'] as const).map((part) => {
    const g = mergeParts(specs.map((s) => partOf(s[part])));
    const draw = createMultiDraw({
      name: `${name}/${m[part].name}`,
      material: m[part],
      merged: g,
      instanced: { _ipos: ipos, _iext: iext },
      maxDraws: specs.length,
      castShadow: shadow,
      receiveShadow: shadow,
    });
    draw.mesh.renderOrder = DRAW_ORDER.vegetation;
    return { draw, parts: g.parts };
  });
  const counts = specs.map(() => 0);
  const redraw = (): void => {
    for (const { draw, parts } of draws) {
      draw.begin();
      for (const [i, n] of counts.entries()) draw.add(parts[i] as DrawPart, n, i * cap);
      draw.end();
    }
  };
  const pools = specs.map(
    (_, i): TreePool => ({
      meshes: [],
      geos: [],
      ipos,
      iext,
      base: i * cap,
      cap,
      draws: 2,
      get count() {
        return counts[i] as number;
      },
      setCount(n) {
        counts[i] = n;
        redraw();
      },
    }),
  );
  return { pools, meshes: draws.map((d) => d.draw.mesh) };
}

/** 조각들을 풀에 복사(셀 원점 − 렌더 원점). 반환 = 잘린 수. from = 지난 채움과 같은 앞 조각 수 — 그 뒤만 쓰고 올린다(stablePartPrefix). */
export function writeTreePool(
  p: TreePool,
  parts: readonly { s: TreeSlice; b: TreeBlock }[],
  origin: Readonly<Vec3d>,
  from = 0,
): number {
  const { cap, base } = p;
  const ipos = p.ipos.array as Float32Array;
  const iext = p.iext.array as Float32Array;
  let at = 0;
  let start = 0;
  let dropped = 0;
  for (let i = 0; i < parts.length; i++) {
    const { s, b } = parts[i] as { s: TreeSlice; b: TreeBlock };
    const n = Math.min(s.n, cap - at);
    dropped += s.n - n;
    if (n <= 0) continue;
    if (i < from) {
      at += n;
      start = at;
      continue;
    }
    ipos.set(s.ipos.subarray(0, n * 4), (base + at) * 4);
    iext.set(s.iext.subarray(0, n * 4), (base + at) * 4);
    const [dx, dy, dz] = [b.origin.x - origin.x, b.origin.y - origin.y, b.origin.z - origin.z];
    for (let k = base + at; k < base + at + n; k++) {
      ipos[k * 4] = (ipos[k * 4] as number) + dx;
      ipos[k * 4 + 1] = (ipos[k * 4 + 1] as number) + dy;
      ipos[k * 4 + 2] = (ipos[k * 4 + 2] as number) + dz;
    }
    at += n;
  }
  p.setCount(at);
  for (const a of [p.ipos, p.iext]) {
    if (at <= start) continue;
    // 대기 범위와 합친다(아직 안 올라간 지난 채움 범위 보존 — 숨김·로딩 중 두 번 채우면 앞 범위가 사라져 나무가 빠졌다).
    mergeUpdateRange(a, (base + start) * 4, (at - start) * 4, [base * 4, (base + cap) * 4]);
    a.needsUpdate = true;
  }
  return dropped;
}
