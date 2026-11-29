// 절차 파사드 ⑥ 맨션 발코니(07 §5-7, M05-T07): 맨션 클래스 2층 이상 층마다 — 앞 난간판(층 바닥 0.12–1.1 m, 건물마다 유리풍 또는 콘크리트 판),
// 슬래브 끝(0–0.12 m 밝은 콘크리트), 베이 경계 칸막이(0.12 m). 그 뒤 벽·창은 깊이 1.2 m 시차(POM 한 단계 — 시선 방향으로 u·v를 밀어 창 격자를 다시 셈),
// 슬래브 아래 그늘(천장 0.6 m AO). 기하 추가 없음(파이프라인 슬래브 압출은 필요할 때 ADR). see ADR-0055
// 생활감(M12-T10, ADR-0113): 빨래(난간판 0.45 m 안 시차 면 — 천장 0.5 m 아래 장대 + 옷)·이불(난간에 걸침, 앞면) — 낮·마른 날(life)만, 베이 해시.
import {
  cameraPosition,
  float,
  floor,
  fract,
  hash,
  int,
  max,
  mix,
  normalWorld,
  positionWorld,
  select,
  smoothstep,
  uniformArray,
  vec2,
  vec3,
} from 'three/tsl';
import { type Node as TslNode, Vector4 } from 'three/webgpu';
import type { B, F, FacadeGrid, FacadeInputs, V3 } from './grid.ts';
import { FACADE_CLASS } from './grid.ts';

/** 발코니 깊이(m) — 난간판에서 안쪽 벽까지. */
const DEPTH_M = 1.2;
const RAIL_TOP_M = 1.1;
const SLAB_M = 0.12;
const FIN_M = 0.12;
/** 빨래 면 깊이(m, 난간판부터)·장대(천장에서 아래 m)·옷 한 칸 폭(m). */
const LAUNDRY_DEPTH_M = 0.45;
const POLE_DROP_M = 0.5;
const GARMENT_W_M = 0.36;
/** 베이당 확률(life = 1 — 맑은 낮). */
export const LAUNDRY_P = 0.4;
export const FUTON_P = 0.07;
/** 옷·이불 선형 색(앞 4개 = 이불에도 쓰는 밝은 색). */
const CLOTH = uniformArray<'vec4'>(
  [
    new Vector4(0.82, 0.82, 0.8, 0),
    new Vector4(0.78, 0.74, 0.62, 0),
    new Vector4(0.62, 0.72, 0.84, 0),
    new Vector4(0.86, 0.66, 0.7, 0),
    new Vector4(0.12, 0.16, 0.3, 0),
    new Vector4(0.45, 0.46, 0.48, 0),
    new Vector4(0.82, 0.74, 0.32, 0),
    new Vector4(0.3, 0.45, 0.32, 0),
  ],
  'vec4',
);

type V2 = TslNode<'vec2'>;

export interface BalconySample {
  /** 이 픽셀이 발코니 층(맨션 2층 이상, 난간 띠·지붕 아님)인가. */
  active: B;
  /** 앞면(슬래브 끝·난간판·칸막이) 덮임 0..1 — 창·유리를 가린다. */
  front: F;
  albedo: V3;
  roughness: F;
  /** 안쪽(시차 면) 차폐 배수. */
  ao: F;
  /** 안쪽 벽 좌표 이동(u, v) m — 창 격자를 다시 셀 때 뺀다. */
  shift: V2;
}

interface Layer {
  cover: F;
  color: V3;
}

/** 건물·면 시드(정수 — TSL hash는 입력을 정수로 자른다, M12-T09). */
const faceSeed = (i: FacadeInputs): F =>
  hash(i.tint.add(floor(i.faceW).mul(256)))
    .mul(65536)
    .floor();

/** 빨래: 난간판 LAUNDRY_DEPTH_M 안 시차 면의 베이(LAUNDRY_P × life) — 장대 + 옷 칸(80 %, 길이 0.4–0.95 m, 8색). */
function laundry(i: FacadeInputs, g: FacadeGrid, sh: V2, life: F, seed: F): Layer {
  const u = i.u.sub(sh.x);
  const ly = g.ly.sub(sh.y);
  const bay = floor(u.div(g.bayW));
  const lx = u.sub(bay.mul(g.bayW));
  const on = hash(bay.add(g.floorIdx.mul(512)).add(seed))
    .lessThan(life.mul(LAUNDRY_P))
    .and(bay.greaterThanEqual(0))
    .and(ly.greaterThan(SLAB_M))
    .and(ly.lessThan(g.thisFloorH.sub(0.05)));
  const pole = g.thisFloorH.sub(POLE_DROP_M);
  const slot = floor(lx.div(GARMENT_W_M));
  const hs = hash(slot.add(bay.mul(16)).add(g.floorIdx.mul(8192)).add(seed.mul(16)));
  const f = fract(lx.div(GARMENT_W_M));
  const inBay = lx.greaterThan(0.2).and(lx.lessThan(g.bayW.sub(0.2)));
  const garment = hs
    .lessThan(0.8)
    .and(f.greaterThan(0.1))
    .and(f.lessThan(0.9))
    .and(ly.lessThan(pole.sub(0.03)))
    .and(ly.greaterThan(pole.sub(hs.mul(0.55).add(0.4))));
  const bar = ly.greaterThan(pole.sub(0.03)).and(ly.lessThan(pole));
  const cloth = CLOTH.element(int(fract(hs.mul(7.31)).mul(7.99))).xyz;
  return {
    cover: select(on.and(inBay).and(garment.or(bar)), float(1), float(0)),
    // 슬래브 아래 그늘(안쪽 ao를 받지 않는 앞 덮개라 색에 직접).
    color: select(bar, vec3(0.42, 0.43, 0.45), cloth.mul(0.8)),
  };
}

