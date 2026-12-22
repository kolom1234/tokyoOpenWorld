// 나무 필드(M05-T04): 셀 추가·제거·카메라 → 블록 LOD 띠(blocks.ts) → 풀 채우기(pools.ts). 풀 = 수종 × LOD0/1 × {수피, 잎} + 임포스터 1개(전 수종).
// 에셋(trees.glb·잎·임포스터 아틀라스)은 첫 표시 뒤 attach — 그 전엔 셀 조각만 기억한다(풀 없음). see ADR-0052
import { type CellKey, packCellKey, unpackCellKey, type Vec3d } from '@sanpo/core';
import type { TreeBatch } from '@sanpo/tile-format';
import { Group, type Material, type Mesh } from 'three/webgpu';
import type { CanopySlice } from '../materials/canopy.ts';
import { stablePartPrefix, type WrittenPool } from '../scene/stable-prefix.ts';
import type { TreeAssets } from './assets.ts';
import {
  TREE_EDGES,
  TREE_EDGES_BY_SPECIES,
  TREE_SPECIES_IDS,
  type TreeBlock,
  type TreeSlice,
  treeBandOf,
  treeBlocksOf,
  treeDistanceTo,
} from './blocks.ts';
import { impostorQuad, makeTreePool, makeTreePools, type TreePool, type TreePoolSpec, writeTreePool } from './pools.ts';

/** 풀 용량(인스턴스): 수종별 상세·간략, 임포스터(전 수종). */
export const TREE_POOL_CAPACITY = { detail: 512, simple: 4096, impostor: 65536 } as const;

export interface TreeFieldStats {
  instances: number;
  visible: number;
  /** 나무 GPU 그리기 수(그림자 제외). */
  pools: number;
  dropped: number;
  ready: boolean;
}

export interface TreeMaterials {
  bark: Material;
  leaf: Material;
  impostor: Material;
}

/** 풀 키: `${species}:${lod}`(lod 0·1), 임포스터 = 'imp'. */
const keyOf = (species: number, band: number): string => (band === 2 ? 'imp' : `${species}:${band}`);

export interface TreeField {
  readonly root: Group;
  attach(assets: TreeAssets, materials: TreeMaterials): void;
  addCell(key: CellKey, originWF: Readonly<Vec3d>, batch: TreeBatch | undefined): void;
  removeCell(key: CellKey): void;
  update(cameraWF: Readonly<Vec3d>, renderOriginWF: Readonly<Vec3d>, force: boolean): boolean;
  /** 선컴파일: 풀마다 인스턴스 1개 → 복원 함수(에셋 attach 뒤에만 의미). */
  primeForCompile(): () => void;
  /** 셀이 들고 날 때마다 바뀐다(수관 그늘 ADR-0118이 다시 칠할 때를 안다). */
  readonly version: number;
  /** 그리는 나무(L0 + 그 자리 L0 없는 L1)의 조각(블록 원점 WF + 블록 상대 속성) — 수관 그늘이 프레임에 나눠 읽는다. */
  canopySlices(): Iterable<CanopySlice>;
  stats(): TreeFieldStats;
  dispose(): void;
}

/**
 * LOD 띠 재평가 간격(m, 2026-12-08): 띠가 하나라도 바뀌면 그 풀 전체를 다시 채워 올린다(임포스터 풀 속성 2개 × 1 MiB).
 * 1 m마다면 비행 중 원경 경계(2000 m)를 넘는 블록 때문에 거의 매 프레임 재작성 → 2 m(상세 경계 30 m·이력 3 m 대비 작게).
 */
export const LOD_STEP_M = 2;

class TreeFieldImpl implements TreeField {
  readonly root = new Group();
  private readonly cells = new Map<CellKey, TreeBlock[]>();
  private readonly pools = new Map<string, TreePool>();
  private readonly dirty = new Set<string>();
  private readonly dropped = new Map<string, number>();
  /** 풀별 마지막으로 쓴 조각 순서(부분 재작성). */
  private readonly written = new Map<string, WrittenPool<TreeSlice>>();
  private lastCam: Vec3d | undefined;
  /** 풀 메시 전부(합친 풀은 메시를 나눠 쓴다). */
  private meshes: Mesh[] = [];
  version = 0;

  private readonly merged: boolean;

  constructor(merged: boolean) {
    this.merged = merged;
    this.root.name = 'trees';
  }

  attach(assets: TreeAssets, m: TreeMaterials): void {
    for (const lod of [0, 1] as const) {
      const ids: number[] = [];
      const specs: TreePoolSpec[] = [];
      for (const sp of TREE_SPECIES_IDS) {
        const bark = assets.parts.get(`${sp}:${lod}:bark`);
        const leaf = assets.parts.get(`${sp}:${lod}:leaf`);
        if (!bark || !leaf) continue;
        ids.push(sp);
        specs.push({ name: `trees/${sp}/lod${lod}`, bark, leaf });
      }
      const cap = lod === 0 ? TREE_POOL_CAPACITY.detail : TREE_POOL_CAPACITY.simple;
      // 그림자 = 상세 LOD만(간략·임포스터까지 4단 그림자에 그리면 숲에서 수 ms — 측정).
      const { pools, meshes } = makeTreePools(`trees/lod${lod}`, cap, specs, m, lod === 0, this.merged);
      for (const [i, p] of pools.entries()) this.pools.set(keyOf(ids[i] as number, lod), p);
      this.meshes.push(...meshes);
    }
    const imp = makeTreePool(
      'trees/impostor',
      TREE_POOL_CAPACITY.impostor,
      [{ base: impostorQuad(), material: m.impostor }],
      false,
    );
    this.pools.set('imp', imp);
    this.meshes.push(...imp.meshes);
    this.root.add(...this.meshes);
    for (const k of this.pools.keys()) this.dirty.add(k);
  }

