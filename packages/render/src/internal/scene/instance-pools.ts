// 매 프레임 다시 채우는 인스턴스 풀(군중·차량): 기하(종류 × LOD)마다 CPU 배열을 채우고 flush()가 올린다.
// 합치기(WebGPU, ADR-0124) = 배열들을 공용 인스턴스 버퍼에 빈틈없이 옮겨 속성당 업로드 1번 + 그림자 유무별 렌더 객체 1개, 아니면(WebGL2·`?batch=0`) 풀마다 메시.

import type { BufferAttribute } from 'three/webgpu';
import { InstancedBufferAttribute, InstancedBufferGeometry, type Material, Mesh } from 'three/webgpu';
import { createMultiDraw, type DrawPart, type MultiDrawMesh, mergeParts, type VertexAttributes } from './multi-draw.ts';

export interface PoolSpec {
  name: string;
  attributes: VertexAttributes;
  index: BufferAttribute;
  /** 인스턴스 용량. */
  cap: number;
  castShadow: boolean;
}

export interface InstancePool {
  readonly cap: number;
  /** 인스턴스 속성(vec4)마다 cap × 4. */
  readonly data: readonly Float32Array[];
  n: number;
}

export interface InstancePools {
  readonly meshes: readonly Mesh[];
  /** 스펙 순서. */
  readonly pools: readonly InstancePool[];
  /** 채운 수(n)대로 올리고 보이기. 반환 = 인스턴스가 있는 풀 수(= GPU 그리기 수). */
  flush(): number;
  dispose(): void;
}

export interface InstancePoolsOptions {
  name: string;
  specs: readonly PoolSpec[];
  /** 인스턴스 속성 이름(전부 vec4). */
  instanced: readonly string[];
  material: Material;
  merged: boolean;
}

const poolsOf = (o: InstancePoolsOptions): InstancePool[] =>
  o.specs.map((s) => ({ cap: s.cap, n: 0, data: o.instanced.map(() => new Float32Array(s.cap * 4)) }));

function upload(a: InstancedBufferAttribute, instances: number): void {
  a.clearUpdateRanges();
  a.addUpdateRange(0, instances * 4);
  a.needsUpdate = true;
}

function separatePools(o: InstancePoolsOptions): InstancePools {
  const pools = poolsOf(o);
  const items = o.specs.map((s, i) => {
    const geo = new InstancedBufferGeometry();
    for (const [name, a] of Object.entries(s.attributes)) geo.setAttribute(name, a);
    geo.setIndex(s.index);
    const attrs = (pools[i] as InstancePool).data.map((d) => new InstancedBufferAttribute(d, 4));
    for (const [k, name] of o.instanced.entries()) geo.setAttribute(name, attrs[k] as InstancedBufferAttribute);
    geo.instanceCount = 0;
    const mesh = new Mesh(geo, o.material);
    mesh.name = s.name;
    mesh.frustumCulled = false;
    mesh.castShadow = s.castShadow;
    mesh.receiveShadow = true;
    return { geo, mesh, attrs };
  });
  return {
    meshes: items.map((i) => i.mesh),
    pools,
    flush() {
      let drawn = 0;
      for (const [i, it] of items.entries()) {
        const n = (pools[i] as InstancePool).n;
        it.geo.instanceCount = n;
        it.mesh.visible = n > 0;
        if (n === 0) continue;
        drawn++;
        for (const a of it.attrs) upload(a, n);
      }
      return drawn;
    },
    dispose() {
      for (const it of items) it.geo.dispose();
    },
  };
}

function mergedPools(o: InstancePoolsOptions): InstancePools {
  const pools = poolsOf(o);
  const cap = o.specs.reduce((s, p) => s + p.cap, 0);
  const merged = mergeParts(o.specs);
  const attrs = o.instanced.map(() => new InstancedBufferAttribute(new Float32Array(cap * 4), 4));
  const instanced = Object.fromEntries(o.instanced.map((n, k) => [n, attrs[k] as InstancedBufferAttribute]));
  // 그림자를 드리우는 것과 아닌 것 = 렌더 객체 2개(버퍼는 전부 공유 — 그림자 패스가 가까운 LOD만 그리게).
  const drawOf = (castShadow: boolean): MultiDrawMesh =>
    createMultiDraw({
      name: `${o.name}/${castShadow ? 'near' : 'far'}`,
      material: o.material,
      merged,
      instanced,
      maxDraws: o.specs.length,
      castShadow,
      receiveShadow: true,
    });
  const [near, far] = [drawOf(true), drawOf(false)];
  return {
    meshes: [near.mesh, far.mesh],
    pools,
    flush() {
      near.begin();
      far.begin();
      let at = 0;
      let drawn = 0;
      for (const [i, p] of pools.entries()) {
        if (p.n === 0) continue;
        for (const [k, a] of attrs.entries()) a.array.set((p.data[k] as Float32Array).subarray(0, p.n * 4), at * 4);
        (o.specs[i]?.castShadow ? near : far).add(merged.parts[i] as DrawPart, p.n, at);
        at += p.n;
        drawn++;
      }
      near.end();
      far.end();
      if (at > 0) for (const a of attrs) upload(a, at);
      return drawn;
    },
    dispose() {
      near.mesh.geometry.dispose();
      far.mesh.geometry.dispose();
    },
  };
}

export const createInstancePools = (o: InstancePoolsOptions): InstancePools =>
  o.merged ? mergedPools(o) : separatePools(o);
