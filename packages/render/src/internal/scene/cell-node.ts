// 셀 → 렌더 노드: DecodedMesh 프리미티브 → BufferGeometry(TypedArray 그대로) + 공유 머티리얼, 슬롯별 Group(위치 = originWF − renderOrigin). see docs/07-rendering.md §2–3
import type { CellKey, Vec3d } from '@sanpo/core';
import type { CellPayload, DecodedMesh, MeshSlot } from '@sanpo/tile-format';
import { Box3, BufferAttribute, BufferGeometry, Group, Mesh, Sphere, Vector3, type Vector4 } from 'three/webgpu';
import { createHlodFades } from '../materials/hlod.ts';
import type { MaterialRegistry } from '../materials/registry.ts';
import type { RoofMaps } from '../roofs/roof-maps.ts';
import { setClusters } from './batch-cull.ts';
import { type BatchHandle, batchKindOf, type CellBatches } from './cell-batch.ts';
import type { HlodSwitch } from './hlod-switch.ts';
import { toRender } from './origin.ts';
import { releaseRenderObjects } from './release.ts';
import { drawOrderOf, type LayerRoot, PREPASS_RENDER_ORDER, SLOT_ROOT } from './scene-graph.ts';

/** glTF 속성 이름(DecodedMesh 규약) → three 속성 이름. 나머지는 소문자(`_BLDG` → `_bldg`). */
const ATTRIBUTE_NAMES: Readonly<Record<string, string>> = {
  POSITION: 'position',
  NORMAL: 'normal',
  TANGENT: 'tangent',
  TEXCOORD_0: 'uv',
  TEXCOORD_1: 'uv1',
  COLOR_0: 'color',
};

export interface CellRenderNode {
  readonly originWF: Readonly<Vec3d>;
  /** hlod.mesh가 있으면 자식 페이드 벡터(메시 userData와 공유). */
  readonly hlodFades?: readonly Vector4[];
  /** 슬롯별 그룹(각 레이어 루트의 자식) — 개별 메시가 있는 슬롯만. */
  readonly groups: readonly Group[];
  readonly meshes: readonly Mesh[];
  /** 배치 페이지에 들어간 프리미티브(ADR-0122). */
  readonly batched: readonly BatchHandle[];
  readonly batches?: CellBatches;
  readonly triangles: number;
}

type Primitive = DecodedMesh['primitives'][number];

export function threeAttributeName(gltfName: string): string {
  return ATTRIBUTE_NAMES[gltfName] ?? gltfName.toLowerCase();
}

/**
 * 1성분 정수 속성(`_CHILD` u8·`_SURF` u8·`_BLDG` u16·`_PAINT` u8·`_LMAT` u8) → float32: WebGPU 코어에 1성분 8/16비트 정점 형식이 없고,
 * WebGL2는 정수 입력에 vertexAttribIPointer가 필요해 셰이더·버퍼 타입이 어긋난다. 셀당 정점 수만큼 1회 변환.
 */
const F32_ATTRIBUTES: ReadonlySet<string> = new Set(['_CHILD', '_SURF', '_BLDG', '_PAINT', '_LMAT', '_SKY']);
/** `_SKY`(M12-T05, 하늘 가시도 u8)를 읽는 L0 머티리얼 — 옛 빌드·픽스처처럼 없으면 255(열린 하늘)로 채운다(정점 형식이 늘 같게). */
const SKY_MATERIALS: ReadonlySet<string> = new Set(['terrain_ground', 'facade_default']);

function floatAttribute(a: Primitive['attributes'][string]): BufferAttribute {
  const src = a.array as Uint8Array | Uint16Array;
  const f = new Float32Array(src.length);
  for (let i = 0; i < src.length; i++) f[i] = src[i] as number;
  return new BufferAttribute(f, a.itemSize);
}

/** 경계는 파이프라인 boundsLocal을 그대로 쓴다(메인 스레드에서 정점 순회 없음 — 1성분 정수 속성 f32 변환만 예외). */
export function buildGeometry(p: Primitive): BufferGeometry {
  const g = new BufferGeometry();
  for (const [name, a] of Object.entries(p.attributes)) {
    if (F32_ATTRIBUTES.has(name)) {
      g.setAttribute(threeAttributeName(name), floatAttribute(a));
      continue;
    }
    // `_FACADE`(u8×4): 정규화로 넘겨 unorm8x4(양 백엔드 공통, 복사 없음) → 셰이더에서 ×255.
    const normalized = name === '_FACADE' ? true : a.normalized;
    g.setAttribute(threeAttributeName(name), new BufferAttribute(a.array as Float32Array, a.itemSize, normalized));
  }
  // HLOD(`_CHILD` 있음)는 `_sky`를 읽지 않는다 — L0만 채운다.
  if (SKY_MATERIALS.has(p.materialId) && !p.attributes._SKY && !p.attributes._CHILD) {
    const n = (p.attributes.POSITION?.array.byteLength ?? 0) / 12;
    g.setAttribute('_sky', new BufferAttribute(new Float32Array(n).fill(255), 1));
  }
  if (p.index) g.setIndex(new BufferAttribute(p.index, 1));
  setClusters(g, p.clusters);
  const box = new Box3(new Vector3(...p.boundsLocal.min), new Vector3(...p.boundsLocal.max));
  g.boundingBox = box;
  g.boundingSphere = box.getBoundingSphere(new Sphere());
  return g;
}