  /** 그릴 블록: L0 셀 블록 전부 + L1(원경) 블록 중 그 자리 L0 셀 나무가 없는 것(M12-T07 — 겹쳐 두 번 그리지 않게). */
  private *active(): Generator<TreeBlock> {
    for (const blocks of this.cells.values())
      for (const b of blocks) if (!b.l0 || !this.cells.has(packCellKey(0, b.l0.ix, b.l0.iz))) yield b;
  }

  private fill(key: string, origin: Readonly<Vec3d>): void {
    const pool = this.pools.get(key);
    if (!pool) return;
    const parts: { s: TreeSlice; b: TreeBlock }[] = [];
    for (const b of this.active())
      for (const [sp, s] of b.species) if (s.band >= 0 && keyOf(sp, s.band) === key) parts.push({ s, b });
    const slices = parts.map((p) => p.s);
    const from = stablePartPrefix(this.written.get(key), slices, origin);
    this.dropped.set(key, writeTreePool(pool, parts, origin, from));
    this.written.set(key, { slices, origin: { ...origin } });
  }

  /** L0 셀이 들어오거나 나가면 그 자리 L1 블록의 풀을 다시 채운다. */
  private touchFar(l0: CellKey): void {
    const { ix, iz } = unpackCellKey(l0);
    for (const blocks of this.cells.values())
      for (const b of blocks)
        if (b.l0?.ix === ix && b.l0.iz === iz)
          for (const [sp, s] of b.species) if (s.band >= 0) this.dirty.add(keyOf(sp, s.band));
  }

  addCell(key: CellKey, originWF: Readonly<Vec3d>, batch: TreeBatch | undefined): void {
    this.removeCell(key);
    if (!batch || batch.count === 0) return;
    const level = unpackCellKey(key).level;
    const blocks = treeBlocksOf(originWF, batch, level === 1 ? 1024 : 256);
    if (level === 1)
      for (const b of blocks) {
        const cx = originWF.x + (b.min[0] + b.max[0]) / 2;
        const cz = originWF.z + (b.min[2] + b.max[2]) / 2;
        b.l0 = { ix: Math.floor(cx / 256), iz: Math.floor(cz / 256) };
      }
    this.cells.set(key, blocks);
    this.version++;
    if (level === 0) this.touchFar(key);
    this.lastCam = undefined;
  }

  removeCell(key: CellKey): void {
    const blocks = this.cells.get(key);
    if (!blocks) return;
    this.cells.delete(key);
    this.version++;
    for (const b of blocks) for (const [sp, s] of b.species) if (s.band >= 0) this.dirty.add(keyOf(sp, s.band));
    if (unpackCellKey(key).level === 0) this.touchFar(key);
  }

  update(cam: Readonly<Vec3d>, origin: Readonly<Vec3d>, force: boolean): boolean {
    const last = this.lastCam;
    if (!last || force || Math.hypot(cam.x - last.x, cam.y - last.y, cam.z - last.z) > LOD_STEP_M) {
      this.lastCam = { ...cam };
      for (const blocks of this.cells.values())
        for (const b of blocks) {
          const d = treeDistanceTo(b, cam);
          for (const [sp, s] of b.species) {
            const band = treeBandOf(d, TREE_EDGES_BY_SPECIES[sp] ?? TREE_EDGES, s.band);
            if (band === s.band) continue;
            if (s.band >= 0) this.dirty.add(keyOf(sp, s.band));
            if (band >= 0) this.dirty.add(keyOf(sp, band));
            s.band = band;
          }
        }
    }
    if (force) for (const k of this.pools.keys()) this.dirty.add(k);
    if (this.dirty.size === 0 || this.pools.size === 0) return false;
    for (const k of this.dirty) this.fill(k, origin);
    this.dirty.clear();
    return true;
  }

  primeForCompile(): () => void {
    const primed = [...this.pools.values()].filter((p) => p.count === 0);
    for (const p of primed) {
      (p.iext.array as Float32Array).set([1, 0, 1, 0], p.base * 4);
      p.setCount(1);
    }
    // 복원 = 다음 update에서 전부 다시 채움(컴파일을 기다리는 동안 채워진 풀을 0으로 되돌리면 정지 카메라에선 영영 비어 있다 — 골든뷰).
    return () => {
      for (const p of primed) p.setCount(0);
      for (const k of this.pools.keys()) this.dirty.add(k);
    };
  }

  *canopySlices(): Generator<CanopySlice> {
    for (const b of this.active())
      for (const s of b.species.values()) yield { ox: b.origin.x, oz: b.origin.z, n: s.n, ipos: s.ipos, iext: s.iext };
  }

  stats(): TreeFieldStats {
    // 그릴 나무 = L0 + 그 자리 L0가 없는 L1(원경) 블록.
    let instances = 0;
    for (const b of this.active()) for (const s of b.species.values()) instances += s.n;
    let visible = 0;
    let pools = 0;
    for (const p of this.pools.values()) {
      visible += p.count;
      if (p.count > 0) pools += p.draws;
    }
    let dropped = 0;
    for (const v of this.dropped.values()) dropped += v;
    return { instances, visible, pools, dropped, ready: this.pools.size > 0 };
  }

  dispose(): void {
    for (const m of this.meshes) {
      m.removeFromParent();
      m.geometry.dispose();
    }
    this.meshes = [];
    this.pools.clear();
    this.cells.clear();
  }
}

/** merged = 수종 풀들을 LOD마다 렌더 객체 2개로 합쳐 그린다(WebGPU, ADR-0124). */
export function createTreeField(merged = false): TreeField {
  return new TreeFieldImpl(merged);
}
