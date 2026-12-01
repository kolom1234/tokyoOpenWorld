// PLATEAU 지붕 사진 알베도 지도(M12-T11, B1 — ADR-0114): 셀 소속 "사진 지붕" 건물(지붕 면 전부 텍스처)의 지붕을 위에서 본 정사각 지도로 굽는 순수 함수.
// 래스터(XZ 투영 삼각형·UV 무게중심 보간·초표본·위 지붕 우선) → 축소(덮인 표본만 평균) → 통계(채널·휘도 히스토그램)
// → 보정(회색 세계 WB·노출·그늘 대비 완화) → 빈 곳 채우기(push-pull). 이미지 디코드·KTX2 인코드는 cli-roofs.ts(컨테이너).
import { triangulateRings } from '../../lib/triangulate.ts';
import type { BuildingRecord, RingsWF, SurfaceRecord } from '../../readers/plateau/types.ts';
import type { RgbImage } from './facade-measure.ts';

/** 지도 한 변 화소(KTX2 기본 레벨 — 런타임 배열 층 크기와 같아야 한다). */
export const ROOF_MAP_PX = 1024;
/** 래스터 초표본(한 변) — ss×ss 상자 평균으로 줄인다. */
export const ROOF_SS = 2;
/** 지도 한 변 하한(m) — 0.25 m/px보다 촘촘하게 굽지 않는다(원천 p50 0.15 m/px). */
export const ROOF_MIN_SIDE_M = 256;
/** 한 변 올림 단위(m). */
export const ROOF_SIDE_STEP_M = 16;
/** AABB 바깥 여유(m) — 지붕 경계 화소가 지도 가장자리에서 잘리지 않게. */
const ROOF_MARGIN_M = 2;
/** 위에서 거의 안 보이는 면(|법선 y| 미만)은 그리지 않는다. */
const MIN_UP = 0.2;
/** 무게중심 안쪽 판정 여유(공유 변 틈 방지). */
const EDGE_EPS = 1e-7;
/** 통계 히스토그램 칸 수(선형 0..1). */
const BINS = 1024;

const luma = (r: number, g: number, b: number): number => 0.2126 * r + 0.7152 * g + 0.0722 * b;
const SRGB_LUT = Float32Array.from({ length: 256 }, (_, i) => {
  const c = i / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
});
const toSrgb = (l: number): number => {
  const c = Math.min(Math.max(l, 0), 1);
  return c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055;
};

const roofUvOk = (s: SurfaceRecord): boolean =>
  !!s.tex &&
  !!s.uv &&
  s.uv.length === s.ringsWF.length &&
  s.ringsWF.every((r, i) => (s.uv?.[i]?.length ?? -1) * 3 === r.length * 2);

/** 지붕 면이 1개 이상이고 모두 텍스처·링별 UV(정점 수 일치)를 가진 건물 = 지도로 굽는 "사진 지붕" 건물. */
export function isPhotoRoofBuilding(b: BuildingRecord): boolean {
  const roofs = b.surfaces.filter((s) => s.kind === 'roof');
  return roofs.length > 0 && roofs.every(roofUvOk);
}

/** 지도 배치(셀 로컬 m = WF − originWF): 서북 모서리 (x0, z0), 한 변 side. */
export interface RoofPlacement {
  x0: number;
  z0: number;
  side: number;
}

/** 지붕 링들(WF)의 XZ AABB → 정사각 배치: 한 변 = max(256, 올림(긴 변 + 2·여유, 16 m)), 중심 = AABB 중심(1/64 m 격자). */
export function roofPlacement(rings: readonly RingsWF[], originX: number, originZ: number): RoofPlacement | null {
  let x0 = Number.POSITIVE_INFINITY;
  let x1 = Number.NEGATIVE_INFINITY;
  let z0 = Number.POSITIVE_INFINITY;
  let z1 = Number.NEGATIVE_INFINITY;
  for (const rs of rings)
    for (const r of rs)
      for (let i = 0; i + 2 < r.length; i += 3) {
        const x = (r[i] as number) - originX;
        const z = (r[i + 2] as number) - originZ;
        x0 = Math.min(x0, x);
        x1 = Math.max(x1, x);
        z0 = Math.min(z0, z);
        z1 = Math.max(z1, z);
      }
  if (!(x1 >= x0 && z1 >= z0)) return null;
  const extent = Math.max(x1 - x0, z1 - z0) + 2 * ROOF_MARGIN_M;
  const side = Math.max(ROOF_MIN_SIDE_M, Math.ceil(extent / ROOF_SIDE_STEP_M) * ROOF_SIDE_STEP_M);
  const q = (v: number) => Math.round(v * 64) / 64;
  return { x0: q((x0 + x1) / 2 - side / 2), z0: q((z0 + z1) / 2 - side / 2), side };
}

