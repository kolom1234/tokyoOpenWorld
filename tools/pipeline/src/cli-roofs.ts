// CLI 지붕 사진 지도(M12-T11, B1 — ADR-0114): `roofs --prep [--area <id>] [--cells L0_…] [--preview <dir>]`(컨테이너 — unzip·ImageMagick·toktx).
// 영역 L0 셀마다 사진 지붕 건물(지붕 면 전부 텍스처) → 텍스처 원본 해상도 디코드 → 2048² 래스터 → 1024² 지도(1차: 원색·덮임, 임시 파일)·통계
// → 영역 전체 보정(회색 세계·노출 = 절차 평지붕 평균 밝기·그늘 완화) → push-pull 채우기 → PNG → toktx ETC1S + 밉
// → data/derived/roofs/L0/<cellId>.ktx2 + index.json(배치·건물 목록). build는 stages/build/roof-photos.ts가 읽는다.
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs, promisify } from 'node:util';
import { gunzipSync, gzipSync } from 'node:zlib';
import { type CellKey, cellIdString, packCellKey, unpackCellKey } from '@sanpo/core';
import { type FacadesCtx, parsePpm, unzipAppearance } from './cli-facades.ts';
import { encodePngRgb } from './lib/png.ts';
import type { BuildingRecord } from './readers/plateau/types.ts';
import { readLayer } from './stages/build/area-reader.ts';
import type { RgbImage } from './stages/derive/facade-measure.ts';
import {
  addStats,
  createRaster,
  createStats,
  downsample,
  drawRoof,
  gradeFromStats,
  gradeMap,
  isPhotoRoofBuilding,
  pushPullFill,
  ROOF_MAP_PX,
  ROOF_SS,
  type RoofGrade,
  type RoofMapImage,
  type RoofPlacement,
  roofPlacement,
  toSrgbBytes,
} from './stages/derive/roof-map.ts';

const run = promisify(execFile);
const L0_SIZE = 256;
/** 동시 디코드 수(magick 프로세스). */
const DECODE_AHEAD = 12;
/** 알베도 ETC1S sRGB(머티리얼 라이브러리와 같은 설정, characters/prepare ETC1S) + 밉. */
const TOKTX = ['--t2', '--genmipmap', '--encode', 'etc1s', '--clevel', '4', '--qlevel', '255', '--assign_oetf', 'srgb'];
/**
 * 절차 평지붕의 방수 마감 평균 밝기 배율(렌더 walls.ts wallTint: 녹색 우레탄 30 %·밝은 시트 20 %·짙은 시트 10 %·콘크리트 40 %의 휘도 평균).
 * walls.ts 표를 바꾸면 함께 갱신.
 */
const ROOF_COAT_LUMA = 0.3 * 0.726 + 0.2 * 1.148 + 0.1 * 0.621 + 0.4;

export interface RoofCellOut {
  place: RoofPlacement;
  buildings: string[];
  bytes: number;
}

/** 영역(또는 --cells) L0 셀 → 사진 지붕 건물(gmlId 순). */
function photoBuildings(ctx: FacadesCtx, cells: readonly CellKey[]): Map<CellKey, BuildingRecord[]> {
  const dir = join(ctx.repoRoot, 'data/normalized');
  const out = new Map<CellKey, BuildingRecord[]>();
  for (const k of cells) {
    const bs = readLayer<BuildingRecord>(dir, 'buildings', k).filter(isPhotoRoofBuilding);
    if (bs.length)
      out.set(
        k,
        bs.sort((a, b) => (a.gmlId < b.gmlId ? -1 : a.gmlId > b.gmlId ? 1 : 0)),
      );
  }
  return out;
}

/** 텍스처 1장 원본 해상도 → RGB(magick → PPM 표준 출력). 실패 = null. */
async function decode(path: string): Promise<RgbImage | null> {
  if (!existsSync(path)) return null;
  try {
    const { stdout } = await run('magick', [path, '-depth', '8', 'ppm:-'], { encoding: 'buffer', maxBuffer: 1 << 28 });
    return parsePpm(new Uint8Array(stdout));
  } catch {
    return null;
  }
}

/** 건물 1동의 지붕 텍스처 전부(경로 → 이미지). 하나라도 실패하면 null(그 건물은 사진 지붕에서 뺀다). */
async function roofImages(b: BuildingRecord, work: string | undefined): Promise<Map<string, RgbImage> | null> {
  if (!work) return null;
  const out = new Map<string, RgbImage>();
  for (const s of b.surfaces) {
    if (s.kind !== 'roof' || !s.tex || out.has(s.tex)) continue;
    const img = await decode(join(work, 'udx/bldg', s.tex));
    if (!img) return null;
    out.set(s.tex, img);
  }
  return out;
}

