// 파사드 부착물(M12-T10, ADR-0113): 주택·잡거 빌딩 벽 — 실외기(19, 층 바닥 브래킷 또는 지면 받침)·배관 커버(20, 실내기 관통까지 세로)·선홈통(21, 모서리 세로).
// 높이 = core facadeFloors(렌더 facadeGrid와 같은 층 경계) → 실외기 윗면이 창 아랫변(층고 × 0.32) 아래. 비상계단 변(ADR-0055)·벽 앞이 막힌 곳은 건너뛰고,
// 지면 실외기는 사유지('none')에만(보도·차도 X, 충돌 상자). 소품과 별개 셀 예산(catalog budget.maxAttachmentsPerCell). 결정론 = rngFor(c, 'attach', gmlId). see ADR-0113
import { facadeFloors, type Rng } from '@sanpo/core';
import { AC_UNIT_SIZE, JCOL_MATERIAL, PROP_TYPE } from '@sanpo/tile-format';
import type { BuildingRecord } from '../../../readers/plateau/types.ts';
import { floorsOf, heightOf, minY } from '../../build/buildings-mesh.ts';
import { FACADE_CLASS, FACADE_FLAG, facadeParams } from '../../build/facade-params.ts';
import { fireEscapeSite } from '../../build/overrides/rooftops.ts';
import { owns, type PlaceCtx, rngFor, type V2, yawOf } from './context.ts';
import { type Walls, wallTest } from './vending.ts';

/** 실외기 몸체(m, tile-format AC_UNIT_SIZE — 렌더 모델과 공유): 폭·높이·벽에서 앞면까지. */
export const { w: AC_W, h: AC_H, front: AC_FRONT } = AC_UNIT_SIZE;
/** 층 바닥 → 브래킷 실외기 바닥, 지면 → 받침 위 바닥(m). */
export const AC_LIFT_M = 0.15;
const AC_GROUND_M = 0.1;
/** 실내기 관통 높이(층 바닥 기준 m) — 배관 커버 위끝. */
const INDOOR_M = 2.1;
/** 배관 커버 = 실외기 중심에서 옆으로(m). */
const DUCT_SIDE_M = 0.52;
/** 실외기 중심 ↔ 변 끝 여유(m). */
const EDGE_MARGIN_M = 0.65;
/** 잡거 빌딩: 실외기 열 확률(뒤·옆 벽 / 길가 벽 — 길가는 간판 자리), 층마다 확률. */
const SMALL_BACK_P = 0.55;
const SMALL_STREET_P = 0.2;
const SMALL_FLOOR_P = 0.75;
export const DEFAULT_ATTACH_BUDGET = 4000;
export const ATTACH_TYPE_IDS: ReadonlySet<number> = new Set([
  PROP_TYPE.acUnit,
  PROP_TYPE.pipeDuct,
  PROP_TYPE.drainPipe,
]);

export interface AttachStats {
  ac: number;
  ducts: number;
  drains: number;
  /** 셀 예산을 넘어 버린 부착물. */
  trimmed: number;
}

interface State {
  left: number;
  stats: AttachStats;
}

/** 건물 층 격자(WF y): base = 최저 정점, h = 파사드 높이, 층 k 바닥 = floorY(k). */
interface Geo {
  base: number;
  h: number;
  floors: number;
  groundH: number;
  floorH: number;
}

interface WallEdge {
  a: V2;
  u: V2;
  n: V2;
  L: number;
  street: boolean;
}

const floorY = (g: Geo, k: number): number => g.base + (k === 0 ? 0 : g.groundH + (k - 1) * g.floorH);
const at = (e: WallEdge, t: number, out = 0): V2 => [
  e.a[0] + e.u[0] * t + e.n[0] * out,
  e.a[1] + e.u[1] * t + e.n[1] * out,
];

