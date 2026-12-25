// 셀 정적 메시 배치 관리(렌더 CPU 3차, ADR-0122): 배치 종류(슬롯 × 머티리얼)마다 CellBatchPage 여러 장(고정 용량 — 재할당·압축 없음).
// 셀 추가 = 형식이 같고 자리 있는 페이지에 복사(없으면 새 페이지), 원점 재설정 = 인스턴스 행렬만, 부팅 대기 = 숨긴 인스턴스 → commit에서 보임.
// 2단계(Amendment 1): 파사드(roofMap)·HLOD(페이드 16개)는 인스턴스 데이터 텍스처로, 파사드 깊이 선패스·HLOD 디더 변형은 쌍둥이로.
// see docs/07-rendering.md §3
import type { Vec3d } from '@sanpo/core';
import type { MeshSlot } from '@sanpo/tile-format';
import { type BufferGeometry, type Group, type Material, Matrix4, type Object3D, Vector3, Vector4 } from 'three/webgpu';
import type { MaterialRegistry } from '../materials/registry.ts';
import { ROOF_NONE } from '../roofs/nodes.ts';
import { layoutKey } from './batch-layout.ts';
import { type BatchPageSize, CellBatchPage, type TwinSpec } from './batch-page.ts';
import type { PageUploader } from './batch-upload.ts';
import { toRender } from './origin.ts';
import { releaseRenderObjects } from './release.ts';
import { DRAW_ORDER, type LayerRoot, PREPASS_RENDER_ORDER } from './scene-graph.ts';

export type BatchKindId =
  | 'l0-ground'
  | 'l0-marking'
  | 'l0-wire'
  | 'l0-facade'
  | 'l0-landmark'
  | 'hlod-facade'
  | 'hlod-ground';

/** 핸들 userData → 인스턴스 vec4들(파사드 roofMap 1개, HLOD 페이드 4개 — 원천 Vector4는 제자리에서 바뀐다). */
export type InstanceRead = (userData: Readonly<Record<string, unknown>>) => readonly Vector4[];

export interface BatchKind {
  readonly id: BatchKindId;
  readonly material: Material;
  readonly root: Group;
  readonly size: BatchPageSize;
  readonly castShadow: boolean;
  readonly receiveShadow: boolean;
  /** 장면 패스 그리기 순서(DRAW_ORDER). */
  readonly renderOrder: number;
  /** 객체별 값(인스턴스 데이터 텍스처, 슬롯 수 = read 결과 길이). */
  readonly vec4s?: number;
  readonly read?: InstanceRead;
  /** 쌍둥이(같은 기하, 다른 머티리얼) + 그 렌더 순서(선패스 −1, 없으면 주 페이지와 같음). */
  readonly twin?: TwinSpec & { readonly renderOrder?: number };
}

/**
 * 페이지 용량(정점·색인·인스턴스) — 2026-12-12 실측 셀 크기(스크램블 도보·신주쿠 상공): 지형 ≈ 3.2만 정점·19.5만 색인, 도로 4–8만·19–27만,
 * 노면 표시 0.7만(최대 12.8만)·2.1만(13.1만), 전선 0.5만·1만. 지형+도로 ≈ 11셀(≈ 44 MB — 새 페이지는 GPU 버퍼를 용량째 만든다(three mappedAtCreation)라 크게; 노드 빌드는 같은 종류끼리 공유 — Amendment 2), 표시·전선 ≈ 15–25셀.
 */
export const BATCH_PAGE_SIZE: Readonly<Record<BatchKindId, BatchPageSize>> = {
  'l0-ground': { instances: 64, vertices: 1_048_576, indices: 5_242_880 },
  'l0-marking': { instances: 64, vertices: 262_144, indices: 524_288 },
  'l0-wire': { instances: 64, vertices: 131_072, indices: 262_144 },
  // 2단계 실측(스크램블 도보 77셀): 파사드 셀 ≈ 4만 정점(최대 6만)·6.5만 색인 → ≈ 25셀·54 MB, 랜드마크 2.5만(최대 15만)·6.4만(21만) → 37 MB,
  // HLOD 파사드 ≈ 10만·10만(최대 18만·19.5만) → ≈ 20셀·74 MB, HLOD 지면 ≈ 2.4만·11만(최대 3.8만·19만) → ≈ 40셀·42 MB.
  'l0-facade': { instances: 64, vertices: 1_048_576, indices: 2_097_152 },
  'l0-landmark': { instances: 64, vertices: 1_048_576, indices: 2_097_152 },
  'hlod-facade': { instances: 64, vertices: 2_097_152, indices: 2_621_440 },
  'hlod-ground': { instances: 64, vertices: 1_048_576, indices: 4_718_592 },
};

