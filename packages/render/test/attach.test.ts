// M12-T10 파사드 부착물 렌더: 모델(치수 = tile-format AC_UNIT_SIZE·바깥 감기), 필드(종류별 거리·선컴파일 전 숨김·렌더 원점 상대·옛 빌드 = 없음),
// 변형(실외기 균일 배율·관 y 길이·종류별 팔레트), 정점 버퍼 ≤ 8, core 층 경계 표 = 렌더 facadeGrid 표.
import { FACADE_FLOOR_M, FACADE_RETAIL_FLOOR_M, packCellKey } from '@sanpo/core';
import { AC_UNIT_SIZE, PROP_TYPE, type PropBatch } from '@sanpo/tile-format';
import { type BufferGeometry, type Mesh, MeshStandardNodeMaterial } from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import { ATTACH_TYPES, attachVariant, createAttachField } from '../src/internal/attach/field.ts';
import { ATTACH_PALETTE } from '../src/internal/attach/material.ts';
import { AC_SIZE, acUnitModel } from '../src/internal/attach/models.ts';
import { FACADE_CLASS_TABLE, RETAIL_FLOOR_M } from '../src/internal/materials/facade/grid.ts';
import { PROP_TYPE_IDS } from '../src/internal/props/models.ts';
import { SIGN_TYPES } from '../src/internal/signs/field.ts';

function windsOutward(g: BufferGeometry): boolean {
  const p = g.getAttribute('position');
  const n = g.getAttribute('normal');
  const idx = g.index;
  if (!idx) return false;
  for (let k = 0; k < idx.count; k += 3) {
    const [a, b, c] = [idx.getX(k), idx.getX(k + 1), idx.getX(k + 2)];
    const e1 = [p.getX(b) - p.getX(a), p.getY(b) - p.getY(a), p.getZ(b) - p.getZ(a)] as const;
    const e2 = [p.getX(c) - p.getX(a), p.getY(c) - p.getY(a), p.getZ(c) - p.getZ(a)] as const;
    const fx = e1[1] * e2[2] - e1[2] * e2[1];
    const fy = e1[2] * e2[0] - e1[0] * e2[2];
    const fz = e1[0] * e2[1] - e1[1] * e2[0];
    if (fx * n.getX(a) + fy * n.getY(a) + fz * n.getZ(a) <= 0) return false;
  }
  return true;
}

const batch = (typeId: number, xs: number[][]): PropBatch => ({ typeId, transforms: Float32Array.from(xs.flat()) });

describe('attachment models', () => {
  it('wind outward, stay small, and match the shared AC unit size', () => {
    for (const t of ATTACH_TYPES) {
      const g = t.make();
      expect(windsOutward(g)).toBe(true);
      expect((g.index?.count ?? 0) / 3).toBeGreaterThan(0);
      expect((g.index?.count ?? 0) / 3).toBeLessThan(160);
      g.computeBoundingBox();
      const bb = g.boundingBox;
      if (!bb) throw new Error('bounds');
      if (t.id === PROP_TYPE.acUnit) {
        expect(bb.max.x - bb.min.x).toBeCloseTo(AC_UNIT_SIZE.w, 5);
        expect(bb.max.y).toBeCloseTo(AC_UNIT_SIZE.h, 5);
        expect(bb.max.z).toBeLessThan(AC_UNIT_SIZE.front + 0.02);
        expect(bb.min.z).toBeGreaterThanOrEqual(0);
      } else {
        expect(bb.min.y).toBeCloseTo(0, 5);
        expect(bb.max.y).toBeCloseTo(1, 5);
        expect(bb.min.z).toBeGreaterThanOrEqual(0);
      }
    }
    expect(AC_SIZE.back).toBeLessThan(AC_SIZE.front);
    expect(acUnitModel().getAttribute('color')).toBeDefined();
  });

  it('are drawn by the attachment field only (not the prop pools or sign field)', () => {
    const ids = ATTACH_TYPES.map((t) => t.id);
    expect(ids).toEqual([PROP_TYPE.acUnit, PROP_TYPE.pipeDuct, PROP_TYPE.drainPipe]);
    for (const id of ids) {
      expect(PROP_TYPE_IDS).not.toContain(id);
      expect(SIGN_TYPES.map((t) => t.id)).not.toContain(id);
    }
  });
});