/** 이불: 난간에 걸친 1.4 m 판(FUTON_P × life, 베이 안 위치 해시) — 앞면, 밝은 4색. */
function futon(g: FacadeGrid, life: F, seed: F): Layer {
  const h = hash(g.bayIdx.add(g.floorIdx.mul(512)).add(seed).add(777_777));
  const cx = g.bayW.mul(0.5).add(fract(h.mul(13.7)).sub(0.5).mul(g.bayW.sub(1.6).max(0)));
  const on = h
    .lessThan(life.mul(FUTON_P))
    .and(g.lx.sub(cx).abs().lessThan(0.7))
    .and(g.ly.greaterThan(0.5))
    .and(g.ly.lessThan(RAIL_TOP_M + 0.06));
  return { cover: select(on, float(1), float(0)), color: CLOTH.element(int(fract(h.mul(5.3)).mul(3.99))).xyz };
}

/** life = 생활감 0..1(낮·마른 날 1 — 밤·비·젖음이면 빨래·이불 없음, index.ts). */
export function facadeBalcony(i: FacadeInputs, g: FacadeGrid, t: V3, b: V3, life: F = float(0)): BalconySample {
  const active = i.cls
    .equal(FACADE_CLASS.mansion)
    .and(g.isGround.not())
    .and(g.isParapet.not())
    .and(i.isRoof.not())
    .and(i.faceW.greaterThan(2));
  const view = cameraPosition.sub(positionWorld).normalize();
  const vn = max(view.dot(normalWorld), 0.25);
  const along = vec2(view.dot(t), view.dot(b)).div(vn);
  const shift = along.mul(DEPTH_M);
  const slab = float(1).sub(smoothstep(SLAB_M - 0.02, SLAB_M, g.ly));
  const rail = smoothstep(SLAB_M - 0.01, SLAB_M, g.ly).mul(
    float(1).sub(smoothstep(RAIL_TOP_M - 0.02, RAIL_TOP_M, g.ly)),
  );
  const edge = g.lx.min(g.bayW.sub(g.lx));
  const fin = float(1).sub(smoothstep(FIN_M * 0.5 - 0.01, FIN_M * 0.5, edge));
  const front = slab.add(rail).add(fin).min(1);
  const glassy = hash(i.tint.add(0.37)).lessThan(0.5);
  const railColor = select(glassy, vec3(0.32, 0.36, 0.38), vec3(0.52, 0.5, 0.47));
  const structure = mix(mix(railColor, vec3(0.58, 0.57, 0.55), slab), vec3(0.5, 0.49, 0.47), fin);
  const structRough = mix(select(glassy, float(0.25), float(0.85)), float(0.85), slab.max(fin));
  // 덮는 순서: 이불(난간 앞) > 슬래브·난간·칸막이 > 빨래(0.45 m 안) > 안쪽 벽·창.
  const seed = faceSeed(i);
  const lau = laundry(i, g, along.mul(LAUNDRY_DEPTH_M), life, seed);
  const fut = futon(g, life, seed);
  const albedo = mix(mix(lau.color, structure, front), fut.color, fut.cover);
  const roughness = mix(mix(float(0.9), structRough, front), float(0.95), fut.cover);
  const cover = front
    .add(lau.cover.mul(float(1).sub(front)))
    .max(fut.cover)
    .min(1);
  // 안쪽: 천장(시차 좌표의 층 위쪽) 그늘 + 전체 약간 어둡게.
  const lyIn = g.ly.sub(shift.y);
  const ao = float(0.82).mul(float(1).sub(smoothstep(g.thisFloorH.sub(0.6), g.thisFloorH, lyIn).mul(0.4)));
  return {
    active,
    front: select(active, cover, float(0)),
    albedo,
    roughness,
    ao: select(active, ao, float(1)),
    shift: select(active, shift, vec2(0, 0)),
  };
}