/** 종류별 머티리얼 ID(레지스트리) — 선컴파일 더미 형식도 이 ID로 만든다. */
export const BATCH_MATERIAL: Readonly<Record<BatchKindId, string>> = {
  'l0-ground': 'terrain_ground',
  'l0-marking': 'road_marking',
  'l0-wire': 'power_wire',
  'l0-facade': 'facade_default',
  'l0-landmark': 'landmark',
  'hlod-facade': 'facade_default',
  'hlod-ground': 'terrain_ground',
};

/** HLOD 종류(속성 형식·머티리얼이 HLOD 변형). */
export function isHlodKind(k: BatchKindId): boolean {
  return k === 'hlod-facade' || k === 'hlod-ground';
}

/** 셀 프리미티브 → 배치 종류(없으면 개별 메시). */
export function batchKindOf(slot: MeshSlot, materialId: string): BatchKindId | undefined {
  if ((slot === 'terrain' || slot === 'roads') && materialId === 'terrain_ground') return 'l0-ground';
  if (slot === 'decals' && materialId === 'road_marking') return 'l0-marking';
  if (slot === 'decals' && materialId === 'power_wire') return 'l0-wire';
  if (slot === 'buildings' && materialId === 'facade_default') return 'l0-facade';
  if (slot === 'overrides' && materialId === 'landmark') return 'l0-landmark';
  if (slot === 'hlod' && materialId === 'facade_default') return 'hlod-facade';
  if (slot === 'hlod' && materialId === 'terrain_ground') return 'hlod-ground';
  return undefined;
}

export interface BatchHandle {
  readonly kind: BatchKindId;
  readonly page: CellBatchPage;
  readonly instanceId: number;
  readonly triangles: number;
  /** 객체별 값 원천(파사드 roofMap — roofs.attach가 단다, HLOD hlodFade) — 종류의 read가 읽는다. */
  readonly userData: Record<string, unknown>;
}

export interface BatchStats {
  pages: number;
  instances: number;
  /** 페이지 정점·색인 용량 합(MB — GPU 버퍼가 이만큼. CPU 사본은 WebGL2·직접 못 만드는 형식만, Amendment 3). */
  capacityMB: number;
  usedMB: number;
}

export interface CellBatches {
  /** 셀 기하를 페이지로 복사. null = 종류 없음·한 페이지보다 큼·색인 없음 → 호출자가 개별 메시로. */
  add(
    kind: BatchKindId,
    g: BufferGeometry,
    originWF: Readonly<Vec3d>,
    renderOriginWF: Readonly<Vec3d>,
  ): BatchHandle | null;
  remove(h: BatchHandle): void;
  place(h: BatchHandle, originWF: Readonly<Vec3d>, renderOriginWF: Readonly<Vec3d>): void;
  /** HLOD 디더 변형(쌍둥이 swap)으로 그릴지. */
  setAlt(h: BatchHandle, on: boolean): void;
  /** renderPrep(페이드·지붕 층 갱신 뒤): 인스턴스 데이터를 텍스처로. */
  sync(): void;
  /** 장면에 붙는 렌더 객체 전부(페이지 + 쌍둥이) — 부팅 컴파일 묶음용. */
  renderables(): Object3D[];
  /** 부팅 대기(M06 사전 4): 켜는 동안 추가되는 인스턴스는 숨겼다가 commitStaged에서 보인다. */
  setStaging(on: boolean): void;
  commitStaged(): void;
  readonly pages: readonly CellBatchPage[];
  /** 켜진 종류(`cellBatching: false`면 빈 목록). */
  readonly kinds: readonly BatchKindId[];
  /** 선컴파일용 빈 페이지(같은 머티리얼·형식·용량, 장면 밖 — 호출자가 dispose). */
  createDetachedPage(kind: BatchKindId, template: BufferGeometry): CellBatchPage;
  stats(): BatchStats;
  dispose(): void;
}

const _m = new Matrix4();
const _v = new Vector3();

function pageBytes(page: CellBatchPage, used: boolean): number {
  let perVertex = 0;
  for (const a of Object.values(page.geometry.attributes)) {
    perVertex += (a.array as Float32Array).BYTES_PER_ELEMENT * a.itemSize;
  }
  const index = page.geometry.index;
  const perIndex = (index?.array as Uint32Array | undefined)?.BYTES_PER_ELEMENT ?? 4;
  if (used) return page.usedVertices * perVertex + page.usedIndices * perIndex;
  // count = 용량(GPU 버퍼 직접 페이지는 배열이 형식만 담은 작은 배열 — count만 용량)
  return page.geometry.getAttribute('position').count * perVertex + (index?.count ?? 0) * perIndex;
}