function geoOf(b: BuildingRecord): { cls: number; g: Geo } {
  const h = heightOf(b);
  const floors = floorsOf(b, h);
  const [cls, , , flags] = facadeParams({ id: b.gmlId, usage: b.usage, heightM: h, floors });
  const f = facadeFloors(cls, floors, (flags & FACADE_FLAG.retail) !== 0, h);
  return { cls, g: { base: minY(b), h, floors, ...f } };
}

/** 주택(3–13 m) · 잡거 빌딩(상업·업무 6–25 m). 맨션은 발코니 셰이더(ADR-0055), 큰 건물·공공·공장은 없음. */
export function attachKind(cls: number, h: number): 'house' | 'small' | undefined {
  if (cls === FACADE_CLASS.house) return h >= 3 && h <= 13 ? 'house' : undefined;
  if (cls === FACADE_CLASS.commercial || cls === FACADE_CLASS.office) return h >= 6 && h <= 25 ? 'small' : undefined;
  return undefined;
}

/** 지면 링의 벽 변(길이 ≥ 1.5 m, 비상계단 변 제외) + 길가 여부(바깥 3 m에 보도·차도). */
function wallEdges(c: PlaceCtx, ring: readonly number[], skip: V2 | undefined): WallEdge[] {
  const cnt = ring.length / 3;
  let area = 0;
  for (let i = 0; i < cnt; i++) {
    const j = (i + 1) % cnt;
    area +=
      (ring[i * 3] as number) * (ring[j * 3 + 2] as number) - (ring[j * 3] as number) * (ring[i * 3 + 2] as number);
  }
  const sgn = area > 0 ? 1 : -1;
  const out: WallEdge[] = [];
  for (let i = 0; i < cnt; i++) {
    const j = (i + 1) % cnt;
    const a: V2 = [ring[i * 3] as number, ring[i * 3 + 2] as number];
    const v: V2 = [(ring[j * 3] as number) - a[0], (ring[j * 3 + 2] as number) - a[1]];
    const L = Math.hypot(v[0], v[1]);
    if (L < 2 * EDGE_MARGIN_M + 0.2 || (skip && a[0] === skip[0] && a[1] === skip[1])) continue;
    const u: V2 = [v[0] / L, v[1] / L];
    const n: V2 = [u[1] * sgn, -u[0] * sgn];
    const m: V2 = [a[0] + v[0] / 2 + n[0] * 3, a[1] + v[1] / 2 + n[1] * 3];
    out.push({ a, u, n, L, street: c.roads.classify(m[0], m[1]) !== 'none' });
  }
  return out;
}

function put(
  c: PlaceCtx,
  s: State,
  type: 'acUnit' | 'pipeDuct' | 'drainPipe',
  p: V2,
  yaw: number,
  scale: number,
  y: number,
) {
  if (!owns(c, p)) return false;
  if (s.left <= 0) {
    s.stats.trimmed++;
    return false;
  }
  s.left--;
  const id = PROP_TYPE[type];
  const list = c.out.get(id) ?? [];
  list.push(p[0] - c.ox, y, p[1] - c.oz, yaw, scale);
  c.out.set(id, list);
  return true;
}

/** 벽 앞 상자(폭 ±half, 깊이 front)가 건물 밖인가 — 다른 건물·자기 벽에 박히지 않게. */
function clear(blocked: Walls, e: WallEdge, t: number, front: number, half: number): boolean {
  for (const [du, dn] of [
    [0, front],
    [-half, front],
    [half, front],
    [-half, 0.12],
    [half, 0.12],
  ] as const) {
    const q = at(e, t + du, dn);
    if (blocked(q[0], q[1])) return false;
  }
  return true;
}