function triangleCount(g: BufferGeometry): number {
  const n = g.index?.count ?? g.getAttribute('position')?.count ?? 0;
  return Math.floor(n / 3);
}

/** 셀별 절차 무늬 시드(0..4095, 셰이더 float 정밀도 안) — 같은 `_BLDG` 인덱스라도 셀마다 다른 건물 해시. */
export function cellSeedOf(key: CellKey): number {
  let h = Math.imul((key % 0x1_0000_0000) ^ 0x9e3779b9, 0x85ebca6b);
  h = Math.imul(h ^ Math.floor(key / 0x1_0000_0000) ^ (h >>> 13), 0xc2b2ae35);
  h ^= h >>> 16;
  return (h >>> 0) % 4096;
}

export { PREPASS_RENDER_ORDER };

function prepassTwin(m: Mesh, materials: MaterialRegistry): Mesh {
  const d = new Mesh(m.geometry, materials.prepass());
  d.name = `${m.name}/prepass`;
  d.matrixAutoUpdate = false;
  d.renderOrder = PREPASS_RENDER_ORDER;
  d.castShadow = false;
  d.receiveShadow = false;
  return d;
}

/** 페이드 중(0 < f < 1)인 자식이 있으면 디더 변형이 필요하다. */
export function hlodNeedsDither(fades: readonly Vector4[]): boolean {
  for (const v of fades) {
    for (const f of [v.x, v.y, v.z, v.w]) if (f > 0 && f < 1) return true;
  }
  return false;
}

/** 배치 대상이면 페이지로 복사(원본 지오메트리는 GPU에 올리지 않고 버린다). 반환 = 핸들 또는 null(개별 메시로). */
function tryBatch(
  batches: CellBatches | undefined,
  slot: MeshSlot,
  prim: Primitive,
  geometry: BufferGeometry,
  p: CellPayload,
  renderOriginWF: Readonly<Vec3d>,
): BatchHandle | null {
  const kind = batches ? batchKindOf(slot, prim.materialId) : undefined;
  if (!batches || kind === undefined) return null;
  return batches.add(kind, geometry, p.originWF, renderOriginWF);
}

export function createCellNode(
  p: CellPayload,
  materials: MaterialRegistry,
  roots: Readonly<Record<LayerRoot, Group>>,
  renderOriginWF: Readonly<Vec3d>,
  batches?: CellBatches,
): CellRenderNode {
  const groups: Group[] = [];
  const meshes: Mesh[] = [];
  const batched: BatchHandle[] = [];
  let triangles = 0;
  const hlodFades = p.meshes.hlod ? createHlodFades() : undefined;
  const cellSeed = cellSeedOf(p.key);
  for (const [slot, mesh] of Object.entries(p.meshes) as [MeshSlot, DecodedMesh | undefined][]) {
    if (mesh === undefined) continue;
    const group = new Group();
    group.name = `${p.id}/${slot}`;
    // 정적 셀(M11-T01): 로컬 행렬은 배치·원점 재설정 때만(placeCellNode). 월드 행렬 순회(matrixWorldAutoUpdate)는 그대로 —
    // 끄면 CI 정지 떨림 e2e(TAAU)가 0.40 → 0.43 %로 나빠졌다(스테이징 셀 재부모화 뒤 월드 행렬이 늦게 맞는 것으로 추정).
    group.matrixAutoUpdate = false;
    for (const prim of mesh.primitives) {
      const hlod = slot === 'hlod';
      const geometry = buildGeometry(prim);
      const h = tryBatch(batches, slot, prim, geometry, p, renderOriginWF);
      if (h) {
        if (hlod) h.userData.hlodFade = hlodFades;
        if (slot === 'buildings' && prim.materialId === 'facade_default') h.userData.roofTarget = true;
        batched.push(h);
        triangles += h.triangles;
        continue;
      }
      const material = hlod ? materials.getHlod(prim.materialId) : materials.get(prim.materialId);
      const m = new Mesh(geometry, material);
      m.name = `${p.id}/${slot}/${prim.materialId}`;
      m.matrixAutoUpdate = false;
      // 그림자(M03-T03): 건물·랜드마크만 드리우고, HLOD(원경, 그림자 거리 600 m 밖)는 받지도 않는다.
      m.castShadow = slot === 'buildings' || slot === 'overrides';
      m.receiveShadow = !hlod;
      m.renderOrder = drawOrderOf(slot, prim.materialId);
      if (hlod) m.userData.hlodFade = hlodFades;
      m.userData.cellSeed = cellSeed;
      triangles += triangleCount(m.geometry);
      meshes.push(m);
      group.add(m);
      if (hlod) m.userData.hlodMaterialId = prim.materialId;
      if (slot === 'buildings' && prim.materialId === 'facade_default') {
        m.userData.roofTarget = true; // 지붕 사진 지도 대상(M12-T11 — roofs.attach가 userData.roofMap을 단다)
        group.add(prepassTwin(m, materials));
      }
    }
    if (group.children.length === 0) continue;
    roots[SLOT_ROOT[slot]].add(group);
    groups.push(group);
  }
  const node: CellRenderNode = {
    originWF: { ...p.originWF },
    groups,
    meshes,
    batched,
    triangles,
    ...(batches ? { batches } : {}),
    ...(hlodFades ? { hlodFades } : {}),
  };
  placeCellNode(node, renderOriginWF);
  return node;
}