function statsOf(pages: readonly CellBatchPage[]): BatchStats {
  let instances = 0;
  let cap = 0;
  let used = 0;
  for (const p of pages) {
    instances += p.instanceCount;
    cap += pageBytes(p, false);
    used += pageBytes(p, true);
  }
  return { pages: pages.length, instances, capacityMB: cap / 2 ** 20, usedMB: used / 2 ** 20 };
}

function triangleCount(g: BufferGeometry): number {
  return Math.floor((g.index?.count ?? g.getAttribute('position').count) / 3);
}

/** 선컴파일 페이지 용량: 형식(속성·색인 Uint32 — 정점 > 65535)만 같으면 되므로 작게, CPU 배열로(GPU 버퍼를 용량째 만들지 않는다). */
const DETACHED_SIZE = { vertices: 65_536, indices: 65_536 } as const;

function newPage(
  kind: BatchKind,
  template: BufferGeometry,
  uploader: PageUploader | null,
  detached = false,
): CellBatchPage {
  const size = detached ? { ...DETACHED_SIZE, instances: kind.size.instances } : kind.size;
  const page = new CellBatchPage(template, kind.material, size, {
    ...(kind.vec4s ? { vec4s: kind.vec4s } : {}),
    ...(kind.twin ? { twin: kind.twin } : {}),
    uploader,
    cpuArrays: detached,
  });
  page.name = `batch/${kind.id}`;
  page.castShadow = kind.castShadow;
  page.receiveShadow = kind.receiveShadow;
  page.renderOrder = kind.renderOrder;
  const twin = page.twin;
  if (twin) {
    twin.name = `batch/${kind.id}/twin`;
    twin.renderOrder = kind.twin?.renderOrder ?? kind.renderOrder;
    twin.castShadow = false;
    twin.receiveShadow = kind.twin?.mode === 'swap' ? kind.receiveShadow : false;
  }
  return page;
}

function dropPage(p: CellBatchPage): void {
  for (const o of p.twin ? [p, p.twin] : [p]) {
    o.removeFromParent();
    releaseRenderObjects(o);
  }
  p.dispose();
}

/** 종류별 페이지 목록: 형식이 같고 자리 있는 첫 페이지 → 없으면 새 페이지(한 페이지보다 크면 null). */
class PagePool {
  readonly pages: CellBatchPage[] = [];
  private readonly kindOf = new Map<CellBatchPage, BatchKind>();

  private readonly uploader: PageUploader | null;

  constructor(uploader: PageUploader | null) {
    this.uploader = uploader;
  }

  place(kind: BatchKind, g: BufferGeometry): { page: CellBatchPage; instanceId: number } | null {
    const layout = layoutKey(g);
    for (const page of this.pages) {
      if (this.kindOf.get(page) !== kind || page.layout !== layout) continue;
      const instanceId = page.addCell(g);
      if (instanceId !== null) return { page, instanceId };
    }
    const page = newPage(kind, g, this.uploader);
    const instanceId = page.fitsEmpty(g.getAttribute('position').count, g.index?.count ?? 0) ? page.addCell(g) : null;
    if (instanceId === null) {
      page.dispose();
      return null;
    }
    this.pages.push(page);
    this.kindOf.set(page, kind);
    kind.root.add(page);
    if (page.twin) kind.root.add(page.twin);
    return { page, instanceId };
  }

  /** 빈 페이지는 종류마다 1장만 남긴다(다시 만들면 GPU 버퍼를 용량째 다시 만든다 — 지면·HLOD 페이지 40–75 MB). */
  pruneEmpty(page: CellBatchPage): void {
    const kind = this.kindOf.get(page);
    const empty = this.pages.filter((p) => this.kindOf.get(p) === kind && p.instanceCount === 0);
    for (const p of empty.slice(1)) {
      dropPage(p);
      this.pages.splice(this.pages.indexOf(p), 1);
      this.kindOf.delete(p);
    }
  }

  dispose(): void {
    for (const p of this.pages) dropPage(p);
    this.pages.length = 0;
    this.kindOf.clear();
  }
}

/** 새 인스턴스 핸들 + 객체별 값 원천 연결(종류에 read가 있으면 — 값은 핸들 userData에 나중에 달린다). */
function handleOf(kind: BatchKind, at: { page: CellBatchPage; instanceId: number }, g: BufferGeometry): BatchHandle {
  const h: BatchHandle = { kind: kind.id, ...at, triangles: triangleCount(g), userData: {} };
  const read = kind.read;
  if (read) at.page.bindData(h.instanceId, () => read(h.userData));
  return h;
}

