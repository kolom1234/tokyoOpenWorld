// 자산 zip → 레이어 PNG(ImageMagick: 리사이즈·ORM 채널 패킹) → KTX2 배열(toktx: 알베도 ETC1S sRGB, 법선·ORM UASTC+RDO+zstd, 밉맵).
// 컨테이너 전용(magick·toktx·unzip). see docs/07-rendering.md §4, tools/pipeline/Dockerfile
import { execFile } from 'node:child_process';
import { mkdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
const BIG = { maxBuffer: 64 * 1024 * 1024 };

/** 맵 접미사(ambientCG 1K-JPG). AO·Metalness는 없는 자산이 있다(→ 흰색·검정). */
const MAPS = {
  color: 'Color',
  normal: 'NormalGL',
  rough: 'Roughness',
  ao: 'AmbientOcclusion',
  metal: 'Metalness',
} as const;
type MapKey = keyof typeof MAPS;

/** 레이어 PNG 준비 규칙 버전(캐시 해시에 포함) — 2: 정수비 직사각형 맵을 이어 붙여 정사각형(M12-T09). */
export const PREP_VERSION = 2;

/** 인코더 설정(캐시 해시에 포함). */
export const ENCODE_ARGS = {
  albedo: ['--encode', 'etc1s', '--clevel', '4', '--qlevel', '255', '--assign_oetf', 'srgb'],
  normal: [
    '--encode',
    'uastc',
    '--uastc_quality',
    '2',
    '--uastc_rdo_l',
    '1.0',
    '--zcmp',
    '19',
    '--assign_oetf',
    'linear',
  ],
  orm: ['--encode', 'uastc', '--uastc_quality', '2', '--uastc_rdo_l', '2.0', '--zcmp', '19', '--assign_oetf', 'linear'],
} as const;

export interface LayerImages {
  albedo: string;
  normal: string;
  orm: string;
  avgColor: [number, number, number];
  avgOrm: [number, number, number];
}

async function extractMaps(zip: string, asset: string, dir: string): Promise<Partial<Record<MapKey, string>>> {
  const { stdout } = await run('unzip', ['-Z1', zip], BIG);
  const names = stdout.split('\n').map((s) => s.trim());
  const found: Partial<Record<MapKey, string>> = {};
  const members: string[] = [];
  for (const [k, suffix] of Object.entries(MAPS) as [MapKey, string][]) {
    const m = names.find((n) => n === `${asset}_1K-JPG_${suffix}.jpg`);
    if (m) {
      found[k] = join(dir, m);
      members.push(m);
    }
  }
  if (!found.color || !found.normal || !found.rough) throw new Error(`${zip}: missing Color/NormalGL/Roughness`);
  await run('unzip', ['-o', '-q', '-j', zip, ...members, '-d', dir], BIG);
  return found;
}

/**
 * 정수비 직사각형 맵(ambientCG 2:1 — 1024×512 등) → 정사각형: 이음매 없는 텍스처를 짧은 축으로 k장 이어 붙인다(M12-T09).
 * 그냥 `-resize N×N!`하면 짧은 축이 k배 늘어난다(판자·골판 두께 2배). 정수비가 아니면 [](예전처럼 강제 리사이즈). tileM = 원본 긴 변이 덮는 크기.
 */
export function squareArgs(w: number, h: number): string[] {
  if (w === h || w <= 0 || h <= 0) return [];
  const [long, short] = w > h ? [w, h] : [h, w];
  if (long % short !== 0) return [];
  return ['-duplicate', String(long / short - 1), w > h ? '-append' : '+append'];
}

async function squareOf(file: string): Promise<string[]> {
  const { stdout } = await run('magick', ['identify', '-format', '%w %h', file], BIG);
  const [w = 0, h = 0] = stdout.trim().split(/\s+/).map(Number);
  return squareArgs(w, h);
}

/** 한 채널(R)을 크기 맞춰 꺼내는 magick 인자 그룹. 없으면 단색. */
function channel(file: string | undefined, fill: 'white' | 'black', size: number, sq: string[]): string[] {
  const src = file ? [file, ...sq] : ['-size', `${size}x${size}`, `xc:${fill}`];
  return ['(', ...src, '-resize', `${size}x${size}!`, '-channel', 'R', '-separate', '+channel', ')'];
}

async function meanRgb(file: string): Promise<[number, number, number]> {
  const { stdout } = await run('magick', [file, '-resize', '1x1!', '-format', '%[fx:r] %[fx:g] %[fx:b]', 'info:'], BIG);
  const v = stdout.trim().split(/\s+/).map(Number);
  return [v[0] ?? 0, v[1] ?? 0, v[2] ?? 0].map((x) => Math.round(x * 1000) / 1000) as [number, number, number];
}

/** zip 1개 → 레이어 PNG 3장(알베도 size², 법선·ORM detail², 8-bit RGB) + 평균값. */
export async function prepareLayer(
  zip: string,
  asset: string,
  workDir: string,
  size: number,
  detail: number,
): Promise<LayerImages> {
  const dir = join(workDir, asset);
  mkdirSync(dir, { recursive: true });
  const m = await extractMaps(zip, asset, dir);
  const out = { albedo: join(dir, 'albedo.png'), normal: join(dir, 'normal.png'), orm: join(dir, 'orm.png') };
  const rgb = ['-define', 'png:color-type=2', '-depth', '8', '-strip'];
  // 맵마다 같은 비율이라 가정하지 않는다(자산마다 맵 해상도가 다를 수 있음).
  const sq = async (f: string | undefined): Promise<string[]> => (f ? squareOf(f) : []);
  const [sqColor, sqNormal, sqAo, sqRough, sqMetal] = await Promise.all(
    [m.color, m.normal, m.ao, m.rough, m.metal].map(sq),
  );
  await run('magick', [m.color as string, ...(sqColor ?? []), '-resize', `${size}x${size}!`, ...rgb, out.albedo], BIG);
  await run(
    'magick',
    [m.normal as string, ...(sqNormal ?? []), '-resize', `${detail}x${detail}!`, ...rgb, out.normal],
    BIG,
  );
  await run(
    'magick',
    [
      ...channel(m.ao, 'white', detail, sqAo ?? []),
      ...channel(m.rough, 'white', detail, sqRough ?? []),
      ...channel(m.metal, 'black', detail, sqMetal ?? []),
      '-set',
      'colorspace',
      'sRGB',
      '-combine',
      ...rgb,
      out.orm,
    ],
    BIG,
  );
  return { ...out, avgColor: await meanRgb(out.albedo), avgOrm: await meanRgb(out.orm) };
}

/** 레이어 PNG 목록 → KTX2 배열 1개(밉맵 포함). 반환 = 바이트 수. */
export async function encodeArray(
  kind: keyof typeof ENCODE_ARGS,
  inputs: readonly string[],
  out: string,
): Promise<number> {
  const args = ['--t2', '--genmipmap', '--layers', String(inputs.length), ...ENCODE_ARGS[kind], out, ...inputs];
  await run('toktx', args, BIG);
  return statSync(out).size;
}
