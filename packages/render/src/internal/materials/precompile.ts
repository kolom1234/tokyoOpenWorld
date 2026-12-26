// 셰이더 선컴파일(06 §6): 고정 머티리얼 ID별 기본·HLOD 변형을 작은 더미 메시로 장면 밖에서 `compileAsync`(조명·환경은 장면 것) → 스트리밍 중 첫 사용 끊김 제거.
// 더미 정점 속성은 실제 셀과 같은 이름·형식이어야 같은 파이프라인이 캐시된다(dummyGeometry).
import type { Logger } from '@sanpo/core';
import {
  type BufferGeometry,
  type Camera,
  Group,
  type Material,
  Mesh,
  type Object3D,
  type Scene,
  type WebGPURenderer,
} from 'three/webgpu';
import { BATCH_MATERIAL, type CellBatches, isHlodKind } from '../scene/cell-batch.ts';
import { buildGeometry } from '../scene/cell-node.ts';
import { releaseRenderObjects } from '../scene/release.ts';
import { createHlodFades } from './hlod.ts';
import { HLOD_MATERIAL_IDS, type MaterialRegistry, PRECOMPILE_IDS } from './registry.ts';

type RawAttr = readonly [
  ctor: Int8ArrayConstructor | Uint8ArrayConstructor | Uint16ArrayConstructor | Float32ArrayConstructor,
  itemSize: number,
  normalized: boolean,
];

/**
 * 디코더 출력 형식(DecodedMesh 규약 — POSITION은 셀 로컬 float32, 양자화는 디코더가 해제, ADR-0020)의 glTF 속성.
 * three 파이프라인 캐시 키(RenderObject.getGeometryCacheKey)는 이름·성분 수·정규화만 보고 **배열 타입은 보지 않는데**,
 * 정점 버퍼 형식(바이트 폭)은 파이프라인에 고정된다 → 더미 형식이 실제와 다르면 실제 셀이 더미용 파이프라인으로 그려져
 * 위치가 깨진다(HLOD 지형이 통째로 사라졌던 원인 — M12, u16 위치 더미).
 */
const BASE_ATTRS: Readonly<Record<string, RawAttr>> = {
  POSITION: [Float32Array, 3, false],
  NORMAL: [Int8Array, 3, true],
};
const L0_ATTRS: Readonly<Record<string, Readonly<Record<string, RawAttr>>>> = {
  terrain_ground: { _SURF: [Uint8Array, 1, false], _SKY: [Uint8Array, 1, false] },
  facade_default: {
    TEXCOORD_0: [Float32Array, 2, false],
    TEXCOORD_1: [Float32Array, 2, false],
    _BLDG: [Uint16Array, 1, false],
    _FACADE: [Uint8Array, 4, true],
    _SKY: [Uint8Array, 1, false],
  },
  road_marking: { _PAINT: [Uint8Array, 1, false] },
  power_wire: { _OFF: [Int8Array, 3, true] },
  landmark: { TEXCOORD_0: [Float32Array, 2, false], _LMAT: [Uint8Array, 1, false] },
};
const HLOD_ATTRS: Readonly<Record<string, Readonly<Record<string, RawAttr>>>> = {
  terrain_ground: { _SURF: [Uint8Array, 1, false], _CHILD: [Uint8Array, 1, false] },
  facade_default: {
    TEXCOORD_0: [Float32Array, 2, false],
    _FACADE: [Uint8Array, 4, true],
    _CHILD: [Uint8Array, 1, false],
  },
};
const TRIANGLE = [0, 0, 0, 1, 0, 0, 0, 0, 1];

/** 실제 셀과 같은 속성 형식: 디코더 규약 형식의 더미 프리미티브를 셀과 **같은 변환**(cell-node buildGeometry — 1성분 정수 → f32 등)으로. */
export function dummyGeometry(id: string, hlod: boolean): BufferGeometry {
  const spec = { ...BASE_ATTRS, ...(hlod ? HLOD_ATTRS[id] : L0_ATTRS[id]) };
  const attributes = Object.fromEntries(
    Object.entries(spec).map(([name, [Ctor, itemSize, normalized]]) => {
      const array = new Ctor(3 * itemSize);
      if (name === 'POSITION') array.set(TRIANGLE);
      if (name === 'NORMAL') array.set([0, 127, 0, 0, 127, 0, 0, 127, 0]);
      return [name, { array, itemSize, normalized }];
    }),
  );
  // 셀 메시는 색인이 있다 — 파이프라인 캐시 키에 `index`가 들어간다(ADR-0086).
  return buildGeometry({
    materialId: id,
    attributes,
    index: new Uint16Array([0, 1, 2]),
    boundsLocal: { min: [0, 0, 0], max: [1, 1, 1] },
  });
}

/** 실제 셀 메시와 같은 캐시 키: L0는 그림자를 받고(receiveShadow — 셰이더가 다르다), HLOD는 받지 않는다(cell-node). */
function dummyMesh(g: BufferGeometry, material: Material, hlod: boolean): Mesh {
  const m = new Mesh(g, material);
  if (hlod) m.userData.hlodFade = createHlodFades();
  m.receiveShadow = !hlod;
  m.frustumCulled = false;
  return m;
}

/**
 * 첫 표시 전(ADR-0086): L0 셀 머티리얼 기본 변형(+ 파사드 깊이 프리패스)을 더미 메시 한 묶음으로 — 스폰 셀이 내려받아지는 동안 GPU가 병렬로 만든다
 * (셀이 오면 compileStaged는 캐시만). 장면 밖 묶음(일반 프레임이 동기로 그리지 않게, compileDetached와 같은 이유).
 * 배치 종류(ADR-0122)는 빈 페이지로 — 노드 빌드는 같은 종류 페이지끼리 공유(Amendment 2)지만 이 페이지를 버리면 캐시에서 빠져 첫 실제 페이지가 한 번 더 만든다. GPU 파이프라인(같은 WGSL)은 캐시된다.
 */
