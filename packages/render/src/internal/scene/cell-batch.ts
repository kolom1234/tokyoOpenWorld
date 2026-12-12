// 셀 정적 메시 배치 관리(렌더 CPU 3차, ADR-0122): 배치 종류(슬롯 × 머티리얼)마다 CellBatchPage 여러 장(고정 용량 — 재할당·압축 없음).
// 셀 추가 = 형식이 같고 자리 있는 페이지에 복사(없으면 새 페이지), 원점 재설정 = 인스턴스 행렬만, 부팅 대기 = 숨긴 인스턴스 → commit에서 보임.
// see docs/07-rendering.md §3
import type { Vec3d } from '@sanpo/core';
import type { MeshSlot } from '@sanpo/tile-format';
import { type BufferGeometry, type Group, type Material, Matrix4, Vector3 } from 'three/webgpu';
import type { MaterialRegistry } from '../materials/registry.ts';
import { type BatchPageSize, CellBatchPage, layoutKey } from './batch-page.ts';
import { toRender } from './origin.ts';
import { releaseRenderObjects } from './release.ts';
import type { LayerRoot } from './scene-graph.ts';

export type BatchKindId = 'l0-ground' | 'l0-marking' | 'l0-wire';

export interface BatchKind {
  readonly id: BatchKindId;
  readonly material: Material;
  readonly root: Group;
  readonly size: BatchPageSize;
  readonly receiveShadow: boolean;
}

/**
 * 페이지 용량(정점·색인·인스턴스) — 2026-12-12 실측 셀 크기(스크램블 도보·신주쿠 상공): 지형 ≈ 3.2만 정점·19.5만 색인, 도로 4–8만·19–27만,
 * 노면 표시 0.7만(최대 12.8만)·2.1만(13.1만), 전선 0.5만·1만. 지형+도로 ≈ 11셀(≈ 44 MB — 새 페이지마다 노드 빌드 ≈ 0.2 s라 크게), 표시·전선 ≈ 15–25셀.
 */
export const BATCH_PAGE_SIZE: Readonly<Record<BatchKindId, BatchPageSize>> = {
  'l0-ground': { instances: 64, vertices: 1_048_576, indices: 5_242_880 },
  'l0-marking': { instances: 64, vertices: 262_144, indices: 524_288 },
  'l0-wire': { instances: 64, vertices: 131_072, indices: 262_144 },
};

/** 종류별 머티리얼 ID(레지스트리) — 선컴파일 더미 형식도 이 ID로 만든다. */
export const BATCH_MATERIAL: Readonly<Record<BatchKindId, string>> = {
  'l0-ground': 'terrain_ground',
  'l0-marking': 'road_marking',
  'l0-wire': 'power_wire',
};

/** 셀 프리미티브 → 배치 종류(없으면 개별 메시). 객체별 uniform이 없는 L0 머티리얼만(파사드·랜드마크·HLOD는 다음 단계). */
export function batchKindOf(slot: MeshSlot, materialId: string): BatchKindId | undefined {
  if ((slot === 'terrain' || slot === 'roads') && materialId === 'terrain_ground') return 'l0-ground';
  if (slot === 'decals' && materialId === 'road_marking') return 'l0-marking';
  if (slot === 'decals' && materialId === 'power_wire') return 'l0-wire';
  return undefined;
}

export interface BatchHandle {
  readonly kind: BatchKindId;
  readonly page: CellBatchPage;
  readonly instanceId: number;
  readonly triangles: number;
}

export interface BatchStats {
  pages: number;
  instances: number;
  /** 페이지 정점·색인 배열 용량 합(MB — CPU 사본과 GPU 버퍼가 각각 이만큼). */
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
  const idx = page.geometry.index?.array as Uint32Array | undefined;
  const perIndex = idx?.BYTES_PER_ELEMENT ?? 4;
  if (used) return page.usedVertices * perVertex + page.usedIndices * perIndex;
  return page.geometry.getAttribute('position').count * perVertex + (idx?.length ?? 0) * perIndex;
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

function newPage(kind: BatchKind, template: BufferGeometry): CellBatchPage {
  const page = new CellBatchPage(template, kind.material, kind.size);
  page.name = `batch/${kind.id}`;
  page.castShadow = false;
  page.receiveShadow = kind.receiveShadow;
  return page;
}

function dropPage(p: CellBatchPage): void {
  p.removeFromParent();
  releaseRenderObjects(p);
  p.dispose();
}

/** 종류별 페이지 목록: 형식이 같고 자리 있는 첫 페이지 → 없으면 새 페이지(한 페이지보다 크면 null). */
class PagePool {
  readonly pages: CellBatchPage[] = [];
  private readonly kindOf = new Map<CellBatchPage, BatchKind>();

  place(kind: BatchKind, g: BufferGeometry): { page: CellBatchPage; instanceId: number } | null {
    const layout = layoutKey(g);
    for (const page of this.pages) {
      if (this.kindOf.get(page) !== kind || page.layout !== layout) continue;
      const instanceId = page.addCell(g);
      if (instanceId !== null) return { page, instanceId };
    }
    const page = newPage(kind, g);
    const instanceId = page.fitsEmpty(g.getAttribute('position').count, g.index?.count ?? 0) ? page.addCell(g) : null;
    if (instanceId === null) {
      page.dispose();
      return null;
    }
    this.pages.push(page);
    this.kindOf.set(page, kind);
    kind.root.add(page);
    return { page, instanceId };
  }

  /** 빈 페이지는 종류마다 1장만 남긴다(다시 만들면 노드 빌드가 다시 든다 — 페이지마다 캐시 키가 다르다). */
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

export function createCellBatches(kinds: readonly BatchKind[]): CellBatches {
  const byId = new Map(kinds.map((k) => [k.id, k]));
  const pool = new PagePool();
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
      if (!at) return null;
      const h: BatchHandle = { kind: kindId, page: at.page, instanceId: at.instanceId, triangles: triangleCount(g) };
      place(h, originWF, renderOriginWF);
      if (staging) {
        at.page.setVisibleAt(h.instanceId, false);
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
    setStaging(on) {
      staging = on;
    },
    commitStaged() {
      for (const h of staged) h.page.setVisibleAt(h.instanceId, true);
      staged.clear();
      staging = false;
    },
    createDetachedPage(kindId, template) {
      const kind = byId.get(kindId);
      if (!kind) throw new Error(`cell-batch: unknown kind ${kindId}`);
      return newPage(kind, template);
    },
    stats: () => statsOf(pool.pages),
    dispose() {
      pool.dispose();
      staged.clear();
    },
  };
}

/** 배치 종류(머티리얼 = 레지스트리 공유 인스턴스 — 개별 메시와 같은 노드 그래프). 지형·도로는 같은 terrain_ground라 한 종류(terrain 루트). */
export function batchKinds(materials: MaterialRegistry, roots: Readonly<Record<LayerRoot, Group>>): BatchKind[] {
  const kind = (id: BatchKindId, root: Group): BatchKind => ({
    id,
    material: materials.get(BATCH_MATERIAL[id]),
    root,
    size: BATCH_PAGE_SIZE[id],
    receiveShadow: true,
  });
  return [kind('l0-ground', roots.terrain), kind('l0-marking', roots.road), kind('l0-wire', roots.road)];
}
