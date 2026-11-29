// 소품 배치 공용(M05-T03): 카탈로그(content/props/catalog.json), 배치 문맥(셀 소유·표면 높이·결정론 난수), 인스턴스·콜라이더 모으기.
// 인스턴스 = (x, y, z, yaw, scale) 셀 로컬, yaw = +Y축 반시계(0 = 정면 −Z… 렌더 모델 규약: 로컬 +Z = 정면, yaw = atan2(fx, fz)). see ADR-0051
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRng, hash32, type Rng, WORLD_SEED } from '@sanpo/core';
import { JCOL_MATERIAL, type JcolShape, PROP_TYPE, type PropBatch, type PropTypeName } from '@sanpo/tile-format';
import type { RoadIndex } from '../roads.ts';
import type { SignalPlanRules, SignalPlanSite, SignalSite } from './signal-sites.ts';

export type ColliderSpec =
  | { kind: 'cylinder'; halfHeight: number; radius: number; material: keyof typeof JCOL_MATERIAL }
  | { kind: 'box'; halfExtents: [number, number, number]; material: keyof typeof JCOL_MATERIAL };

export interface PropSpec {
  collider?: ColliderSpec;
  place?: Record<string, unknown>;
}

export interface PropCatalog {
  types: Record<PropTypeName, PropSpec>;
  /** maxAttachmentsPerCell = 파사드 부착물 셀 예산(M12-T10, 없으면 4,000 — 소품 예산과 별개). */
  budget: { maxInstancesPerCell: number; maxAttachmentsPerCell?: number };
  /** 신호 계획 사이트(content/sim/signal-plans.json sites — M06-T02). 없으면 전부 기본 계획. */
  signalSites?: SignalPlanSite[];
  /** 계획 규칙(주기·연동·minor 계획 번호 — ADR-0069). 없으면 기본 120 s·0번만 연동. */
  signalRules?: SignalPlanRules;
}

interface SignalPlansFile {
  plans: { name: string; coordinated?: boolean; phases: { durS: number }[] }[];
  sites: { name: string; centerWF: [number, number]; radiusM: number; plan: string }[];
}

export function readCatalog(repoRoot: string): PropCatalog {
  const cat = JSON.parse(readFileSync(join(repoRoot, 'content/props/catalog.json'), 'utf8')) as PropCatalog;
  const f = join(repoRoot, 'content/sim/signal-plans.json');
  if (!existsSync(f)) return cat;
  const sp = JSON.parse(readFileSync(f, 'utf8')) as SignalPlansFile;
  const index = (name: string) =>
    Math.max(
      0,
      sp.plans.findIndex((p) => p.name === name),
    );
  const minor = sp.plans.findIndex((p) => p.name === 'minor');
  return {
    ...cat,
    signalSites: sp.sites.map((s) => ({ centerWF: s.centerWF, radiusM: s.radiusM, plan: index(s.plan) })),
    signalRules: {
      cycles: sp.plans.map((p) => p.phases.reduce((t, ph) => t + ph.durS, 0)),
      coordinated: sp.plans.map((p, i) => p.coordinated ?? i === 0),
      ...(minor > 0 ? { minorPlan: minor } : {}),
    },
  };
}

export type V2 = [number, number];

export interface PlaceCtx {
  catalog: PropCatalog;
  cellId: string;
  /** 셀 원점 WF. 입력 좌표는 WF, 출력은 셀 로컬. */
  ox: number;
  oz: number;
  roads: RoadIndex;
  /** 표면 높이(셀 로컬): 보도 = 보도 윗면, 그 밖 = 지형 메시. */
  surfaceAt: (x: number, z: number) => number | undefined;
  inIntersection: (x: number, z: number) => boolean;
  /** 신호 사이트(가까운 교차로 — M06-T02). 없으면 신호 코드 0(옛 빌드와 같음). */
  signalSite?: (p: V2, fallback: { center: V2; axis: number }) => SignalSite;
  /** 건물 발자국 안(WF, 셀 + 여유 창). */
  inBuilding: (x: number, z: number) => boolean;
  /** 건물 지면 링 정밀 시험(WF) — 연석·차도 정착(curb.ts)용. 없으면 inBuilding. */
  inFootprint?: (x: number, z: number) => boolean;
  out: Map<number, number[]>;
  colliders: JcolShape[];
  /** 남은 예산(인스턴스). 0이면 place가 거절하고 trimmed를 센다 — 배치 순서 = 우선순위. */
  left: number;
  trimmed: number;
}

/** 결정론 난수: hash32(WORLD_SEED, cellId, 'props', 층, 번호) — CLAUDE.md 규칙 10. */
export function rngFor(c: PlaceCtx, layer: string, index: number | string): Rng {
  return createRng(hash32(WORLD_SEED, c.cellId, 'props', layer, index));
}

