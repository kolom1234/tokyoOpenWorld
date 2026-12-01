// PLATEAU 지붕 사진 지도(M12-T11): 사진 지붕 건물 판정, 배치(AABB·한 변 하한·올림), 래스터(UV 방향 = 원천 화소, 위 지붕 우선, 수직 면 무시),
// 축소(덮인 표본만), 통계·보정(회색 세계·노출·그늘 완화), push-pull 채우기(빈 곳 = 둘레 색, 덮인 곳 불변), sRGB 바이트.
import { describe, expect, it } from 'vitest';
import type { BuildingRecord, SurfaceRecord } from '../src/readers/plateau/types.ts';
import type { RgbImage } from '../src/stages/derive/facade-measure.ts';
import {
  addStats,
  createRaster,
  createStats,
  downsample,
  drawRoof,
  gradeColor,
  gradeFromStats,
  histMedian,
  isPhotoRoofBuilding,
  pushPullFill,
  type RoofMapImage,
  roofPlacement,
  toSrgbBytes,
} from '../src/stages/derive/roof-map.ts';

/** 8×8 이미지: 4×4 사분면 = 왼쪽 위 빨강·오른쪽 위 초록·왼쪽 아래 파랑·오른쪽 아래 흰색. */
function quadImage(): RgbImage {
  const data = new Uint8Array(8 * 8 * 3);
  for (let y = 0; y < 8; y++)
    for (let x = 0; x < 8; x++) {
      const c = y < 4 ? (x < 4 ? [255, 0, 0] : [0, 255, 0]) : x < 4 ? [0, 0, 255] : [255, 255, 255];
      data.set(c, (y * 8 + x) * 3);
    }
  return { width: 8, height: 8, data };
}
const solid = (rgb: [number, number, number]): RgbImage => ({
  width: 2,
  height: 2,
  data: Uint8Array.from([...rgb, ...rgb, ...rgb, ...rgb]),
});

/** 수평 정사각 지붕 [x0..x1]×[z0..z1] 높이 y — 북쪽(z0) 변이 이미지 위(t = 1). */
function flatRoof(x0: number, x1: number, z0: number, z1: number, y: number): { rings: number[][]; uv: number[][] } {
  // 위에서 볼 때 반시계(법선 +y): (x0,z1) → (x1,z1) → (x1,z0) → (x0,z0)
  return {
    rings: [[x0, y, z1, x1, y, z1, x1, y, z0, x0, y, z0]],
    uv: [[0, 0, 1, 0, 1, 1, 0, 1]],
  };
}

const surf = (kind: SurfaceRecord['kind'], extra: Partial<SurfaceRecord> = {}): SurfaceRecord => ({
  kind,
  ringsWF: [[0, 0, 0, 1, 0, 0, 1, 0, 1]],
  ...extra,
});
const bldg = (surfaces: SurfaceRecord[]): BuildingRecord => ({
  layer: 'buildings',
  gmlId: 'b',
  buildingId: null,
  lod: 2,
  measuredHeightM: 10,
  storeys: 3,
  storeysBelow: 0,
  usage: '401',
  surfaces,
  source: 'plateau-shibuya',
});

