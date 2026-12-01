// @sanpo/tile-format 공개 계약 — 셀 roofs.map(05 §4, M12-T11 — ADR-0114): 지붕 사진 알베도 지도. index.ts가 재수출한다(api.ts 400줄 제한).
/** roofs.map 매직 `"ROOF"`(52 4F 4F 46, little-endian u32). M12-T11, ADR-0114. */
export const ROOFMAP_MAGIC = 0x464f_4f52;
export const ROOFMAP_VERSION = 1;
/**
 * 지붕 사진 알베도 지도(M12-T11, ADR-0114): 셀 소속 사진 지붕 건물(buildings.mesh `_FACADE.flags` bit2)의 지붕을 위에서 본 정사각 지도.
 * 화소 열 = +X(동), 행 = +Z(남), (0, 0) = 서북 모서리 (x0, z0). 화소 (i, j)의 중심 = (x0 + (i + 0.5)·side/px, z0 + (j + 0.5)·side/px).
 */
export interface RoofMapData {
  /** 지도 한 변 화소(KTX2 기본 레벨 크기). */
  px: number;
  /** 지도 서북 모서리(셀 로컬 m = WF − originWF). */
  x0: number;
  z0: number;
  /** 한 변(m). */
  side: number;
  /** KTX2(ETC1S, sRGB, 밉 포함) 바이트. */
  ktx2: Uint8Array;
}