export async function precompileBase(
  renderer: WebGPURenderer,
  scene: Scene,
  camera: Camera,
  materials: MaterialRegistry,
  batches?: CellBatches,
): Promise<void> {
  const holder = new Group();
  const geos = PRECOMPILE_IDS.map((id) => dummyGeometry(id, false));
  const pages = (batches?.kinds ?? []).map((k) =>
    batches?.createDetachedPage(k, dummyGeometry(BATCH_MATERIAL[k], isHlodKind(k))),
  );
  for (const p of pages) if (p) holder.add(...(p.twin ? [p, p.twin] : [p]));
  for (const [i, id] of PRECOMPILE_IDS.entries()) {
    const g = geos[i] as BufferGeometry;
    holder.add(dummyMesh(g, materials.get(id), false));
    if (id === 'facade_default') {
      const p = dummyMesh(g, materials.prepass(), false);
      p.receiveShadow = false;
      holder.add(p);
    }
  }
  holder.updateMatrixWorld(true);
  try {
    await renderer.compileAsync(holder, camera, scene);
  } finally {
    for (const g of geos) g.dispose();
    for (const p of pages) {
      if (!p) continue;
      releaseRenderObjects(p);
      if (p.twin) releaseRenderObjects(p.twin);
      p.dispose();
    }
  }
}

/** 다음 프레임까지 양보(브라우저 = rAF — GPU 프로세스가 프레임을 내보낼 틈, 그 밖 = 매크로태스크). */
export function yieldFrame(): Promise<void> {
  return new Promise((r) => {
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => r());
    else setTimeout(r, 0);
  });
}

/**
 * 늦게 붙는 인스턴스 레이어(간판·나무·군중·차량) 선컴파일: priming(보이지 않던 풀을 1개씩 보이게) 동안 레이어 루트를 장면에서 떼어 둔다 —
 * 붙여 둔 채면 compileAsync를 기다리는 사이 일반 프레임이 그 풀을 그리며 파이프라인을 **동기**로 만들어 1.8–2.3 s 멈춤이 났다(M07 사전 ①-3).
 * 조명·환경은 targetScene(장면)으로 같은 캐시 키. 반환 전 원래 부모에 다시 붙인다.
 */
export async function compileDetached(
  renderer: WebGPURenderer,
  root: Object3D,
  camera: Camera,
  scene: Scene,
  prime: () => () => void,
): Promise<void> {
  const parent = root.parent;
  root.removeFromParent();
  const restore = prime();
  try {
    root.updateMatrixWorld(true);
    await renderer.compileAsync(root, camera, scene);
  } finally {
    restore();
    parent?.add(root);
  }
}

/**
 * 머티리얼 ID마다 묶음(기본 + HLOD 불투명·페이드 + 파사드 프리패스)으로 `compileAsync` → 진행 보고 → 한 프레임 양보.
 * 한 번에 전부 컴파일하면 GPU 프로세스가 파이프라인을 만드는 1.4–1.9 s 동안 프레임이 하나도 안 나와 로딩 화면이 멈춰 보였다(M06 실측).
 * 마지막에 장면 전체(소품 풀 priming 등)를 한 번 더 — 이미 만든 파이프라인은 캐시.
 */
export async function precompileMaterials(
  renderer: WebGPURenderer,
  scene: Scene,
  camera: Camera,
  materials: MaterialRegistry,
  log: Logger,
  onProgress?: (done: number, total: number) => void,
): Promise<void> {
  const t0 = performance.now();
  const geos: BufferGeometry[] = [];
  let meshes = 0;
  const total = PRECOMPILE_IDS.length + 1;
  for (const [i, id] of PRECOMPILE_IDS.entries()) {
    const holder = new Group();
    holder.name = 'precompile';
    const add = (g: BufferGeometry, material: Material, hlod: boolean): void => {
      holder.add(dummyMesh(g, material, hlod));
    };
    const base = dummyGeometry(id, false);
    geos.push(base);
    add(base, materials.get(id), false);
    // HLOD: 불투명 + 페이드(디더) 변형(ADR-0039) — hlod.mesh에 나오는 ID만.
    if (HLOD_MATERIAL_IDS.includes(id)) {
      const hl = dummyGeometry(id, true);
      geos.push(hl);
      add(hl, materials.getHlod(id), true);
      add(hl, materials.getHlod(id, true), true);
    }
    // 건물 파사드 깊이 프리패스(같은 속성 형식).
    if (id === 'facade_default') {
      add(base, materials.prepass(), false);
      (holder.children.at(-1) as Mesh).receiveShadow = false;
    }
    meshes += holder.children.length;
    // 장면 밖에서(ADR-0129): 붙여 두면 기다리는 사이 일반 프레임이 더미를 그리며 같은 셰이더를 동기로 한 번 더 만든다.
    holder.updateMatrixWorld(true);
    await renderer.compileAsync(holder, camera, scene);
    onProgress?.(i + 1, total);
    await yieldFrame();
  }
  try {
    await renderer.compileAsync(scene, camera);
  } finally {
    for (const g of geos) g.dispose();
  }
  onProgress?.(total, total);
  log.info(`precompile ${meshes} materials ${Math.round(performance.now() - t0)} ms`);
}