describe('roof map (M12-T11)', () => {
  it('photo roof building = every roof surface textured with matching UV rings', () => {
    const tex = { tex: 'a/x.jpg', uv: [[0, 0, 1, 0, 1, 1]] };
    expect(isPhotoRoofBuilding(bldg([surf('roof', tex), surf('wall', tex)]))).toBe(true);
    expect(isPhotoRoofBuilding(bldg([surf('roof', tex), surf('roof')]))).toBe(false);
    expect(isPhotoRoofBuilding(bldg([surf('roof', { tex: 'a/x.jpg', uv: [[0, 0, 1, 0]] })]))).toBe(false);
    expect(isPhotoRoofBuilding(bldg([surf('wall', tex)]))).toBe(false);
  });

  it('placement = square around the roofs AABB, side ≥ 256 m rounded up to 16 m', () => {
    const small = roofPlacement([[[1010, 5, -20, 1110, 5, -20, 1110, 5, 30]]], 1000, 0);
    expect(small).toEqual({ x0: 60 - 128, z0: 5 - 128, side: 256 });
    const big = roofPlacement([[[0, 5, 0, 300, 5, 0, 300, 5, 40]]], 0, 0);
    expect(big?.side).toBe(304);
    expect(big && big.x0 + big.side / 2).toBe(150);
    expect(roofPlacement([], 0, 0)).toBeNull();
  });

  it('rasterizes source pixels with CityGML orientation (t = 0 at the image bottom, north edge = top)', () => {
    const place = { x0: 0, z0: 0, side: 16 };
    const r = createRaster(16);
    drawRoof(r, place, { ...flatRoof(4, 12, 4, 12, 10), image: quadImage() });
    const px = (x: number, z: number) => [...r.rgb.subarray((z * 16 + x) * 3, (z * 16 + x) * 3 + 3)];
    expect(px(5, 5)).toEqual([255, 0, 0]); // 북서 = 이미지 왼쪽 위
    expect(px(10, 5)).toEqual([0, 255, 0]); // 북동
    expect(px(5, 10)).toEqual([0, 0, 255]); // 남서
    expect(px(10, 10)).toEqual([255, 255, 255]);
    expect(r.top[2 * 16 + 2]).toBe(Number.NEGATIVE_INFINITY);
    expect(r.top[8 * 16 + 8]).toBeCloseTo(10);
  });

  it('keeps the highest roof whatever the draw order and skips near-vertical faces', () => {
    const place = { x0: 0, z0: 0, side: 16 };
    for (const order of [0, 1]) {
      const r = createRaster(16);
      const low = { ...flatRoof(0, 10, 0, 10, 10), image: solid([255, 0, 0]) };
      const high = { ...flatRoof(6, 16, 6, 16, 20), image: solid([0, 0, 255]) };
      for (const it of order ? [high, low] : [low, high]) drawRoof(r, place, it);
      expect([...r.rgb.subarray((8 * 16 + 8) * 3, (8 * 16 + 8) * 3 + 3)]).toEqual([0, 0, 255]);
      expect([...r.rgb.subarray((2 * 16 + 2) * 3, (2 * 16 + 2) * 3 + 3)]).toEqual([255, 0, 0]);
    }
    const r = createRaster(16);
    const wall = {
      rings: [[2, 0, 8, 12, 0, 8, 12, 9, 8, 2, 9, 8]],
      uv: [[0, 0, 1, 0, 1, 1, 0, 1]],
      image: solid([9, 9, 9]),
    };
    drawRoof(r, place, wall);
    expect(r.top.every((v) => v === Number.NEGATIVE_INFINITY)).toBe(true);
  });

  it('downsample averages only covered subsamples (no dark edge) and reports cover', () => {
    const r = createRaster(4);
    drawRoof(r, { x0: 0, z0: 0, side: 4 }, { ...flatRoof(0, 1, 0, 4, 5), image: solid([255, 255, 255]) });
    const m = downsample(r, 2);
    expect(m.px).toBe(2);
    expect(m.cover[0]).toBeCloseTo(0.5);
    expect(m.lin[0]).toBeCloseTo(1);
    expect(m.cover[1]).toBe(0);
  });

  it('grade maps channel medians to the target and softens shadows towards it', () => {
    const stats = createStats();
    const m: RoofMapImage = {
      px: 2,
      lin: Float32Array.from([0.2, 0.25, 0.3, 0.2, 0.25, 0.3, 0.2, 0.25, 0.3, 0.05, 0.06, 0.07]),
      cover: Float32Array.from([1, 1, 1, 1]),
    };
    addStats(stats, m);
    expect(stats.n).toBe(4);
    expect(histMedian(stats.hist[0])).toBeCloseTo(0.2, 2);
    const g = gradeFromStats(stats, 0.18);
    const [r, gg, b] = gradeColor(0.2, 0.25, 0.3, g);
    expect(r).toBeCloseTo(gg, 2);
    expect(gg).toBeCloseTo(b, 2);
    expect(0.2126 * r + 0.7152 * gg + 0.0722 * b).toBeCloseTo(0.18, 2);
    const dark = gradeColor(0.05, 0.06, 0.07, g);
    const raw = 0.05 * g.gain[0];
    expect(dark[0]).toBeGreaterThan(raw); // 그늘을 기준 쪽으로 끌어올림
    expect(dark[0]).toBeLessThan(0.18);
  });

  it('push-pull fills empty pixels from nearby roofs and leaves covered pixels untouched', () => {
    const px = 8;
    const m: RoofMapImage = { px, lin: new Float32Array(px * px * 3), cover: new Float32Array(px * px) };
    m.cover[0] = 1;
    m.lin.set([0.5, 0.25, 0.125], 0);
    m.cover[px * px - 1] = 1;
    m.lin.set([0.1, 0.2, 0.3], (px * px - 1) * 3);
    pushPullFill(m);
    expect([...m.lin.subarray(0, 3)]).toEqual([0.5, 0.25, 0.125]);
    expect(m.lin[(px * px - 1) * 3 + 2]).toBeCloseTo(0.3);
    for (let o = 0; o < px * px; o++) expect((m.lin[o * 3 + 1] as number) > 0).toBe(true);
    expect(m.lin[1 * 3]).toBeCloseTo(0.5); // 이웃 = 가까운 지붕 색
    expect([...toSrgbBytes({ px: 1, lin: Float32Array.from([0, 0.5, 1]), cover: Float32Array.from([1]) })]).toEqual([
      0, 188, 255,
    ]);
  });
});
