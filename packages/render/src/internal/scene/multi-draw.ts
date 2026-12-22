// 합친 그리기(ADR-0124): 같은 머티리얼·속성 형식의 기하 여러 개를 버퍼 하나로 이어 붙이고, 렌더 객체 하나가 구간마다 drawIndexed를 낸다
// (three 패치 `sanpoDraws` — WebGPU 전용). GPU 그리기 수는 같고, three의 객체당 CPU 일(≈ 45 µs: 바인딩·노드 갱신·캐시 키)만 한 번으로 준다.
import {
  BufferAttribute,
  type InstancedBufferAttribute,
  InstancedBufferGeometry,
  type Material,
  Mesh,
  Sphere,
  type TypedArray,
  Vector3,
} from 'three/webgpu';

export type VertexAttributes = Readonly<Record<string, BufferAttribute>>;

/** 합친 버퍼 안의 기하 하나. */
export interface DrawPart {
  firstIndex: number;
  indexCount: number;
  baseVertex: number;
}

export interface MergedParts {
  attributes: Record<string, BufferAttribute>;
  index: BufferAttribute;
  /** 넣은 순서. */
  parts: DrawPart[];
}

function concat(list: readonly TypedArray[]): TypedArray {
  const first = list[0] as TypedArray;
  const Ctor = first.constructor as new (n: number) => TypedArray;
  const out = new Ctor(list.reduce((s, a) => s + a.length, 0));
  let at = 0;
  for (const a of list) {
    if (a.constructor !== first.constructor) throw new Error('multi-draw: attribute array types differ');
    out.set(a, at);
    at += a.length;
  }
  return out;
}

function mergeAttribute(name: string, list: readonly VertexAttributes[]): BufferAttribute {
  const src = list.map((a) => {
    const v = a[name];
    if (!v) throw new Error(`multi-draw: missing attribute ${name}`);
    return v;
  });
  const f = src[0] as BufferAttribute;
  if (src.some((a) => a.itemSize !== f.itemSize || a.normalized !== f.normalized))
    throw new Error(`multi-draw: attribute layout differs (${name})`);
  return new BufferAttribute(concat(src.map((a) => a.array as TypedArray)), f.itemSize, f.normalized);
}

/**
 * 기하들을 이어 붙인다. 색인 값은 그대로 두고 baseVertex로 민다(하나라도 Uint32면 전부 Uint32).
 * 같은 `attributes` 객체를 쓰는 기하(LOD가 정점을 공유)는 정점을 한 번만 넣는다.
 */
export function mergeParts(geos: readonly { attributes: VertexAttributes; index: BufferAttribute }[]): MergedParts {
  const uniq = [...new Set(geos.map((g) => g.attributes))];
  const base = new Map<VertexAttributes, number>();
  let vertices = 0;
  for (const a of uniq) {
    base.set(a, vertices);
    vertices += a.position?.count ?? 0;
  }
  const names = Object.keys(uniq[0] ?? {});
  const attributes = Object.fromEntries(names.map((n) => [n, mergeAttribute(n, uniq)]));
  const wide = geos.some((g) => g.index.array instanceof Uint32Array);
  const total = geos.reduce((s, g) => s + g.index.count, 0);
  const index = wide ? new Uint32Array(total) : new Uint16Array(total);
  let at = 0;
  const parts = geos.map((g) => {
    index.set(g.index.array, at);
    const p = { firstIndex: at, indexCount: g.index.count, baseVertex: base.get(g.attributes) ?? 0 };
    at += g.index.count;
    return p;
  });
  return { attributes, index: new BufferAttribute(index, 1), parts };
}

/** 구간 하나 = drawIndexed 인자 5개(색인 수, 인스턴스 수, 첫 색인, 정점 시작, 첫 인스턴스). */
const STRIDE = 5;

/** three 패치가 읽는 필드(ADR-0124). */
interface MultiDrawObject {
  sanpoDraws: Uint32Array;
  sanpoDrawCount: number;
}

export interface MultiDrawMesh {
  readonly mesh: Mesh;
  /** 그릴 구간을 새로 정한다: begin → add… → end. */
  begin(): void;
  add(part: DrawPart, instances: number, firstInstance: number): void;
  end(): void;
}

export interface MultiDrawOptions {
  name: string;
  material: Material;
  merged: Pick<MergedParts, 'attributes' | 'index'>;
  /** 인스턴스 속성(여러 메시가 같은 객체를 함께 쓸 수 있다). */
  instanced: Readonly<Record<string, InstancedBufferAttribute>>;
  maxDraws: number;
  castShadow: boolean;
  receiveShadow: boolean;
}

export function createMultiDraw(o: MultiDrawOptions): MultiDrawMesh {
  const geo = new InstancedBufferGeometry();
  for (const [n, a] of Object.entries(o.merged.attributes)) geo.setAttribute(n, a);
  for (const [n, a] of Object.entries(o.instanced)) geo.setAttribute(n, a);
  geo.setIndex(o.merged.index);
  geo.instanceCount = 0;
  // 렌더 목록 정렬용 중심(배열을 훑지 않게) — 위치는 인스턴스가 정하고 컬링은 하지 않는다.
  geo.boundingSphere = new Sphere(new Vector3(), 1);
  const mesh = new Mesh(geo, o.material);
  mesh.name = o.name;
  mesh.frustumCulled = false;
  mesh.matrixAutoUpdate = false;
  mesh.castShadow = o.castShadow;
  mesh.receiveShadow = o.receiveShadow;
  mesh.visible = false;
  const d = mesh as unknown as MultiDrawObject;
  d.sanpoDraws = new Uint32Array(o.maxDraws * STRIDE);
  d.sanpoDrawCount = 0;
  let total = 0;
  return {
    mesh,
    begin() {
      d.sanpoDrawCount = 0;
      total = 0;
    },
    add(p, instances, firstInstance) {
      if (instances <= 0) return;
      d.sanpoDraws.set(
        [p.indexCount, instances, p.firstIndex, p.baseVertex, firstInstance],
        d.sanpoDrawCount++ * STRIDE,
      );
      total += instances;
    },
    end() {
      geo.instanceCount = total;
      mesh.visible = total > 0;
    },
  };
}
