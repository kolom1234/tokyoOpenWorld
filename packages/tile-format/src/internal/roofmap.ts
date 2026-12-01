// roofs.map(gzip 해제 후) 인코더/디코더(05 §4, M12-T11 — ADR-0114): {u32 'ROOF', u16 version = 1, u16 px, f32 x0, f32 z0, f32 side, u32 ktxLength}
// + u8[ktxLength] KTX2. 거부: 길이 부족(truncated)·매직(magic)·버전(version)·비유한·px/side ≤ 0·KTX2 식별자 불일치·남는 바이트(corrupt).
import type { Result } from '@sanpo/core';
import { ok } from '@sanpo/core';
import { type TkcError, TkcErrorCode } from '../api.ts';
import { ROOFMAP_MAGIC, ROOFMAP_VERSION, type RoofMapData } from '../api-roof.ts';
import { ByteReader, ByteWriter, fail } from './bytes.ts';

const HEADER_BYTES = 24;
/** KTX2 파일 식별자 «KTX 20» 앞 4바이트. */
const KTX2_ID = [0xab, 0x4b, 0x54, 0x58] as const;

const isKtx2 = (b: Uint8Array): boolean => b.byteLength >= 12 && KTX2_ID.every((v, i) => b[i] === v);

export function writeRoofMap(m: RoofMapData): Uint8Array {
  if (!Number.isInteger(m.px) || m.px <= 0 || m.px > 0xffff) throw new RangeError(`writeRoofMap: px ${m.px}`);
  if (![m.x0, m.z0, m.side].every(Number.isFinite) || m.side <= 0) throw new RangeError('writeRoofMap: placement');
  if (!isKtx2(m.ktx2)) throw new RangeError('writeRoofMap: not KTX2');
  const w = new ByteWriter();
  w.u32(ROOFMAP_MAGIC);
  w.u16(ROOFMAP_VERSION);
  w.u16(m.px);
  w.f32(m.x0);
  w.f32(m.z0);
  w.f32(m.side);
  w.u32(m.ktx2.byteLength);
  w.bytes(m.ktx2);
  return w.finish();
}

/** 결과 `ktx2`는 입력과 버퍼를 공유하지 않는다(워커 transfer용). */
export function parseRoofMap(bytes: Uint8Array): Result<RoofMapData, TkcError> {
  if (bytes.byteLength < HEADER_BYTES) return fail(TkcErrorCode.Truncated, 'roofs.map: header');
  const r = new ByteReader(bytes);
  if (r.u32() !== ROOFMAP_MAGIC) return fail(TkcErrorCode.Magic, 'roofs.map: magic');
  const version = r.u16();
  if (version !== ROOFMAP_VERSION) return fail(TkcErrorCode.Version, `roofs.map: version ${version}`);
  const px = r.u16();
  const x0 = r.f32();
  const z0 = r.f32();
  const side = r.f32();
  const len = r.u32();
  if (px === 0 || ![x0, z0, side].every(Number.isFinite) || side <= 0)
    return fail(TkcErrorCode.Corrupt, 'roofs.map: placement');
  if (r.remaining() < len) return fail(TkcErrorCode.Truncated, `roofs.map: KTX2 needs ${len} bytes`);
  if (r.remaining() > len) return fail(TkcErrorCode.Corrupt, 'roofs.map: trailing bytes');
  const ktx2 = bytes.slice(HEADER_BYTES, HEADER_BYTES + len);
  if (!isKtx2(ktx2)) return fail(TkcErrorCode.Corrupt, 'roofs.map: not KTX2');
  return ok({ px, x0, z0, side, ktx2 });
}