export function owns(c: PlaceCtx, p: V2): boolean {
  return p[0] >= c.ox && p[0] < c.ox + 256 && p[1] >= c.oz && p[1] < c.oz + 256;
}

/** 정면 방향(WF xz) → yaw(로컬 +Z가 그 방향을 보게). */
export const yawOf = (f: V2): number => Math.atan2(f[0], f[1]);

/** 인스턴스 1개 + 콜라이더(카탈로그). 소유·높이 없으면 건너뛴다. yAt = 셀 로컬 높이 지정(간판 — 없으면 표면). 반환 = 놓았는지. */
/** stored = 5번째 칸에 쓸 값(신호 종류 = 현시 코드, 기본 = scale). 충돌체는 scale로. */
export function place(
  c: PlaceCtx,
  type: PropTypeName,
  p: V2,
  yaw: number,
  scale = 1,
  yAt?: number,
  stored = scale,
): boolean {
  if (!owns(c, p)) return false;
  const lx = p[0] - c.ox;
  const lz = p[1] - c.oz;
  const y = yAt ?? c.surfaceAt(lx, lz);
  if (y === undefined) return false;
  if (c.left <= 0) {
    c.trimmed++;
    return false;
  }
  c.left--;
  const id = PROP_TYPE[type];
  const list = c.out.get(id) ?? [];
  list.push(lx, y, lz, yaw, stored);
  c.out.set(id, list);
  const col = c.catalog.types[type]?.collider;
  if (col) c.colliders.push(colliderShape(col, lx, y, lz, yaw, scale));
  return true;
}

function colliderShape(col: ColliderSpec, x: number, y: number, z: number, yaw: number, s: number): JcolShape {
  const q: [number, number, number, number] = [0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2)];
  const base = { layer: 0, material: JCOL_MATERIAL[col.material], flags: 0, quat: q };
  if (col.kind === 'cylinder')
    return {
      ...base,
      kind: 'cylinder',
      posLocal: [x, y + col.halfHeight * s, z],
      halfHeight: col.halfHeight * s,
      radius: col.radius * s,
    };
  const [hx, hy, hz] = col.halfExtents;
  return { ...base, kind: 'box', posLocal: [x, y + hy * s, z], halfExtents: [hx * s, hy * s, hz * s] };
}

export function batchesOf(out: Map<number, number[]>): PropBatch[] {
  return [...out]
    .filter(([, v]) => v.length > 0)
    .sort((a, b) => a[0] - b[0])
    .map(([typeId, v]) => ({ typeId, transforms: Float32Array.from(v) }));
}

/** 도로 조각 사이 실틈 허용(m) — 이보다 얇은 무분류(none) 틈은 차도가 이어진다고 본다(curb.ts SOLID_M과 같은 값, ADR-0068). */
const SLIVER_M = 0.75;

/**
 * 점 p에서 방향 v로 차도가 끝나는 거리(m, 0.25 m 행진 + 이분 5회 ≈ 8 mm, ≤ max). PLATEAU 차도 조각 사이 실틈(무분류, < SLIVER_M)은 건너뛴다
 * — 전주가 실틈을 가장자리로 보고 차도 한가운데에 서던 것(M07 사전 ⓪). 교통섬·보도(walk)는 얇아도 가장자리.
 */
export function toRoadEdge(c: Pick<PlaceCtx, 'roads'>, p: V2, v: V2, max = 15): number {
  const at = (s: number) => c.roads.classify(p[0] + v[0] * s, p[1] + v[1] * s);
  const road = (s: number): boolean => {
    const k = at(s);
    return k === 'road' || (k === 'none' && at(s + SLIVER_M) === 'road');
  };
  let s = 0;
  while (s < max && road(s + 0.25)) s += 0.25;
  if (s >= max) return max;
  let hi = s + 0.25;
  for (let k = 0; k < 5; k++) {
    const mid = (s + hi) / 2;
    if (road(mid)) s = mid;
    else hi = mid;
  }
  return s;
}

/** p 둘레(≤ r m)에서 가장 가까운 차도 방향(단위, 없으면 undefined) — 소품 정면을 차도 쪽으로. */
export function towardRoad(c: PlaceCtx, p: V2, r = 8): V2 | undefined {
  for (let d = 0.5; d <= r; d += 0.5) {
    for (let k = 0; k < 16; k++) {
      const a = (k / 16) * 2 * Math.PI;
      const q: V2 = [Math.cos(a), Math.sin(a)];
      if (c.roads.classify(p[0] + q[0] * d, p[1] + q[1] * d) === 'road') return q;
    }
  }
  return undefined;
}
