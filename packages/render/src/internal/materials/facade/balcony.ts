// 절차 파사드 ⑥ 맨션 발코니(07 §5-7, M05-T07): 맨션 클래스 2층 이상 층마다 — 앞 난간판(층 바닥 0.12–1.1 m, 건물마다 유리풍 또는 콘크리트 판),
// 슬래브 끝(0–0.12 m 밝은 콘크리트), 베이 경계 칸막이(0.12 m). 그 뒤 벽·창은 깊이 1.2 m 시차(POM 한 단계 — 시선 방향으로 u·v를 밀어 창 격자를 다시 셈),
// 슬래브 아래 그늘(천장 0.6 m AO). 기하 추가 없음(파이프라인 슬래브 압출은 필요할 때 ADR). see ADR-0055
// 생활감(M12-T10, ADR-0113) balconyLife: 빨래(난간판 0.45 m 안 시차 면)·이불(난간 위) — 파사드 셰이더 끝에서, 맨션 발코니·낮만 실제 분기.
import {
  cameraPosition,
  Fn,
  float,
  floor,
  fract,
  hash,
  If,
  max,
  mix,
  normalWorld,
  positionWorld,
  select,
  smoothstep,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import type { Node as TslNode } from 'three/webgpu';
import type { B, F, FacadeGrid, FacadeInputs, V3 } from './grid.ts';
import { FACADE_CLASS, facadeGrid } from './grid.ts';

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

export function facadeBalcony(i: FacadeInputs, g: FacadeGrid, t: V3, b: V3): BalconySample {
  const active = i.cls
    .equal(FACADE_CLASS.mansion)
    .and(g.isGround.not())
    .and(g.isParapet.not())
    .and(i.isRoof.not())
    .and(i.faceW.greaterThan(2));
  const view = cameraPosition.sub(positionWorld).normalize();
  const vn = max(view.dot(normalWorld), 0.25);
  const shift = vec2(view.dot(t), view.dot(b)).mul(float(DEPTH_M).div(vn));
  const slab = float(1).sub(smoothstep(SLAB_M - 0.02, SLAB_M, g.ly));
  const rail = smoothstep(SLAB_M - 0.01, SLAB_M, g.ly).mul(
    float(1).sub(smoothstep(RAIL_TOP_M - 0.02, RAIL_TOP_M, g.ly)),
  );
  const edge = g.lx.min(g.bayW.sub(g.lx));
  const fin = float(1).sub(smoothstep(FIN_M * 0.5 - 0.01, FIN_M * 0.5, edge));
  const front = slab.add(rail).add(fin).min(1);
  const glassy = hash(i.tint.add(0.37)).lessThan(0.5);
  const railColor = select(glassy, vec3(0.32, 0.36, 0.38), vec3(0.52, 0.5, 0.47));
  const albedo = mix(mix(railColor, vec3(0.58, 0.57, 0.55), slab), vec3(0.5, 0.49, 0.47), fin);
  const roughness = mix(select(glassy, float(0.25), float(0.85)), float(0.85), slab.max(fin));
  // 안쪽: 천장(시차 좌표의 층 위쪽) 그늘 + 전체 약간 어둡게.
  const lyIn = g.ly.sub(shift.y);
  const ao = float(0.82).mul(float(1).sub(smoothstep(g.thisFloorH.sub(0.6), g.thisFloorH, lyIn).mul(0.4)));
  return {
    active,
    front: select(active, front, float(0)),
    albedo,
    roughness,
    ao: select(active, ao, float(1)),
    shift: select(active, shift, vec2(0, 0)),
  };
}

/** 옷 색(선형, 해시 0..1 → 7색 — 배열 균일 버퍼 대신 select 사슬). */
const clothColor = (h: F): V3 =>
  select(
    h.lessThan(0.3),
    vec3(0.82, 0.82, 0.8),
    select(
      h.lessThan(0.45),
      vec3(0.62, 0.72, 0.84),
      select(
        h.lessThan(0.58),
        vec3(0.86, 0.66, 0.7),
        select(
          h.lessThan(0.7),
          vec3(0.78, 0.74, 0.62),
          select(
            h.lessThan(0.8),
            vec3(0.12, 0.16, 0.3),
            select(h.lessThan(0.9), vec3(0.82, 0.74, 0.32), vec3(0.45, 0.46, 0.48)),
          ),
        ),
      ),
    ),
  );
const futonColor = (h: F): V3 =>
  select(
    h.lessThan(0.4),
    vec3(0.84, 0.84, 0.82),
    select(h.lessThan(0.7), vec3(0.8, 0.76, 0.66), vec3(0.64, 0.74, 0.86)),
  );

/** 싼 의사난수 0..1(sin 해시 — 옷 칸 변형, 정수 해시보다 가볍다). */
const sinHash = (a: F, b: F): F => fract(a.mul(12.9898).add(b.mul(78.233)).sin().mul(43758.5453));

/**
 * 발코니 생활감(M12-T10, ADR-0113) → vec4(색, 덮임): 빨래 = 앞면 베이(LAUNDRY_P × life)의 난간판 LAUNDRY_DEPTH_M 안 시차 면 — 천장 0.5 m 아래 장대 +
 * 옷 칸(80 %, 길이 0.4–0.95 m, 그늘 0.8 — 앞 덮개(슬래브·난간·칸막이) 뒤, 칸막이 너머 이웃 베이는 안 보인다), 이불 = 난간에 걸친 1.4 m 판(FUTON_P × life, 앞면 — 그 위).
 * 파사드 셰이더 **끝**에서, 실제 분기(If)로: 맨션·지붕 아님·life > 0 → 층 격자 재계산 + 베이 정수 해시 1개 → 빨래 베이만 옷 칸(sin 해시) → 이불.
 * 실제 GPU 골든(맨션 뷰): 앞에서 계산하면 결과가 창·실내 셰이딩 내내 살아 있어 맨션이 아닌 벽까지 +0.37 ms, 분기 안에 해시 3개면 맨션 픽셀 +0.4 ms였다.
 * 해시 입력은 2^24 안 정수(TSL hash는 정수로 자른다 — M12-T09).
 */
export function balconyLife(i: FacadeInputs, t: V3, b: V3, front: F, life: F): TslNode<'vec4'> {
  return Fn(() => {
    const out = vec4(0).toVar();
    If(i.cls.equal(FACADE_CLASS.mansion).and(i.isRoof.not()).and(life.greaterThan(0.001)), () => {
      const g = facadeGrid(i);
      const balcony = g.isGround.not().and(g.isParapet.not()).and(i.faceW.greaterThan(2));
      const seed = i.tint.add(floor(i.faceW).mul(7)).mod(4000);
      const hb = hash(g.bayIdx.add(g.floorIdx.mod(64).mul(64)).add(seed.mul(4096)));
      If(balcony.and(hb.lessThan(life.mul(LAUNDRY_P))), () => {
        const view = cameraPosition.sub(positionWorld).normalize();
        const sh = vec2(view.dot(t), view.dot(b)).mul(float(LAUNDRY_DEPTH_M).div(max(view.dot(normalWorld), 0.25)));
        const lx = i.u.sub(sh.x).sub(g.bayIdx.mul(g.bayW));
        const ly = g.ly.sub(sh.y);
        const pole = g.thisFloorH.sub(POLE_DROP_M);
        const hs = sinHash(floor(lx.div(GARMENT_W_M)), hb);
        const f = fract(lx.div(GARMENT_W_M));
        const garment = hs
          .lessThan(0.8)
          .and(f.greaterThan(0.1))
          .and(f.lessThan(0.9))
          .and(ly.lessThan(pole.sub(0.03)))
          .and(ly.greaterThan(pole.sub(hs.mul(0.55).add(0.4))));
        const bar = ly.greaterThan(pole.sub(0.03)).and(ly.lessThan(pole));
        const inside = lx
          .greaterThan(0.2)
          .and(lx.lessThan(g.bayW.sub(0.2)))
          .and(ly.greaterThan(SLAB_M));
        const cover = select(inside.and(garment.or(bar)), float(1), float(0)).mul(float(1).sub(front));
        out.assign(vec4(select(bar, vec3(0.42, 0.43, 0.45), clothColor(fract(hs.mul(7.31))).mul(0.8)), cover));
      });
      const hf = fract(hb.mul(4096.37));
      If(balcony.and(hf.lessThan(life.mul(FUTON_P))), () => {
        const cx = g.bayW.mul(0.5).add(fract(hb.mul(13.7)).sub(0.5).mul(g.bayW.sub(1.6).max(0)));
        const on = g.lx
          .sub(cx)
          .abs()
          .lessThan(0.7)
          .and(g.ly.greaterThan(0.5))
          .and(g.ly.lessThan(RAIL_TOP_M + 0.06));
        If(on, () => {
          out.assign(vec4(futonColor(fract(hb.mul(91.3))), 1));
        });
      });
    });
    return out;
  })();
}