/** 셀 1개 1차 지도: 배치 → 2048² 래스터(건물 순서 고정, 디코드는 앞서 병렬) → 축소. */
async function rasterCell(key: CellKey, bs: readonly BuildingRecord[], works: Map<string, [string, number]>) {
  const { ix, iz } = unpackCellKey(key);
  const ox = ix * L0_SIZE;
  const oz = iz * L0_SIZE;
  const place = roofPlacement(
    bs.flatMap((b) => b.surfaces.filter((s) => s.kind === 'roof').map((s) => s.ringsWF)),
    ox,
    oz,
  );
  if (!place) return null;
  const raster = createRaster(ROOF_MAP_PX * ROOF_SS);
  const pending = bs.map(() => null as Promise<Map<string, RgbImage> | null> | null);
  const start = (i: number) => {
    const b = bs[i];
    if (b && !pending[i]) pending[i] = roofImages(b, works.get(b.source)?.[0]);
  };
  const kept: string[] = [];
  for (let i = 0; i < bs.length; i++) {
    for (let j = i; j < Math.min(bs.length, i + DECODE_AHEAD); j++) start(j);
    const imgs = await pending[i];
    pending[i] = null;
    const b = bs[i] as BuildingRecord;
    if (!imgs) continue;
    for (const s of b.surfaces) {
      if (s.kind !== 'roof' || !s.tex || !s.uv) continue;
      const rings = s.ringsWF.map((r) => r.map((v, k) => (k % 3 === 0 ? v - ox : k % 3 === 2 ? v - oz : v)));
      drawRoof(raster, place, { rings, uv: s.uv, image: imgs.get(s.tex) as RgbImage });
    }
    kept.push(b.gmlId);
  }
  return { place, map: downsample(raster, ROOF_SS), kept };
}

/** 1차 지도 임시 저장(sRGB 바이트 + 덮임 u8, gzip) — 영역 통계가 끝난 뒤 2차에서 다시 읽는다. */
function saveStage1(file: string, m: RoofMapImage): void {
  const cover = Uint8Array.from(m.cover, (c) => Math.round(c * 255));
  writeFileSync(file, gzipSync(Buffer.concat([toSrgbBytes(m), cover])));
}

function loadStage1(file: string): RoofMapImage {
  const buf = new Uint8Array(gunzipSync(readFileSync(file)));
  const px = ROOF_MAP_PX;
  const lin = new Float32Array(px * px * 3);
  for (let i = 0; i < lin.length; i++) {
    const c = (buf[i] as number) / 255;
    lin[i] = c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }
  const cover = Float32Array.from(buf.subarray(px * px * 3), (c) => c / 255);
  return { px, lin, cover };
}

/** 노출 기준 = 절차 평지붕 평균 휘도: 재질 매니페스트(가장 최근) concrete 그룹 레이어 평균(sRGB → 선형) × 방수 마감 배율. */
export function roofTarget(derivedDir: string): number {
  const matDir = join(derivedDir, 'materials');
  const manifests = existsSync(matDir)
    ? readdirSync(matDir)
        .map((d) => join(matDir, d, 'manifest.json'))
        .filter((p) => existsSync(p))
        .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)
    : [];
  if (!manifests[0]) throw new Error('roofs: no material manifest (pnpm pipeline materials)');
  const man = JSON.parse(readFileSync(manifests[0], 'utf8')) as {
    layers: { index: number; avgColor: [number, number, number] }[];
    groups: Record<string, number[]>;
  };
  const lin = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  const ids = man.groups.concrete ?? [];
  const lum = ids.map((id) => {
    const a = man.layers.find((l) => l.index === id)?.avgColor ?? [0.6, 0.6, 0.6];
    return 0.2126 * lin(a[0]) + 0.7152 * lin(a[1]) + 0.0722 * lin(a[2]);
  });
  if (!lum.length) throw new Error('roofs: manifest has no concrete group');
  return (lum.reduce((s, v) => s + v, 0) / lum.length) * ROOF_COAT_LUMA;
}

/** 2차: 보정 → 채우기 → PNG → toktx. 반환 = KTX2 바이트 수. 미리보기 폴더가 있으면 512² PNG도. */
async function encodeCell(stage1: string, out: string, g: RoofGrade, preview: string | null): Promise<number> {
  const m = loadStage1(stage1);
  gradeMap(m, g);
  pushPullFill(m);
  const rgb = toSrgbBytes(m);
  const png = `${stage1}.png`;
  writeFileSync(png, encodePngRgb(m.px, m.px, rgb));
  await run('toktx', [...TOKTX, out, png], { maxBuffer: 1 << 26 });
  if (preview) await run('magick', [png, '-resize', '512x512', preview]);
  rmSync(png);
  return statSync(out).size;
}