describe('attachment field', () => {
  const key = packCellKey(0, 0, 0);
  const origin = { x: 1000, y: 0, z: 2000 };
  const props = [
    batch(PROP_TYPE.acUnit, [
      [10, 3, 5, 0, 1.05],
      [400, 3, 5, 0, 1],
    ]),
    batch(PROP_TYPE.pipeDuct, [[11, 3.3, 5, 0, 1.8]]),
    batch(PROP_TYPE.drainPipe, [[20, 0, 5, 1.5, 6.85]]),
    batch(PROP_TYPE.signProjecting, [[30, 4, 5, 0, 1]]),
    batch(99, [[40, 0, 5, 0, 1]]),
  ];

  it('fills each type within its distance, hidden until compiled, relative to the render origin', () => {
    const f = createAttachField(new MeshStandardNodeMaterial());
    f.addCell(key, origin, props);
    expect(f.stats().instances).toBe(4);
    const cam = { x: 1000, y: 2, z: 2000 };
    expect(f.update(cam, { x: 0, y: 0, z: 0 }, false)).toBe(true);
    expect(f.stats()).toMatchObject({ visible: 3, pools: 0, ready: false });
    f.setReady();
    f.update(cam, { x: 1000, y: 0, z: 2000 }, false);
    expect(f.stats()).toMatchObject({ visible: 3, pools: 3, ready: true });
    const ac = f.root.children[0] as Mesh;
    const ipos = ac.geometry.getAttribute('_ipos').array as Float32Array;
    expect(Array.from(ipos.subarray(0, 4))).toEqual([10, 3, 5, 0]);
    expect(Object.keys(ac.geometry.attributes).length).toBeLessThanOrEqual(8);
    expect(f.update(cam, { x: 1000, y: 0, z: 2000 }, false)).toBe(false);
    f.removeCell(key);
    f.update(cam, { x: 1000, y: 0, z: 2000 }, false);
    expect(f.stats()).toMatchObject({ instances: 0, visible: 0, pools: 0 });
  });

  it('ignores old worlds without attachments', () => {
    const f = createAttachField(new MeshStandardNodeMaterial());
    f.addCell(key, origin, [batch(PROP_TYPE.utilityPole, [[1, 0, 1, 0, 1]])]);
    f.addCell(packCellKey(0, 1, 0), origin, undefined);
    f.setReady();
    f.update({ x: 1000, y: 0, z: 2000 }, origin, true);
    expect(f.stats()).toMatchObject({ instances: 0, visible: 0, pools: 0 });
  });

  it('scales AC units uniformly and pipes along y, with per-type palettes', () => {
    const ranges = ATTACH_TYPES.map((t) => [t.palette, t.palette + Math.max(...t.variants)]);
    for (let i = 0; i < 64; i++) {
      const ac = attachVariant(PROP_TYPE.acUnit, i * 1.7, 3, i * 0.3, 1.04);
      expect(ac.slice(0, 3)).toEqual([1.04, 1.04, 1.04]);
      const duct = attachVariant(PROP_TYPE.pipeDuct, i * 1.7, 3, i * 0.3, 2.5);
      expect(duct.slice(0, 3)).toEqual([1, 2.5, 1]);
      const drain = attachVariant(PROP_TYPE.drainPipe, i * 1.7, 0, i * 0.3, 7);
      [ac, duct, drain].forEach((x, k) => {
        const [lo, hi] = ranges[k] as [number, number];
        expect(x[3] >= lo && x[3] <= hi).toBe(true);
      });
    }
    expect(attachVariant(PROP_TYPE.acUnit, 1, 2, 3, 1)).toEqual(attachVariant(PROP_TYPE.acUnit, 1, 2, 3, 1));
    expect(ATTACH_PALETTE.length).toBe(12);
  });
});

describe('facade floor table (core ↔ render)', () => {
  it('matches the facadeGrid class floor heights and the retail ground floor', () => {
    expect(FACADE_FLOOR_M).toEqual(FACADE_CLASS_TABLE.map((v) => v.x));
    expect(FACADE_RETAIL_FLOOR_M).toBe(RETAIL_FLOOR_M);
  });
});
