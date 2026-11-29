// 파사드 부착물 머티리얼(M12-T10): 인스턴스 `_ipos`(렌더 좌표·yaw)·`_iatt`(배율 xyz, 팔레트 번호) → 셰이더 배치(법선 회전), 색 = 정점색 × 팔레트.
// 배율은 실외기 균일·관 y만(축 정렬 면이라 법선은 회전만). 정지 물체 = positionPrevious도 같은 배치(TAA 히스토리, ADR-0066 후속). see ADR-0113
import {
  attribute,
  cos,
  Fn,
  float,
  int,
  normalLocal,
  positionLocal,
  positionPrevious,
  sin,
  uniformArray,
  vec3,
  vec4,
} from 'three/tsl';
import { type Material, MeshStandardNodeMaterial, Vector4 } from 'three/webgpu';

/** (색 배수 rgb, 거칠기) — 실외기 0–3, 배관 커버 4–7, 선홈통 8–11(field ATTACH_TYPES palette). */
export const ATTACH_PALETTE: readonly Vector4[] = [
  new Vector4(1, 1, 1, 0.55),
  new Vector4(0.92, 0.95, 1, 0.5),
  new Vector4(1, 0.95, 0.86, 0.55),
  new Vector4(0.58, 0.6, 0.62, 0.6),
  new Vector4(1, 1, 1, 0.5),
  new Vector4(0.98, 0.92, 0.8, 0.5),
  new Vector4(0.88, 0.89, 0.9, 0.5),
  new Vector4(0.72, 0.7, 0.66, 0.6),
  new Vector4(1, 1, 1, 0.45),
  new Vector4(0.5, 0.38, 0.3, 0.45),
  new Vector4(1.55, 1.55, 1.5, 0.4),
  new Vector4(0.3, 0.3, 0.32, 0.4),
];

export function createAttachMaterial(): Material {
  const m = new MeshStandardNodeMaterial({ vertexColors: true, roughness: 0.55, metalness: 0.05 });
  m.name = 'attach';
  const ipos = attribute('_ipos', 'vec4');
  const iatt = attribute('_iatt', 'vec4');
  m.positionNode = Fn(() => {
    const c = cos(ipos.w);
    const s = sin(ipos.w);
    const p = positionLocal.mul(iatt.xyz);
    const n = normalLocal;
    normalLocal.assign(vec3(n.x.mul(c).add(n.z.mul(s)), n.y, n.z.mul(c).sub(n.x.mul(s))));
    const placed = vec3(p.x.mul(c).add(p.z.mul(s)), p.y, p.z.mul(c).sub(p.x.mul(s))).add(ipos.xyz);
    positionPrevious.assign(placed);
    return placed;
  })();
  // 인스턴스 상수도 보간을 거치면 b0+b1+b2 ≠ 1 오차가 정수 경계를 넘을 수 있다(ADR-0030 §4) → 반올림.
  const pal = uniformArray<'vec4'>([...ATTACH_PALETTE], 'vec4').element(int(iatt.w.add(0.5)));
  m.colorNode = vec4(pal.xyz, 1);
  m.roughnessNode = pal.w;
  m.metalnessNode = float(0.05);
  return m;
}
