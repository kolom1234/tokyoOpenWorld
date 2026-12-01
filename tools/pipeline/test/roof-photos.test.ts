// 지붕 사진 지도 등록(M12-T11): index.json → 셀 일치할 때만 roofPhoto, roofs.map 섹션 = gzip(writeRoofMap) 왕복, 파일 없으면 등록 해제.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLogger, packCellKey } from '@sanpo/core';
import { gunzip, parseRoofMap } from '@sanpo/tile-format';
import { afterAll, describe, expect, it } from 'vitest';
import { isRoofPhoto, loadRoofPhotos, roofMapSection } from '../src/stages/build/roof-photos.ts';

const KTX2 = Uint8Array.from([0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a, 9, 8, 7]);
const dir = mkdtempSync(join(tmpdir(), 'sanpo-roofs-'));
const log = createLogger().child('test');

afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('roof photo registry (M12-T11)', () => {
  it('flags only buildings baked into their own cell map and emits the section', async () => {
    mkdirSync(join(dir, 'roofs', 'L0'), { recursive: true });
    writeFileSync(join(dir, 'roofs', 'L0', 'L0_-1_0.ktx2'), KTX2);
    const cell = { x0: -40, z0: -8, side: 272, bytes: KTX2.byteLength, buildings: ['bldg-a', 'bldg-b'] };
    writeFileSync(
      join(dir, 'roofs', 'index.json'),
      JSON.stringify({ schema: 1, px: 1024, cells: { 'L0_-1_0': cell } }),
    );
    expect(loadRoofPhotos(dir, log)).toBe(true);
    const own = packCellKey(0, -1, 0);
    expect(isRoofPhoto('bldg-a', own)).toBe(true);
    expect(isRoofPhoto('bldg-a', packCellKey(0, 0, 0))).toBe(false);
    expect(isRoofPhoto('bldg-z', own)).toBe(false);
    const sec = await roofMapSection(own);
    expect(sec).not.toBeNull();
    const raw = await gunzip(sec as Uint8Array);
    const r = raw.ok ? parseRoofMap(raw.value) : null;
    expect(r?.ok && r.value).toEqual({ px: 1024, x0: -40, z0: -8, side: 272, ktx2: KTX2 });
    expect(await roofMapSection(packCellKey(0, 0, 0))).toBeNull();
  });

  it('clears the registry when the index is missing', async () => {
    expect(loadRoofPhotos(join(dir, 'missing'), log)).toBe(false);
    expect(isRoofPhoto('bldg-a', packCellKey(0, -1, 0))).toBe(false);
    expect(await roofMapSection(packCellKey(0, -1, 0))).toBeNull();
  });
});