/** 실외기 1대(level 0 = 지면 받침, ≥ 1 = 그 층 바닥 + 0.15 m 브래킷). 반환 = 놓은 바닥 높이(WF) 또는 undefined. */
function acUnitAt(c: PlaceCtx, s: State, blocked: Walls, e: WallEdge, t: number, level: number, g: Geo, scale: number) {
  if (!clear(blocked, e, t, AC_FRONT * scale + 0.1, (AC_W / 2) * scale)) return undefined;
  let y = floorY(g, level) + AC_LIFT_M;
  if (level === 0) {
    const m = at(e, t, 0.22);
    if (c.roads.classify(m[0], m[1]) !== 'none' || c.inIntersection(m[0], m[1])) return undefined;
    const sy = c.surfaceAt(m[0] - c.ox, m[1] - c.oz);
    if (sy === undefined) return undefined;
    y = sy + AC_GROUND_M;
  }
  if (y + AC_H * scale > g.base + g.h - 1) return undefined;
  const yaw = yawOf(e.n);
  if (!put(c, s, 'acUnit', at(e, t), yaw, scale, y)) return undefined;
  s.stats.ac++;
  if (level === 0) {
    const m = at(e, t, 0.22 * scale);
    c.colliders.push({
      kind: 'box',
      layer: 0,
      material: JCOL_MATERIAL.metal,
      flags: 0,
      quat: [0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2)],
      posLocal: [m[0] - c.ox, y - AC_GROUND_M / 2 + (AC_H * scale) / 2, m[1] - c.oz],
      halfExtents: [(AC_W / 2) * scale, (AC_H * scale + AC_GROUND_M) / 2, 0.14 * scale],
    });
  }
  return y;
}

/** 배관 커버(벽에 붙은 세로 상자): t 위치 y0 → y1. */
function ductAt(c: PlaceCtx, s: State, e: WallEdge, t: number, y0: number, y1: number): void {
  if (t < 0.15 || t > e.L - 0.15 || y1 - y0 < 0.3) return;
  if (put(c, s, 'pipeDuct', at(e, t), yawOf(e.n), y1 - y0, y0)) s.stats.ducts++;
}

/** 선홈통: 가장 긴 변 모서리(0.15 m 안쪽) 지면 → 지붕 − 0.15 m. */
function drainsAt(c: PlaceCtx, s: State, blocked: Walls, g: Geo, edges: readonly WallEdge[], rng: Rng, count: number) {
  const e = edges.reduce<WallEdge | undefined>((a, q) => (!a || q.L > a.L ? q : a), undefined);
  if (!e) return;
  const ends = rng.next() < 0.5 ? [0.15, e.L - 0.15] : [e.L - 0.15, 0.15];
  for (const t of ends.slice(0, count)) {
    const p = at(e, t);
    const f = at(e, t, 0.2);
    if (blocked(f[0], f[1])) continue;
    const y0 = Math.max(g.base, c.surfaceAt(p[0] - c.ox, p[1] - c.oz) ?? g.base);
    const top = g.base + g.h - 0.15;
    if (top - y0 >= 2 && put(c, s, 'drainPipe', p, yawOf(e.n), top - y0, y0)) s.stats.drains++;
  }
}

/** 주택: 실외기 1–3대(뒤·옆 벽 70 %, 2층 브래킷 45 %) + 실내기까지 배관 커버, 선홈통 1–2. */
function placeHouse(c: PlaceCtx, s: State, blocked: Walls, g: Geo, edges: readonly WallEdge[], rng: Rng): void {
  const backs = edges.filter((e) => !e.street);
  const fronts = edges.filter((e) => e.street);
  const units = 1 + (rng.next() < 0.6 ? 1 : 0) + (rng.next() < 0.25 ? 1 : 0);
  const taken: [WallEdge, number, number][] = [];
  for (let k = 0; k < units; k++) {
    const pool = (rng.next() < 0.7 && backs.length > 0) || fronts.length === 0 ? backs : fronts;
    const e = pool[Math.floor(rng.next() * pool.length)];
    const t = EDGE_MARGIN_M + rng.next() * ((e?.L ?? 0) - 2 * EDGE_MARGIN_M);
    const level = g.floors >= 2 && rng.next() < 0.45 ? 1 : 0;
    const room = level === 1 || (g.floors >= 2 && rng.next() < 0.4) ? 1 : 0;
    const scale = 0.92 + rng.next() * 0.16;
    const side = rng.next() < 0.5 ? -1 : 1;
    if (!e || taken.some(([q, tq, lq]) => q === e && lq === level && Math.abs(tq - t) < AC_W + 0.3)) continue;
    const y = acUnitAt(c, s, blocked, e, t, level, g, scale);
    if (y === undefined) continue;
    taken.push([e, t, level]);
    ductAt(c, s, e, t + side * DUCT_SIDE_M * scale, y + 0.3 * scale, floorY(g, room) + INDOOR_M);
  }
  drainsAt(c, s, blocked, g, edges, rng, 1 + (rng.next() < 0.5 ? 1 : 0));
}