/** 원점 재설정·추가 시: 원본 originWF에서 새로 계산(누적 없음). */
export function placeCellNode(node: CellRenderNode, renderOriginWF: Readonly<Vec3d>): void {
  for (const g of node.groups) {
    toRender(g.position, node.originWF, renderOriginWF);
    g.updateMatrix();
  }
  for (const h of node.batched) node.batches?.place(h, node.originWF, renderOriginWF);
}

export function disposeCellNode(node: CellRenderNode): void {
  for (const g of node.groups) {
    g.removeFromParent();
    releaseRenderObjects(g);
  }
  for (const m of node.meshes) m.geometry.dispose();
  for (const h of node.batched) node.batches?.remove(h);
}

/** 키 → 셀 노드 모음(교체·제거·원점 재설정 일괄 재배치). */
export interface CellSet {
  readonly size: number;
  add(p: CellPayload, renderOriginWF: Readonly<Vec3d>): void;
  remove(key: CellKey): void;
  placeAll(renderOriginWF: Readonly<Vec3d>): void;
  /** 셀 슬롯 그룹(부팅 대기 셀 — M06 사전 4). 없으면 빈 배열. */
  groupsOf(key: CellKey): readonly Group[];
  /** renderPrep(HLOD 페이드 진행 뒤): 페이드 중인 셀만 HLOD 디더 변형, 나머지는 불투명 변형. 반환 = 디더 중인 셀 수. */
  syncHlodMaterials(): number;
  dispose(): void;
}

export function createCellSet(
  materials: MaterialRegistry,
  roots: Readonly<Record<LayerRoot, Group>>,
  hlod?: HlodSwitch,
  roofs?: RoofMaps,
  batches?: CellBatches,
): CellSet {
  const cells = new Map<CellKey, CellRenderNode>();
  const dithering = new Set<CellKey>();
  const remove = (key: CellKey): void => {
    const node = cells.get(key);
    if (node === undefined) return;
    if (node.hlodFades) hlod?.detach(key);
    roofs?.detach(key);
    disposeCellNode(node);
    cells.delete(key);
    dithering.delete(key);
  };
  const setDither = (node: CellRenderNode, on: boolean): void => {
    for (const m of node.meshes) {
      const id = m.userData.hlodMaterialId as string | undefined;
      if (id !== undefined) m.material = materials.getHlod(id, on);
    }
    for (const h of node.batched) if (h.userData.hlodFade) batches?.setAlt(h, on);
  };
  return {
    get size() {
      return cells.size;
    },
    add(p, origin) {
      remove(p.key);
      const node = createCellNode(p, materials, roots, origin, batches);
      cells.set(p.key, node);
      if (node.hlodFades) hlod?.attach(p.key, node.hlodFades);
      roofs?.attach(p.key, p.roofMap, p.originWF, [
        ...node.meshes.filter((m) => m.userData.roofTarget === true),
        ...node.batched.filter((h) => h.userData.roofTarget === true),
      ]);
    },
    remove,
    groupsOf: (key) => cells.get(key)?.groups ?? [],
    placeAll(origin) {
      for (const node of cells.values()) placeCellNode(node, origin);
    },
    syncHlodMaterials() {
      for (const [key, node] of cells) {
        if (!node.hlodFades) continue;
        const on = hlodNeedsDither(node.hlodFades);
        if (on === dithering.has(key)) continue;
        setDither(node, on);
        if (on) dithering.add(key);
        else dithering.delete(key);
      }
      return dithering.size;
    },
    dispose() {
      for (const key of [...cells.keys()]) remove(key);
    },
  };
}
