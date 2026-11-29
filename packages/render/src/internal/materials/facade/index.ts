// 절차 파사드 머티리얼(M_FACADE, 07 §5): 격자(grid) → 벽 재질(walls) + 창(windows) + 1층 상점(retail) + 디테일(details) + 맨션 발코니(balcony, 시차 격자) → PBR.
// 유리 = 반사 유전체 + 실내 매핑(interior.ts) + 블라인드(glass.ts, M03-T05). 야간 점등 = lighting/night.ts(M09-T03 — 클래스·시각·창 시드).
import { float, mix, normalWorld, smoothstep, vec3 } from 'three/tsl';
import { type Material, MeshStandardNodeMaterial } from 'three/webgpu';
import { nightU, windowNightGain } from '../../lighting/night.ts';
import type { EnvUniforms } from '../../weather/wetness.ts';
import { glassShading } from '../glass.ts';
import type { MaterialLibrary } from '../library.ts';
import { skyAo } from '../sky-ao.ts';
import { perturbWorld } from '../textured.ts';
import { balconyLife, facadeBalcony } from './balcony.ts';
import { facadeDetails } from './details.ts';
import type { F } from './grid.ts';
import { facadeGrid, facadeInputs } from './grid.ts';
import { facadeInterior } from './interior.ts';
import { facadeRetail } from './retail.ts';
import { facadeWall, wallFloor } from './walls.ts';
import { facadeWindows } from './windows.ts';

/** 밤 1층 간판 띠 발광 배율(장면 단위 — 실제 GPU에서 조정). */
const FASCIA_NIGHT_GLOW = 0.7;
/** 창 프레임(알루미늄 새시) 선형 색·거칠기. */
export const FRAME_COLOR = vec3(0.32, 0.33, 0.34);

/**
 * 발코니 생활감 정도(빨래·이불, M12-T10): 낮(밤 정도 0.35 → 0.65에서 사라짐) × 마름(젖음 0.05–0.25) × 비 없음.
 * env 없음(단위 테스트) = 낮 기준만.
 */
function lifeLevel(env: EnvUniforms | undefined): F {
  const day = float(1).sub(smoothstep(0.35, 0.65, nightU));
  if (!env) return day;
  return day.mul(float(1).sub(smoothstep(0.05, 0.25, env.wetness))).mul(float(1).sub(smoothstep(0, 0.05, env.rain)));
}

export function createFacadeMaterial(lib: MaterialLibrary, env?: EnvUniforms): Material {
  const m = new MeshStandardNodeMaterial({ roughness: 0.8, metalness: 0 });
  m.name = 'facade_default';
  const i = facadeInputs();
  const g = facadeGrid(i);
  const wall = facadeWall(lib, i);
  // 맨션 발코니: 안쪽 벽·창은 시선 방향으로 민 좌표의 격자(gIn) — 다른 클래스는 이동 0이라 g와 같다.
  const bal = facadeBalcony(i, g, wall.t, wall.b);
  const gIn = facadeGrid({ ...i, u: i.u.sub(bal.shift.x), v: i.v.sub(bal.shift.y) });
  const r = facadeRetail(i, g);
  const w = facadeWindows(i, gIn, i.isRoof.or(r.active));
  const d = facadeDetails(i, g);
  const wallAlbedo = wallFloor(wall.albedo).mul(d.albedoMul);
  const open = float(1).sub(bal.front);
  const glass = w.glass.add(r.glass).min(1).mul(open);
  const frame = w.frame.add(r.frame).min(1).mul(open);
  const interior = facadeInterior(lib, i, gIn, wall.t, normalWorld, w.cell, glass);
  // 야간 점등(M09-T03): 창마다 시드 결정론으로 켜짐/꺼짐 — 밤에 모든 창이 켜지던 문제(07 §5-5).
  const gs = glassShading({
    glass,
    interior: interior.color.mul(windowNightGain(float(i.cls), w.cell)),
    blind: w.blindMask.mul(w.glass),
    y: gIn.ly,
    curtain: i.curtain,
    tint: w.glassColor,
    n: normalWorld,
  });
  let albedo = mix(wallAlbedo, FRAME_COLOR, frame);
  albedo = mix(albedo, r.paint, r.paintMask);
  albedo = mix(albedo, gs.albedo, glass);
  const wallRough = wall.orm.y.add(d.roughAdd).min(1);
  let rough = mix(wallRough, float(0.4), frame);
  rough = mix(rough, r.roughness, r.paintMask);
  rough = mix(rough, gs.roughness, glass);
  albedo = mix(albedo, bal.albedo, bal.front);
  rough = mix(rough, bal.roughness, bal.front);
  // 발코니 생활감(M12-T10): 셰이더 끝에서(맨션 발코니·낮만 분기) — 빨래·이불이 창·유리·벽을 덮는다.
  const life = balconyLife(i, wall.t, wall.b, bal.front, lifeLevel(env));
  albedo = mix(albedo, life.xyz, life.w);
  rough = mix(rough, float(0.92), life.w);
  const cloth = float(1).sub(life.w);
  const metal = mix(mix(wall.orm.z, float(0.7), frame), r.metal, r.paintMask)
    .mul(float(1).sub(glass))
    .mul(cloth);
  const opaque = float(1).sub(glass).sub(frame).sub(r.paintMask).max(0).mul(cloth);
  m.colorNode = albedo;
  m.emissiveNode = gs.emissive.add(r.glow.mul(nightU.mul(FASCIA_NIGHT_GLOW)));
  m.roughnessNode = rough;
  m.metalnessNode = metal;
  m.aoNode = mix(float(1), wall.orm.x, opaque)
    .mul(skyAo())
    .mul(d.ao)
    .mul(mix(bal.ao, float(1), bal.front));
  // 벽 법선 맵은 불투명 벽 부분에만(유리·프레임은 평면).
  const nTS = mix(vec3(0, 0, 1), wall.normalTS, opaque);
  m.normalNode = perturbWorld(nTS, wall.t, wall.b, normalWorld);
  return m;
}
