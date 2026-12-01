// 절차 파사드 ③ 벽 재질(07 §5-3): 클래스 + 건물 해시(tintIdx)로 텍스처 배열 그룹·레이어 선택 × 클래스 팔레트 틴트. 지붕은 평지붕 콘크리트/경사 기와.

import { FACADE_PALETTE, FACADE_WALL_CHOICES } from '@sanpo/core';
import { float, hash, int, mix, normalize, normalWorld, select, uniformArray, vec2, vec3 } from 'three/tsl';
import { Vector3 } from 'three/webgpu';
import { roofPhoto } from '../../roofs/nodes.ts';
import { MATERIAL_GROUPS, type MaterialGroup, type MaterialLibrary } from '../library.ts';
import { type LayerSample, sampleLayer } from '../textured.ts';
import type { B, F, FacadeInputs, I, V3 } from './grid.ts';

/** 벽 그룹 후보·팔레트 = @sanpo/core facade-table(파이프라인 실측 tint 고르기와 같은 표, M12-T06). */
const PALETTE = FACADE_PALETTE.map(([r, g, b]) => new Vector3(r, g, b));
const WALL_CHOICES = FACADE_WALL_CHOICES as readonly (readonly MaterialGroup[])[];
const palette = uniformArray<'vec3'>(PALETTE, 'vec3');
const choices = uniformArray<'float'>(
  WALL_CHOICES.flat().map((g) => MATERIAL_GROUPS.indexOf(g)),
  'float',
);

export interface WallSample extends LayerSample {
  /** 월드 기준 T·B(법선 맵용). */
  t: V3;
  b: V3;
}

/**
 * 건물당 한 레이어: 벽 = 클래스 후보 4개 중 해시, 평지붕(ny > 0.97) = 콘크리트, 경사 지붕 = roof 그룹.
 * HLOD(hlod-facade.ts)도 같은 선택으로 레이어 평균색을 읽는다 — 원경 전환 때 건물 색이 바뀌지 않게.
 */
export function wallLayer(lib: MaterialLibrary, cls: I, tint: F, isRoof: B): I {
  // hash(float)는 정수부만 쓴다 → h1·h2가 같은 값이었다(그룹 슬롯에 레이어가 묶임). manifest layerSeed로 떼어 낸다(M12-T09, core facadeLayerIndex).
  const h1 = hash(tint.add(0.25));
  const h2 = hash(tint.add(0.75).add(lib.layerSeed));
  const pick = int(cls.toFloat().mul(4).add(h1.mul(4).floor().min(3)));
  const wallGroup: I = int(choices.element(pick));
  const roofGroup = select(
    normalWorld.y.greaterThan(0.97),
    int(MATERIAL_GROUPS.indexOf('concrete')),
    int(MATERIAL_GROUPS.indexOf('roof')),
  );
  return lib.layerOfIndex(select(isRoof, roofGroup, wallGroup), h2);
}

/**
 * 알베도 틴트: 벽 = 팔레트(tintIdx), 경사 지붕 = 1, 평지붕 = 방수 마감(M05-T07) — 건물 해시로 녹색 우레탄 30 %·밝은 시트 20 %·
 * 짙은 아스팔트 시트 10 %·콘크리트 그대로. 상공 조망의 균일한 회색 지붕을 깬다.
 */
export function wallTint(tint: F, isRoof: B): V3 {
  const rh = hash(tint.add(0.61));
  const coat = select(
    rh.lessThan(0.3),
    vec3(0.58, 0.78, 0.62),
    select(rh.lessThan(0.5), vec3(1.15, 1.15, 1.12), select(rh.lessThan(0.6), vec3(0.62, 0.62, 0.64), vec3(1))),
  );
  const roofTint = select(normalWorld.y.greaterThan(0.97), coat, vec3(1));
  return select(isRoof, roofTint, vec3(palette.element(int(tint.mod(8)))));
}

/** 건물당 한 레이어·한 틴트(wallLayer·wallTint). */
export function facadeWall(lib: MaterialLibrary, i: FacadeInputs): WallSample {
  const n = normalWorld;
  const layer = wallLayer(lib, i.cls, i.tint, i.isRoof);
  // 벽 UV0 = (m, m) → 이미지 위 = 월드 위(v 반전). 지붕 UV0 = 셀 로컬 (x, z).
  const uv0 = vec2(i.u, i.v);
  const st = select(i.isRoof, uv0, vec2(i.u, i.v.negate())).mul(lib.invTile(layer));
  const s = sampleLayer(lib, layer, st);
  const tint = wallTint(i.tint, i.isRoof);
  const tWall = normalize(vec3(n.z, 0, n.x.negate()));
  const t = select(i.isRoof, vec3(1, 0, 0), tWall);
  const b = select(i.isRoof, vec3(0, 0, -1), vec3(0, 1, 0));
  // 지붕 사진(M12-T11, ADR-0114): 사진 지붕 건물의 위를 보는 면만 셀 지도 알베도(실제 분기) — 나머지는 절차 지붕·벽 그대로.
  const photo = roofPhoto(uv0, i.roofPhoto.and(n.y.greaterThan(0.7)));
  return { albedo: mix(s.albedo.mul(tint), photo.xyz, photo.w), normalTS: s.normalTS, orm: s.orm, t, b };
}

/** 벽 알베도 밝기 안정화: 아주 어두운 텍스처(검은 타일)가 건물 전체를 검게 만들지 않게 하한. */
export function wallFloor(albedo: V3, k: F = float(0.08)): V3 {
  return mix(vec3(k), albedo, float(1).sub(k));
}