/** 잡거 빌딩: 2층 이상 층마다 실외기 열(뒤·옆 벽 55 %, 길가 20 % — 돌출 간판 1.4 m 안 피함) + 열마다 세로 배관 커버, 선홈통 1. */
function placeSmall(
  c: PlaceCtx,
  s: State,
  blocked: Walls,
  g: Geo,
  edges: readonly WallEdge[],
  signs: readonly V2[],
  rng: Rng,
) {
  for (const e of edges) {
    const p = e.street ? SMALL_STREET_P : SMALL_BACK_P;
    for (let t = EDGE_MARGIN_M + rng.next() * 1.5; t < e.L - EDGE_MARGIN_M; t += 2.6 + rng.next() * 1.6) {
      const scale = 0.94 + rng.next() * 0.12;
      const side = rng.next() < 0.5 ? -1 : 1;
      if (rng.next() >= p) continue;
      const w = at(e, t);
      if (e.street && signs.some((q) => Math.hypot(q[0] - w[0], q[1] - w[1]) < 1.4)) continue;
      let lo = Number.POSITIVE_INFINITY;
      let top = -1;
      for (let k = 1; k < g.floors; k++) {
        if (rng.next() >= SMALL_FLOOR_P) continue;
        const y = acUnitAt(c, s, blocked, e, t, k, g, scale);
        if (y === undefined) continue;
        lo = Math.min(lo, y);
        top = k;
      }
      if (top >= 1) ductAt(c, s, e, t + side * DUCT_SIDE_M * scale, lo + 0.3 * scale, floorY(g, top) + INDOOR_M);
    }
  }
  drainsAt(c, s, blocked, g, edges, rng, 1);
}

const groundRings = (b: BuildingRecord): number[][] =>
  b.surfaces
    .filter((q) => q.kind === 'ground' && (q.ringsWF[0]?.length ?? 0) >= 9)
    .map((q) => q.ringsWF[0] as number[]);

export function placeAttachments(c: PlaceCtx, buildings: readonly BuildingRecord[]): AttachStats {
  const s: State = {
    left: c.catalog.budget.maxAttachmentsPerCell ?? DEFAULT_ATTACH_BUDGET,
    stats: { ac: 0, ducts: 0, drains: 0, trimmed: 0 },
  };
  const walls = wallTest(buildings);
  const blocked: Walls = (x, z) => walls(x, z) || (c.inFootprint?.(x, z) ?? false);
  const sp = c.out.get(PROP_TYPE.signProjecting) ?? [];
  const signs: V2[] = [];
  for (let i = 0; i < sp.length; i += 5) signs.push([(sp[i] as number) + c.ox, (sp[i + 2] as number) + c.oz]);
  for (const b of buildings) {
    const { cls, g } = geoOf(b);
    const kind = attachKind(cls, g.h);
    if (!kind) continue;
    const esc = fireEscapeSite(b, [0, 0, 0], walls)?.e.a;
    const edges = groundRings(b).flatMap((r) => wallEdges(c, r, esc));
    if (edges.length === 0) continue;
    const rng = rngFor(c, 'attach', b.gmlId);
    if (kind === 'house') placeHouse(c, s, blocked, g, edges, rng);
    else placeSmall(c, s, blocked, g, edges, signs, rng);
  }
  return s.stats;
}
