// 환경 조명(07 §6): 하늘에서 동적 큐브맵 → PMREM(`SkyEnvironmentNode`) → scene.environmentNode.
// 확산·반사 간접광을 환경맵이 주므로 AtmosphereLight의 간접(하늘 조도)은 끈다(이중 계산 방지). 갱신 = 카메라 이동 ≥ 1 km 또는 태양 각도 변화(라이브러리 임계값).
// 지평선 아래(ADR-0115): takram 하늘은 아래 광선을 지면에서 끊고 지면 복사를 넣지 않아 아래 반구가 거의 검정이었다 — 위에서 본 금속 벽(파사드
// metal 그룹)이 그 검정을 비춰 상공 조망에 검은 덩어리가 됐다. 아래 반구 = 산란 + 지면 휘도(도시 유효 반사율 / π × 수평면 조도).

import type { AtmosphereLight } from '@takram/three-atmosphere/webgpu';
import {
  getAtmosphereContext,
  getSplitIlluminance,
  type SkyNode,
  skyEnvironment,
} from '@takram/three-atmosphere/webgpu';
import {
  cameraProjectionMatrixInverse,
  cameraWorldMatrix,
  Fn,
  positionGeometry,
  smoothstep,
  uniform,
  vec4,
} from 'three/tsl';
import type { Scene, Node as TslNode } from 'three/webgpu';

/** 큐브 한 면 크기(px). 하늘만 담는 저주파 환경이라 64면 충분(PMREM 거칠기 단계가 흐림을 더한다). */
export const ENV_CUBE_SIZE = 64;
/** 도시 지면 유효 반사율(아스팔트·콘크리트·건물 그늘의 평균). 지면 휘도 = 이 값 / π × 조도. */
export const GROUND_ALBEDO = 0.12;
/** 지면 휘도가 다 들어오는 내려본 각(sin) — 지평선 바로 아래는 먼 연무(산란)가 지배한다. */
export const GROUND_FADE = 0.08;
/** 구름 배율이 이만큼 바뀌면 큐브맵을 다시 굽는다(날씨 전환은 느리다). */
const DIRECT_STEP = 0.05;

export interface EnvProbe {
  /** 지면 직사광 배율(넓은 면적 평균 구름 가림 — 1 = 맑음). 크게 바뀌면 다시 굽는다. */
  setGroundDirect(k: number): void;
  dispose(): void;
}

/** 하늘 노드 + 지평선 아래 지면 휘도. 방향 = takram SkyNode와 같은 계산(큐브 카메라 면의 역투영). */
function withGround(sky: SkyNode, direct: TslNode<'float'>): TslNode<'vec3'> {
  return Fn((builder) => {
    const { matrixWorldToECEF, sunDirectionECEF, cameraPositionUnit, altitudeCorrectionUnit } =
      getAtmosphereContext(builder);
    const view = cameraProjectionMatrixInverse.mul(vec4(positionGeometry, 1)).xyz;
    const dir = cameraWorldMatrix.mul(vec4(view, 0)).xyz.normalize();
    const up = matrixWorldToECEF.mul(vec4(0, 1, 0, 0)).xyz;
    const e = getSplitIlluminance(cameraPositionUnit.add(altitudeCorrectionUnit), up, sunDirectionECEF);
    const ground = e
      .get('direct')
      .mul(direct)
      .add(e.get('indirect'))
      .mul(GROUND_ALBEDO / Math.PI);
    return (sky as unknown as TslNode<'vec3'>).add(ground.mul(smoothstep(0, GROUND_FADE, dir.y.negate())));
  })() as unknown as TslNode<'vec3'>;
}

export function attachEnvProbe(scene: Scene, light: AtmosphereLight, size = ENV_CUBE_SIZE): EnvProbe {
  const env = skyEnvironment(size);
  const sky = env.skyNode;
  const direct = uniform(1);
  // SkyEnvironmentNode는 setup에서 skyNode를 큐브 머티리얼 fragmentNode로 쓴다(그 밖의 쓰임 없음 — 0.19.1).
  env.skyNode = withGround(sky, direct) as unknown as SkyNode;
  scene.environmentNode = env as unknown as NonNullable<Scene['environmentNode']>;
  light.indirect.value = false;
  return {
    setGroundDirect(k) {
      if (Math.abs(k - direct.value) < DIRECT_STEP) return;
      direct.value = k;
      env.needsUpdate = true;
    },
    dispose() {
      scene.environmentNode = null;
      light.indirect.value = true;
      env.dispose();
      sky.dispose();
    },
  };
}