/** `uploader` = 페이지 구간 스테이징 업로드(WebGPU — batch-upload.ts), 없으면 three 갱신 범위. */
export function createCellBatches(kinds: readonly BatchKind[], uploader: PageUploader | null = null): CellBatches {
  const byId = new Map(kinds.map((k) => [k.id, k]));
  const pool = new PagePool(uploader);
  const staged = new Set<BatchHandle>();
  let staging = false;
  const place = (h: BatchHandle, originWF: Readonly<Vec3d>, renderOriginWF: Readonly<Vec3d>): void => {
    toRender(_v, originWF, renderOriginWF);
    h.page.setMatrixAt(h.instanceId, _m.makeTranslation(_v.x, _v.y, _v.z));
  };
  return {
    pages: pool.pages,
    kinds: kinds.map((k) => k.id),
    add(kindId, g, originWF, renderOriginWF) {
      const kind = byId.get(kindId);
      const at = kind && g.index !== null ? pool.place(kind, g) : null;
      if (!kind || !at) return null;
      const h = handleOf(kind, at, g);
      place(h, originWF, renderOriginWF);
      if (staging) {
        at.page.setState(h.instanceId, false);
        staged.add(h);
      }
      return h;
    },
    remove(h) {
      staged.delete(h);
      h.page.removeCell(h.instanceId);
      pool.pruneEmpty(h.page);
    },
    place,
    setAlt(h, on) {
      h.page.setState(h.instanceId, h.page.isShown(h.instanceId), on);
    },
    sync() {
      for (const p of pool.pages) p.syncData();
    },
    renderables: () => pool.pages.flatMap((p) => (p.twin ? [p, p.twin] : [p])),
    setStaging(on) {
      staging = on;
    },
    commitStaged() {
      for (const h of staged) h.page.setState(h.instanceId, true);
      staged.clear();
      staging = false;
    },
    createDetachedPage(kindId, template) {
      const kind = byId.get(kindId);
      if (!kind) throw new Error(`cell-batch: unknown kind ${kindId}`);
      return newPage(kind, template, uploader, true);
    },
    stats: () => statsOf(pool.pages),
    dispose() {
      pool.dispose();
      staged.clear();
    },
  };
}

const FADE_NONE: readonly Vector4[] = [1, 2, 3, 4].map(() => new Vector4(1, 1, 1, 1));
const readRoof: InstanceRead = (u) => [(u.roofMap as Vector4 | undefined) ?? ROOF_NONE];
const readFades: InstanceRead = (u) => (u.hlodFade as readonly Vector4[] | undefined) ?? FADE_NONE;

/**
 * 배치 종류(머티리얼 = 레지스트리 공유 인스턴스 — 개별 메시와 같은 노드 그래프). 지형·도로는 같은 terrain_ground라 한 종류(terrain 루트).
 * 그림자(M03-T03)는 개별 메시와 같다: 건물·랜드마크만 드리우고, HLOD는 받지도 않는다.
 */
export function batchKinds(materials: MaterialRegistry, roots: Readonly<Record<LayerRoot, Group>>): BatchKind[] {
  const l0 = (id: BatchKindId, root: Group, renderOrder: number, cast = false): BatchKind => ({
    id,
    material: materials.get(BATCH_MATERIAL[id]),
    root,
    size: BATCH_PAGE_SIZE[id],
    castShadow: cast,
    receiveShadow: true,
    renderOrder,
  });
  const hlod = (id: BatchKindId, renderOrder: number): BatchKind => ({
    id,
    material: materials.getHlod(BATCH_MATERIAL[id]),
    root: roots.building,
    size: BATCH_PAGE_SIZE[id],
    castShadow: false,
    receiveShadow: false,
    renderOrder,
    vec4s: 4,
    read: readFades,
    twin: { material: materials.getHlod(BATCH_MATERIAL[id], true), mode: 'swap' },
  });
  return [
    l0('l0-ground', roots.terrain, DRAW_ORDER.ground),
    l0('l0-marking', roots.road, DRAW_ORDER.marking),
    l0('l0-wire', roots.road, DRAW_ORDER.wire),
    {
      ...l0('l0-facade', roots.building, DRAW_ORDER.facade, true),
      vec4s: 1,
      read: readRoof,
      twin: { material: materials.prepass(), mode: 'mirror', renderOrder: PREPASS_RENDER_ORDER },
    },
    l0('l0-landmark', roots.override, DRAW_ORDER.landmark, true),
    hlod('hlod-facade', DRAW_ORDER.hlodFacade),
    hlod('hlod-ground', DRAW_ORDER.hlodGround),
  ];
}