/** 래스터 입력: 지붕 면 1개(링 = 셀 로컬 xyz, UV = 같은 정점 순서 — CityGML t = 0이 이미지 아래)와 그 텍스처. */
export interface RoofItem {
  rings: RingsWF;
  uv: readonly (readonly number[])[];
  image: RgbImage;
}

/** 초표본 래스터(한 변 size = px·ss): sRGB 바이트 + 위 지붕 높이(빈 곳 = −∞). */
export interface RoofRaster {
  size: number;
  rgb: Uint8Array;
  top: Float32Array;
}

export function createRaster(size: number): RoofRaster {
  return {
    size,
    rgb: new Uint8Array(size * size * 3),
    top: new Float32Array(size * size).fill(Number.NEGATIVE_INFINITY),
  };
}

/** 텍스처 쌍선형 표본(sRGB 바이트 그대로) → out[o..o+2]. UV 밖은 가장자리로 고정. */
function sampleBilinear(img: RgbImage, u: number, v: number, out: Uint8Array, o: number): void {
  const fx = Math.min(Math.max(u * img.width - 0.5, 0), img.width - 1);
  const fy = Math.min(Math.max((1 - v) * img.height - 0.5, 0), img.height - 1);
  const xa = Math.floor(fx);
  const ya = Math.floor(fy);
  const xb = Math.min(xa + 1, img.width - 1);
  const yb = Math.min(ya + 1, img.height - 1);
  const tx = fx - xa;
  const ty = fy - ya;
  const d = img.data;
  for (let c = 0; c < 3; c++) {
    const top =
      (d[(ya * img.width + xa) * 3 + c] as number) * (1 - tx) + (d[(ya * img.width + xb) * 3 + c] as number) * tx;
    const bot =
      (d[(yb * img.width + xa) * 3 + c] as number) * (1 - tx) + (d[(yb * img.width + xb) * 3 + c] as number) * tx;
    out[o + c] = Math.round(top * (1 - ty) + bot * ty);
  }
}

/** 래스터 좌표 정점: x·z = 화소 단위, y = 높이(m), u·v = 텍스처. */
type RasterVertex = readonly [x: number, y: number, z: number, u: number, v: number];

function drawTriangle(r: RoofRaster, a: RasterVertex, b: RasterVertex, c: RasterVertex, img: RgbImage): void {
  const area = (b[0] - a[0]) * (c[2] - a[2]) - (b[2] - a[2]) * (c[0] - a[0]);
  if (Math.abs(area) < 1e-9) return;
  const x0 = Math.max(0, Math.floor(Math.min(a[0], b[0], c[0])));
  const x1 = Math.min(r.size - 1, Math.ceil(Math.max(a[0], b[0], c[0])));
  const z0 = Math.max(0, Math.floor(Math.min(a[2], b[2], c[2])));
  const z1 = Math.min(r.size - 1, Math.ceil(Math.max(a[2], b[2], c[2])));
  for (let pz = z0; pz <= z1; pz++)
    for (let px = x0; px <= x1; px++) {
      const x = px + 0.5;
      const z = pz + 0.5;
      const wa = ((b[0] - x) * (c[2] - z) - (b[2] - z) * (c[0] - x)) / area;
      const wb = ((c[0] - x) * (a[2] - z) - (c[2] - z) * (a[0] - x)) / area;
      const wc = 1 - wa - wb;
      if (wa < -EDGE_EPS || wb < -EDGE_EPS || wc < -EDGE_EPS) continue;
      const i = pz * r.size + px;
      const y = wa * a[1] + wb * b[1] + wc * c[1];
      if (y <= (r.top[i] as number)) continue;
      r.top[i] = y;
      sampleBilinear(img, wa * a[3] + wb * b[3] + wc * c[3], wa * a[4] + wb * b[4] + wc * c[4], r.rgb, i * 3);
    }
}

/** 지붕 면 1개를 래스터에 그린다(XZ 투영, 화소 중심 표본, 더 높은 지붕만 덮어씀). 외곽 링이 퇴화면 건너뜀. */
export function drawRoof(r: RoofRaster, place: RoofPlacement, item: RoofItem): void {
  if ((item.rings[0]?.length ?? 0) < 9) return;
  const keep = item.rings.map((_, i) => i).filter((i) => (item.rings[i]?.length ?? 0) >= 9);
  const tri = triangulateRings(keep.map((i) => item.rings[i] as number[]));
  if (!tri || Math.abs(tri.normal[1]) < MIN_UP) return;
  const uv = keep.flatMap((i) => [...(item.uv[i] ?? [])]);
  const k = r.size / place.side;
  const v = tri.vertices;
  const at = (j: number): RasterVertex => [
    ((v[j * 3] as number) - place.x0) * k,
    v[j * 3 + 1] as number,
    ((v[j * 3 + 2] as number) - place.z0) * k,
    uv[j * 2] as number,
    uv[j * 2 + 1] as number,
  ];
  for (let t = 0; t + 2 < tri.triangles.length; t += 3)
    drawTriangle(
      r,
      at(tri.triangles[t] as number),
      at(tri.triangles[t + 1] as number),
      at(tri.triangles[t + 2] as number),
      item.image,
    );
}

