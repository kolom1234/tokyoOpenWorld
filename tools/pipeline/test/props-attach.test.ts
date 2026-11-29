// M12-T10 파사드 부착물(ADR-0113): 실외기·배관 커버·선홈통 — 벽 위 점·바깥 정면, 층 경계 = core facadeFloors(창 아랫변 아래),
// 지면 실외기 = 사유지, 잡거 빌딩 2층 이상·간판 피함, 벽 앞 막힘·비상계단 변 제외, 별도 예산, 결정론, 나무 피함 대상 아님.
import { fileURLToPath } from 'node:url';
import { facadeFloors } from '@sanpo/core';
import { PROP_TYPE } from '@sanpo/tile-format';
import { describe, expect, it } from 'vitest';
import type { BuildingRecord, RoadRecord } from '../src/readers/plateau/types.ts';
import { fireEscapeSite } from '../src/stages/build/overrides/rooftops.ts';
import { AC_H, AC_LIFT_M, ATTACH_TYPE_IDS, attachKind } from '../src/stages/derive/props/attach.ts';
import { type PropCatalog, readCatalog } from '../src/stages/derive/props/context.ts';
import { buildProps, type PropInput } from '../src/stages/derive/props/index.ts';
import { roadIndex } from '../src/stages/derive/roads.ts';

const REPO = fileURLToPath(new URL('../../../', import.meta.url));
const CATALOG = readCatalog(REPO);
/** 렌더 windows.ts WINDOW_SILL.other(층고 비). */
const SILL = 0.32;

const road = (id: string, fn: RoadRecord['function'], x0: number, z0: number, x1: number, z1: number): RoadRecord => ({
  layer: 'roads',
  id,
  roadId: 'r',
  lod: 3,
  function: fn,
  functionCode: fn === 'sidewalk' ? 'TrafficArea:2000' : 'TrafficArea:1000',
  polygonWF: [[x0, 0, z0, x0, 0, z1, x1, 0, z1, x1, 0, z0]],
  source: 'plateau-shibuya',
});
// 길(z 90–110, 보도 89–90)이 건물 앞(+Z)에. 건물 바닥 y = 10.
const ROADS = [road('c', 'carriageway', -50, 90, 306, 110), road('s', 'sidewalk', -50, 89, 306, 90)];

const bldg = (
  gmlId: string,
  usage: string,
  h: number,
  storeys: number,
  x0: number,
  z0: number,
  x1: number,
  z1: number,
) =>
  ({
    layer: 'buildings',
    gmlId,
    buildingId: null,
    lod: 2,
    measuredHeightM: h,
    storeys,
    storeysBelow: 0,
    usage,
    // 지붕 = 비상계단 높이 판정(plateauExtent — 면 범위)용.
    surfaces: [
      { kind: 'ground', ringsWF: [[x0, 10, z0, x1, 10, z0, x1, 10, z1, x0, 10, z1]] },
      { kind: 'roof', ringsWF: [[x0, 10 + h, z0, x0, 10 + h, z1, x1, 10 + h, z1, x1, 10 + h, z0]] },
    ],
    source: 'plateau-shibuya',
  }) as BuildingRecord;

function input(buildings: BuildingRecord[], catalog: PropCatalog = CATALOG): PropInput {
  return {
    catalog,
    cellId: 'L0_0_0',
    ox: 0,
    oz: 0,
    osm: [],
    buildings,
    roads: roadIndex(ROADS),
    inIntersection: () => false,
    inBuilding: () => false,
    surfaceAt: () => 10,
  };
}

function of(out: ReturnType<typeof buildProps>, type: keyof typeof PROP_TYPE): number[][] {
  const b = out.batches.find((x) => x.typeId === PROP_TYPE[type]);
  const r: number[][] = [];
  for (let i = 0; b && i < b.transforms.length; i += 5) r.push(Array.from(b.transforms.subarray(i, i + 5)));
  return r;
}

/** (x, z)가 축 정렬 사각형 [x0, x1] × [z0, z1]의 변 위인가 + 그 변 바깥 법선의 yaw. */
function wallYaw(p: number[], x0: number, z0: number, x1: number, z1: number): number | undefined {
  const [x, , z] = p as [number, number, number];
  const on = (a: number, b: number) => Math.abs(a - b) < 1e-3;
  if (on(z, z0) && x > x0 && x < x1) return Math.atan2(0, -1);
  if (on(z, z1) && x > x0 && x < x1) return Math.atan2(0, 1);
  if (on(x, x0) && z > z0 && z < z1) return Math.atan2(-1, 0);
  if (on(x, x1) && z > z0 && z < z1) return Math.atan2(1, 0);
  return undefined;
}

const angle = (a: number, b: number) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));

