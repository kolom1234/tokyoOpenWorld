// roofs.map(M12-T11): 왕복(헤더·KTX2 바이트, 결과 버퍼 독립), 거부(길이·매직·버전·배치·KTX2 식별자·남는 바이트), 인코더 입력 검사,
// 옛 리더 호환 = 등록 전 타입처럼 모르는 섹션은 무시(readTkc가 이 섹션을 담은 셀을 읽는다).
import { describe, expect, it } from 'vitest';
import { parseRoofMap, type RoofMapData, readTkc, TkcErrorCode, writeRoofMap, writeTkc } from '../src/index.ts';

const KTX2 = Uint8Array.from([0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const MAP: RoofMapData = { px: 1024, x0: -12.5, z0: 4, side: 272, ktx2: KTX2 };

describe('roofs.map', () => {
  it('round-trips placement and KTX2 bytes into an independent buffer', () => {
    const bytes = writeRoofMap(MAP);
    expect(bytes.byteLength).toBe(24 + KTX2.byteLength);
    const r = parseRoofMap(bytes);
    expect(r.ok && r.value).toEqual(MAP);
    if (r.ok) expect(r.value.ktx2.buffer).not.toBe(bytes.buffer);
  });

  it('rejects truncated, foreign and corrupt payloads', () => {
    const bytes = writeRoofMap(MAP);
    const code = (b: Uint8Array) => {
      const r = parseRoofMap(b);
      return r.ok ? 'ok' : r.error.code;
    };
    expect(code(bytes.subarray(0, 20))).toBe(TkcErrorCode.Truncated);
    expect(code(bytes.subarray(0, bytes.byteLength - 1))).toBe(TkcErrorCode.Truncated);
    const set = (fn: (dv: DataView) => void) => {
      const b = bytes.slice();
      fn(new DataView(b.buffer));
      return code(b);
    };
    expect(set((dv) => dv.setUint32(0, 0x3143_4b54, true))).toBe(TkcErrorCode.Magic);
    expect(set((dv) => dv.setUint16(4, 2, true))).toBe(TkcErrorCode.Version);
    expect(set((dv) => dv.setFloat32(16, Number.NaN, true))).toBe(TkcErrorCode.Corrupt);
    expect(set((dv) => dv.setFloat32(16, 0, true))).toBe(TkcErrorCode.Corrupt);
    expect(set((dv) => dv.setUint8(24, 0x89))).toBe(TkcErrorCode.Corrupt);
    const long = new Uint8Array(bytes.byteLength + 1);
    long.set(bytes);
    expect(code(long)).toBe(TkcErrorCode.Corrupt);
    expect(() => writeRoofMap({ ...MAP, px: 0 })).toThrow(RangeError);
    expect(() => writeRoofMap({ ...MAP, side: Number.POSITIVE_INFINITY })).toThrow(RangeError);
    expect(() => writeRoofMap({ ...MAP, ktx2: new Uint8Array(16) })).toThrow(RangeError);
  });

  it('is a registered L0 section that the container reader indexes', () => {
    const header = {
      cell: { level: 0 as const, ix: 1, iz: -2 },
      buildId: 'test',
      originWF: [256, 0, -512] as [number, number, number],
      aabbWF: { min: [0, 0, 0] as [number, number, number], max: [1, 1, 1] as [number, number, number] },
      materials: [],
      stats: { tris: 0, colliderTris: 0, instances: 0 },
    };
    const tkc = writeTkc(header, [{ type: 'roofs.map', sources: ['plateau-shibuya'], data: writeRoofMap(MAP) }]);
    const r = readTkc(tkc);
    expect(r.ok && r.value.entry('roofs.map')?.codec).toBe('bin+gzip');
  });
});