/** 지도(px²): 선형 RGB + 덮인 표본 비율(0..1). */
export interface RoofMapImage {
  px: number;
  lin: Float32Array;
  cover: Float32Array;
}

/** ss배 래스터 → 지도: 덮인 초표본만 선형 평균(지붕 가장자리에 빈 곳 색이 섞이지 않게). */
export function downsample(r: RoofRaster, ss: number): RoofMapImage {
  const px = r.size / ss;
  const lin = new Float32Array(px * px * 3);
  const cover = new Float32Array(px * px);
  for (let j = 0; j < px; j++)
    for (let i = 0; i < px; i++) {
      let n = 0;
      let sr = 0;
      let sg = 0;
      let sb = 0;
      for (let dz = 0; dz < ss; dz++)
        for (let dx = 0; dx < ss; dx++) {
          const s = (j * ss + dz) * r.size + i * ss + dx;
          if ((r.top[s] as number) === Number.NEGATIVE_INFINITY) continue;
          n++;
          sr += SRGB_LUT[r.rgb[s * 3] as number] as number;
          sg += SRGB_LUT[r.rgb[s * 3 + 1] as number] as number;
          sb += SRGB_LUT[r.rgb[s * 3 + 2] as number] as number;
        }
      if (n === 0) continue;
      const o = j * px + i;
      cover[o] = n / (ss * ss);
      lin[o * 3] = sr / n;
      lin[o * 3 + 1] = sg / n;
      lin[o * 3 + 2] = sb / n;
    }
  return { px, lin, cover };
}

/** 영역 전체 통계: 채널 R·G·B·휘도 히스토그램(선형 0..1, BINS칸) — 반 이상 덮인 화소만. */
export interface RoofStats {
  n: number;
  hist: [Uint32Array, Uint32Array, Uint32Array, Uint32Array];
}

export const createStats = (): RoofStats => ({
  n: 0,
  hist: [new Uint32Array(BINS), new Uint32Array(BINS), new Uint32Array(BINS), new Uint32Array(BINS)],
});

const bin = (v: number): number => Math.min(BINS - 1, Math.max(0, Math.floor(v * BINS)));

export function addStats(s: RoofStats, m: RoofMapImage): void {
  for (let o = 0; o < m.px * m.px; o++) {
    if ((m.cover[o] as number) < 0.5) continue;
    const r = m.lin[o * 3] as number;
    const g = m.lin[o * 3 + 1] as number;
    const b = m.lin[o * 3 + 2] as number;
    s.n++;
    inc(s.hist[0], bin(r));
    inc(s.hist[1], bin(g));
    inc(s.hist[2], bin(b));
    inc(s.hist[3], bin(luma(r, g, b)));
  }
}

const inc = (h: Uint32Array, i: number): void => {
  h[i] = (h[i] as number) + 1;
};

/** 히스토그램 중앙값(칸 중심, 선형). 비었으면 0. */
export function histMedian(h: Uint32Array): number {
  let total = 0;
  for (const v of h) total += v;
  if (total === 0) return 0;
  let acc = 0;
  for (let i = 0; i < h.length; i++) {
    acc += h[i] as number;
    if (acc * 2 >= total) return (i + 0.5) / h.length;
  }
  return 1;
}

/** 보정: 채널 배율(회색 세계 × 노출), 기준 휘도, 기준 아래(그늘)·위 대비 지수(< 1 = 완화). */
export interface RoofGrade {
  gain: [number, number, number];
  target: number;
  kLow: number;
  kHigh: number;
}

/** 채널 중앙값 → 모두 target(회색 세계 WB + 노출을 한 번에). */
export function gradeFromStats(s: RoofStats, target: number, kLow = 0.65, kHigh = 0.85): RoofGrade {
  const gain = [0, 1, 2].map((c) => target / Math.max(1e-4, histMedian(s.hist[c] as Uint32Array)));
  return { gain: gain as [number, number, number], target, kLow, kHigh };
}

