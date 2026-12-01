// 지붕 사진 지도 등록(M12-T11, B1 — ADR-0114): data/derived/roofs/{index.json, L0/<cellId>.ktx2}(cli-roofs.ts 산출)를 build 시작 때 읽어
// buildings.mesh `_FACADE.flags` bit2(roofPhoto)와 셀 섹션 roofs.map(gzip)을 낸다. 파일이 없으면 등록 없음 = 예전 결과 그대로.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { type CellKey, cellIdString, type Logger } from '@sanpo/core';
import { gzip, writeRoofMap } from '@sanpo/tile-format';

export interface RoofIndexCell {
  x0: number;
  z0: number;
  side: number;
  bytes: number;
  /** 이 셀(건물 중심점 셀) 지도에 지붕이 구워진 건물 gmlId. */
  buildings: string[];
}

interface Registry {
  /** KTX2 폴더(L0/<cellId>.ktx2). */
  dir: string;
  px: number;
  cells: Map<string, RoofIndexCell>;
  /** gmlId → 지도가 있는 셀 id. */
  photo: Map<string, string>;
}

let reg: Registry | null = null;

/** 등록 교체(테스트) — null이면 지붕 사진 없음. */
export function setRoofPhotos(dir: string, px: number, cells: Record<string, RoofIndexCell> | null): void {
  if (!cells) {
    reg = null;
    return;
  }
  const map = new Map(Object.entries(cells));
  const photo = new Map<string, string>();
  for (const [id, c] of map) for (const b of c.buildings) photo.set(b, id);
  reg = { dir, px, cells: map, photo };
}

/** data/derived/roofs/index.json → 등록. 없으면 등록을 지우고 false. */
export function loadRoofPhotos(derivedDir: string, log: Logger): boolean {
  const file = join(derivedDir, 'roofs', 'index.json');
  if (!existsSync(file)) {
    setRoofPhotos('', 0, null);
    return false;
  }
  const idx = JSON.parse(readFileSync(file, 'utf8')) as {
    schema: number;
    px: number;
    cells: Record<string, RoofIndexCell>;
  };
  if (idx.schema !== 1) throw new Error(`roofs/index.json: schema ${idx.schema}`);
  setRoofPhotos(join(derivedDir, 'roofs', 'L0'), idx.px, idx.cells);
  log.info(`roof photos: ${reg?.cells.size ?? 0} cells, ${reg?.photo.size ?? 0} buildings`);
  return true;
}

/** 이 셀 지도에 지붕이 구워진 건물인가(L0 `_FACADE.flags` bit2 — 다른 셀 지도에 있으면 false). */
export function isRoofPhoto(gmlId: string, key: CellKey): boolean {
  return reg?.photo.get(gmlId) === cellIdString(key);
}

/** 셀의 roofs.map 섹션(gzip). 지도가 없으면 null. */
export async function roofMapSection(key: CellKey): Promise<Uint8Array | null> {
  const id = cellIdString(key);
  const c = reg?.cells.get(id);
  if (!reg || !c) return null;
  const ktx2 = new Uint8Array(readFileSync(join(reg.dir, `${id}.ktx2`)));
  return gzip(writeRoofMap({ px: reg.px, x0: c.x0, z0: c.z0, side: c.side, ktx2 }));
}