describe('facade attachments (M12-T10)', () => {
  // 주택 8채(2층, 7 m), 12 m 간격 — 길가 변 z = 86, 옆집과 4 m 틈.
  const houses = Array.from({ length: 8 }, (_, k) => bldg(`h${k}`, '411', 7, 2, 10 + k * 12, 78, 18 + k * 12, 86));

  it('puts house AC units on a wall, facing out, on the ground or under the 2F window sill, with ducts and drain pipes', () => {
    const out = buildProps(input(houses));
    const ac = of(out, 'acUnit');
    expect(ac.length).toBeGreaterThanOrEqual(8);
    expect(out.stats.attach.ac).toBe(ac.length);
    const { groundH, floorH } = facadeFloors(2, 2, false, 7);
    for (const u of ac) {
      const k = Math.floor(((u[0] as number) - 10) / 12);
      const yaw = wallYaw(u, 10 + k * 12, 78, 18 + k * 12, 86);
      expect(yaw).toBeDefined();
      expect(angle(u[3] as number, yaw as number)).toBeLessThan(1e-4);
      const y = u[1] as number;
      const top = y + AC_H * (u[4] as number);
      if (y < 12) expect(y).toBeCloseTo(10.1, 5);
      else {
        expect(y).toBeCloseTo(10 + groundH + AC_LIFT_M, 4);
        expect(top).toBeLessThanOrEqual(10 + groundH + SILL * floorH);
      }
    }
    const ducts = of(out, 'pipeDuct');
    expect(ducts.length).toBeGreaterThan(0);
    for (const d of ducts) {
      const top = (d[1] as number) + (d[4] as number);
      expect([10 + 2.1, 10 + groundH + 2.1].some((t) => Math.abs(t - top) < 1e-4)).toBe(true);
    }
    const drains = of(out, 'drainPipe');
    expect(drains.length).toBeGreaterThanOrEqual(8);
    for (const d of drains) {
      expect(d[1]).toBeCloseTo(10, 5);
      expect(d[4]).toBeCloseTo(7 - 0.15, 4);
    }
  });

  it('keeps ground units off the sidewalk and is identical across runs', () => {
    const a = buildProps(input(houses));
    expect(buildProps(input(houses)).batches).toEqual(a.batches);
    for (const u of of(a, 'acUnit')) if ((u[1] as number) < 12) expect(u[2] as number).toBeLessThanOrEqual(86 + 1e-3);
  });

  it('stacks mixed-use units from 2F up below each sill, never on the shop floor or next to projecting signs', () => {
    // 상업(402) 18 m·5층: 상점 1층 4.5 m(retail), 뒤 변 z = 60(바깥 −Z) 트인 땅.
    const shop = bldg('s1', '402', 18, 5, 20, 60, 120, 86);
    const out = buildProps(input([shop]));
    const ac = of(out, 'acUnit');
    expect(ac.length).toBeGreaterThan(4);
    const { groundH, floorH } = facadeFloors(3, 5, true, 18);
    const signs = of(out, 'signProjecting');
    for (const u of ac) {
      const above = (u[1] as number) - 10 - groundH;
      expect(above).toBeGreaterThan(0);
      const ly = above - Math.floor(above / floorH) * floorH;
      expect(ly).toBeCloseTo(AC_LIFT_M, 4);
      expect(ly + AC_H * (u[4] as number)).toBeLessThanOrEqual(SILL * floorH);
      for (const s of signs)
        expect(Math.hypot((s[0] as number) - (u[0] as number), (s[2] as number) - (u[2] as number))).toBeGreaterThan(
          1.4,
        );
    }
    expect(ac.some((u) => Math.abs((u[2] as number) - 60) < 1e-3)).toBe(true);
  });

  it('skips walls with a building right in front and the fire-escape wall', () => {
    const shop = bldg('s1', '402', 18, 5, 20, 60, 120, 86);
    // 뒤 변 0.3 m 앞에 다른 건물 → 그 변에 실외기 없음.
    const behind = bldg('n1', '431', 6, 1, 10, 50, 130, 59.7);
    const out = buildProps(input([shop, behind]));
    for (const u of of(out, 'acUnit')) expect(Math.abs((u[2] as number) - 60)).toBeGreaterThan(1e-3);
    // 비상계단이 붙는 건물(gmlId 탐색): 그 변 위 부착물 없음.
    const walls = (x: number, z: number) => x >= 20 && x <= 34 && z >= 60 && z <= 66;
    let found = false;
    for (let k = 0; k < 200 && !found; k++) {
      const b = bldg(`fe${k}`, '402', 12, 4, 20, 60, 34, 66);
      const site = fireEscapeSite(b, [0, 0, 0], walls);
      if (!site) continue;
      found = true;
      const { a, u, L } = site.e;
      const o = buildProps(input([b]));
      for (const t of [...ATTACH_TYPE_IDS]) {
        const batch = o.batches.find((x) => x.typeId === t);
        for (let i = 0; batch && i < batch.transforms.length; i += 5) {
          const [x, z] = [batch.transforms[i] as number, batch.transforms[i + 2] as number];
          const s = (x - a[0]) * u[0] + (z - a[1]) * u[1];
          const off = Math.abs((x - a[0]) * u[1] - (z - a[1]) * u[0]);
          expect(off < 1e-3 && s > 0 && s < L).toBe(false);
        }
      }
    }
    expect(found).toBe(true);
  });

  it('has its own cell budget and kinds', () => {
    const tiny = { ...CATALOG, budget: { ...CATALOG.budget, maxAttachmentsPerCell: 3 } };
    const out = buildProps(input(houses, tiny));
    const n = [...ATTACH_TYPE_IDS].reduce(
      (s, t) => s + (out.batches.find((b) => b.typeId === t)?.transforms.length ?? 0) / 5,
      0,
    );
    expect(n).toBe(3);
    expect(out.stats.attach.trimmed).toBeGreaterThan(0);
    expect(out.stats.trimmed).toBe(0);
    expect([...ATTACH_TYPE_IDS]).toEqual([19, 20, 21]);
    expect(attachKind(2, 7)).toBe('house');
    expect(attachKind(3, 18)).toBe('small');
    expect(attachKind(1, 18)).toBeUndefined();
    expect(attachKind(0, 40)).toBeUndefined();
  });
});