/** 선형 색 1개 보정: 배율 → 휘도를 target 둘레로 거듭제곱 압축(색비는 유지), 0..1로 자름. */
export function gradeColor(r0: number, g0: number, b0: number, g: RoofGrade): [number, number, number] {
  const r = r0 * g.gain[0];
  const gg = g0 * g.gain[1];
  const b = b0 * g.gain[2];
  const l = luma(r, gg, b);
  if (l <= 1e-6) return [0, 0, 0];
  const k = l < g.target ? g.kLow : g.kHigh;
  const s = (g.target * (l / g.target) ** k) / l;
  return [Math.min(1, r * s), Math.min(1, gg * s), Math.min(1, b * s)];
}

/** 지도 전체에 보정 적용(덮인 화소만). */
export function gradeMap(m: RoofMapImage, g: RoofGrade): void {
  for (let o = 0; o < m.px * m.px; o++) {
    if ((m.cover[o] as number) === 0) continue;
    const c = gradeColor(m.lin[o * 3] as number, m.lin[o * 3 + 1] as number, m.lin[o * 3 + 2] as number, g);
    m.lin.set(c, o * 3);
  }
}

/**
 * 빈 화소(cover 0)를 둘레 지붕 색으로 매끈하게 채운다(push-pull): 쌍선형·밉에서 지붕 가장자리에 빈 곳(검정)이 섞이지 않고,
 * 평평한 채움이라 ETC1S가 작게 압축한다. 덮인 화소는 그대로.
 */
export function pushPullFill(m: RoofMapImage): void {
  const levels: { n: number; c: Float32Array; w: Float32Array }[] = [];
  let n = m.px;
  let c = new Float32Array(m.lin);
  let w = Float32Array.from(m.cover, (v) => (v > 0 ? 1 : 0));
  for (let o = 0; o < n * n; o++)
    for (let k = 0; k < 3; k++) c[o * 3 + k] = (c[o * 3 + k] as number) * (w[o] as number);
  levels.push({ n, c, w });
  while (n > 1) {
    const h = n >> 1;
    const c2 = new Float32Array(h * h * 3);
    const w2 = new Float32Array(h * h);
    for (let y = 0; y < h; y++)
      for (let x = 0; x < h; x++) {
        const o2 = y * h + x;
        for (const [dx, dy] of [
          [0, 0],
          [1, 0],
          [0, 1],
          [1, 1],
        ] as const) {
          const o = (y * 2 + dy) * n + x * 2 + dx;
          w2[o2] = (w2[o2] as number) + (w[o] as number);
          for (let k = 0; k < 3; k++) c2[o2 * 3 + k] = (c2[o2 * 3 + k] as number) + (c[o * 3 + k] as number);
        }
        const ww = w2[o2] as number;
        if (ww > 1) {
          for (let k = 0; k < 3; k++) c2[o2 * 3 + k] = (c2[o2 * 3 + k] as number) / ww;
          w2[o2] = 1;
        }
      }
    levels.push({ n: h, c: c2, w: w2 });
    n = h;
    c = c2;
    w = w2;
  }
  pushDown(levels);
  const fine = levels[0] as { c: Float32Array };
  for (let o = 0; o < m.px * m.px; o++)
    if ((m.cover[o] as number) === 0) for (let k = 0; k < 3; k++) m.lin[o * 3 + k] = fine.c[o * 3 + k] as number;
}

/** push 단계: 거친 층(정규화 색)으로 고운 층의 빈 몫을 채운다(가장 거친 층부터). */
function pushDown(levels: { n: number; c: Float32Array; w: Float32Array }[]): void {
  const top = levels[levels.length - 1];
  if (top && (top.w[0] as number) > 0) {
    for (let k = 0; k < 3; k++) top.c[k] = (top.c[k] as number) / (top.w[0] as number);
    top.w[0] = 1;
  }
  for (let l = levels.length - 2; l >= 0; l--) {
    const f = levels[l] as { n: number; c: Float32Array; w: Float32Array };
    const g = levels[l + 1] as { n: number; c: Float32Array };
    for (let y = 0; y < f.n; y++)
      for (let x = 0; x < f.n; x++) {
        const o = y * f.n + x;
        const og = (y >> 1) * g.n + (x >> 1);
        const rest = 1 - (f.w[o] as number);
        for (let k = 0; k < 3; k++) f.c[o * 3 + k] = (f.c[o * 3 + k] as number) + rest * (g.c[og * 3 + k] as number);
        f.w[o] = 1;
      }
  }
}

/** 선형 지도 → sRGB 8-bit RGB(PNG·KTX2 입력). */
export function toSrgbBytes(m: RoofMapImage): Uint8Array {
  const out = new Uint8Array(m.px * m.px * 3);
  for (let i = 0; i < out.length; i++) out[i] = Math.round(toSrgb(m.lin[i] as number) * 255);
  return out;
}