/** `roofs --prep [--area <id>] [--cells L0_a_b,…] [--preview <dir>]`. */
export async function roofs(ctx: FacadesCtx, args: string[]): Promise<void> {
  const { values } = parseArgs({
    args,
    options: {
      prep: { type: 'boolean', default: false },
      area: { type: 'string', default: 'mvp-shibuya-shinjuku' },
      cells: { type: 'string' },
      preview: { type: 'string' },
    },
  });
  if (!values.prep) throw new Error('roofs: --prep');
  const area = ctx.readArea(values.area);
  const cells = values.cells
    ? values.cells.split(',').map((s) => {
        const m = /^L0_(-?\d+)_(-?\d+)$/.exec(s.trim());
        if (!m) throw new Error(`--cells: "${s}"`);
        return packCellKey(0, Number(m[1]), Number(m[2]));
      })
    : areaKeys(area.l0);
  const byCell = photoBuildings(ctx, cells);
  const works = await unzipAppearance(ctx, [...byCell.values()].flat(), 'sanpo-roofs');
  const tmp = join(tmpdir(), 'sanpo-roofs', 'stage1');
  mkdirSync(tmp, { recursive: true });
  const stats = createStats();
  const out = new Map<CellKey, RoofCellOut>();
  const t0 = performance.now();
  for (const [key, bs] of byCell) {
    const r = await rasterCell(key, bs, works);
    if (!r || r.kept.length === 0) continue;
    addStats(stats, r.map);
    saveStage1(join(tmp, `${cellIdString(key)}.bin.gz`), r.map);
    out.set(key, { place: r.place, buildings: r.kept, bytes: 0 });
    ctx.log.info(`${cellIdString(key)}: ${r.kept.length}/${bs.length} photo roofs, side ${r.place.side} m`);
  }
  ctx.log.info(`stage 1: ${out.size} cells in ${Math.round((performance.now() - t0) / 1000)} s, ${stats.n} px`);
  const derived = join(ctx.repoRoot, 'data/derived');
  const grade = gradeFromStats(stats, roofTarget(derived));
  await writeOutputs(ctx, { out, grade, tmp, preview: values.preview ?? null, partial: !!values.cells });
}

function areaKeys(l0: { minIx: number; maxIx: number; minIz: number; maxIz: number }): CellKey[] {
  const keys: CellKey[] = [];
  for (let ix = l0.minIx; ix <= l0.maxIx; ix++)
    for (let iz = l0.minIz; iz <= l0.maxIz; iz++) keys.push(packCellKey(0, ix, iz));
  return keys;
}

interface Stage2 {
  out: Map<CellKey, RoofCellOut>;
  grade: RoofGrade;
  tmp: string;
  preview: string | null;
  /** --cells 부분 실행: 기존 index에 합친다(전체 실행은 L0 폴더·index를 새로 쓴다). */
  partial: boolean;
}

/** 2차 인코드 + data/derived/roofs/{L0/<cellId>.ktx2, index.json}. */
async function writeOutputs(ctx: FacadesCtx, s: Stage2): Promise<void> {
  const { out, grade, tmp, preview } = s;
  const dir = join(ctx.repoRoot, 'data/derived/roofs');
  if (!s.partial) rmSync(join(dir, 'L0'), { recursive: true, force: true });
  mkdirSync(join(dir, 'L0'), { recursive: true });
  if (preview) mkdirSync(join(ctx.repoRoot, preview), { recursive: true });
  let total = 0;
  for (const [key, c] of out) {
    const id = cellIdString(key);
    const pv = preview ? join(ctx.repoRoot, preview, `${id}.png`) : null;
    c.bytes = await encodeCell(join(tmp, `${id}.bin.gz`), join(dir, 'L0', `${id}.ktx2`), grade, pv);
    total += c.bytes;
  }
  const indexFile = join(dir, 'index.json');
  const prev =
    s.partial && existsSync(indexFile)
      ? (JSON.parse(readFileSync(indexFile, 'utf8')) as { cells: Record<string, unknown> }).cells
      : {};
  const cells: Record<string, unknown> = { ...prev };
  for (const [key, c] of out) cells[cellIdString(key)] = { ...c.place, bytes: c.bytes, buildings: c.buildings };
  const sorted = Object.fromEntries(
    Object.keys(cells)
      .sort()
      .map((k) => [k, cells[k]]),
  );
  const round = (v: number) => Math.round(v * 1e5) / 1e5;
  const g = { gain: grade.gain.map(round), target: round(grade.target), kLow: grade.kLow, kHigh: grade.kHigh };
  writeFileSync(indexFile, `${JSON.stringify({ schema: 1, px: ROOF_MAP_PX, grade: g, cells: sorted })}\n`);
  const roofsN = [...out.values()].reduce((s, c) => s + c.buildings.length, 0);
  ctx.log.info(
    `roofs: ${out.size} cells, ${roofsN} buildings, KTX2 ${(total / 1e6).toFixed(2)} MB, grade ${JSON.stringify(g)}`,
  );
}
