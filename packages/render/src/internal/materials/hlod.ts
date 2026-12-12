// HLOD 머티리얼: 기본 단색 PBR + 자식 16영역 표시·디더 페이드. 셀별 페이드 16개는 per-object uniform(vec4 × 4, objectGroup) — 배치 페이지에서는
// 인스턴스 데이터 슬롯 0–3(ADR-0122 Amendment 1, instance-data.ts) — 으로, 정점 `_child`(0..15)가 자기 값을 고른다 → 자식을 따로 숨긴다.
// 페이드 0 = 정점 붕괴(래스터 없음), 0 < f < 1 = alphaHash 디더. 디더(discard)는 깊이 쓰기를 늦춰 원경 겹침 비용을 키운다 →
// 평소엔 불투명 변형, 페이드 중인 셀만 alphaHash 변형(ADR-0039, cell-node syncHlodMaterials — 배치는 디더 쌍둥이로 swap).
// see docs/06-world-streaming.md §5, docs/05-tile-format.md §4(hlod.mesh), ADR-0024
import { abs, attribute, dot, max, positionLocal, step, uniform, varying, vec4 } from 'three/tsl';
import { type Material, MeshStandardNodeMaterial, type Object3D, Vector4 } from 'three/webgpu';
import { canopyShade } from './canopy.ts';
import { hlodFacade } from './hlod-facade.ts';
import { instanceVec4 } from './instance-data.ts';
import { landcoverNodes } from './landcover.ts';
import type { MaterialLibrary } from './library.ts';

/** 셀 메시 userData에 두는 페이드(자식 4개씩 vec4 × 4). 같은 셀의 지형·건물 메시가 같은 배열을 공유한다. */
export interface HlodFadeData {
  hlodFade: readonly [Vector4, Vector4, Vector4, Vector4];
}

export function createHlodFades(): HlodFadeData['hlodFade'] {
  return [new Vector4(1, 1, 1, 1), new Vector4(1, 1, 1, 1), new Vector4(1, 1, 1, 1), new Vector4(1, 1, 1, 1)];
}

const FALLBACK = [new Vector4(1, 1, 1, 1), new Vector4(1, 1, 1, 1), new Vector4(1, 1, 1, 1), new Vector4(1, 1, 1, 1)];

function fadesOf(object: Object3D | null | undefined): readonly Vector4[] {
  return (object?.userData as Partial<HlodFadeData> | undefined)?.hlodFade ?? FALLBACK;
}

/**
 * color·roughness 단색 PBR + 자식 페이드. 머티리얼 ID × {불투명, 페이드} 1개씩(모든 HLOD 셀 공유 → 파이프라인 2개).
 * 건물(facade_default)은 L0 파사드 근사(hlod-facade.ts — 레이어 평균색·팔레트·낮/밤 창·밑동 AO, M12-T01).
 */
export function createHlodMaterial(
  name: string,
  color: number,
  roughness: number,
  fading = false,
  lib?: MaterialLibrary,
): Material {
  const m = new MeshStandardNodeMaterial({ color, roughness, metalness: 0 });
  if (name === 'facade_default' && lib) {
    const f = hlodFacade(lib);
    m.colorNode = f.color;
    m.roughnessNode = f.roughness;
    m.metalnessNode = f.metalness;
    m.aoNode = f.ao;
    m.emissiveNode = f.emissive;
  } else if (name === 'terrain_ground' && lib) {
    // 원경 지면 분류(M12-T04): 토지피복 텍스처 → 레이어 평균색·물 거칠기.
    const t = landcoverNodes(lib);
    m.colorNode = t.color.mul(canopyShade()); // 수관 아래 그늘(ADR-0118) — L1 원경 나무(ADR-0112) 아래도
    m.roughnessNode = t.roughness;
  }
  m.name = fading ? `hlod:${name}:fade` : `hlod:${name}`;
  m.alphaHash = fading;
  // 배치 페이지(ADR-0122 Amendment 1)는 인스턴스 데이터 슬롯 g, 개별 메시는 객체 uniform.
  const groups = [0, 1, 2, 3].map((g) =>
    instanceVec4(
      g,
      uniform(new Vector4(1, 1, 1, 1), 'vec4').onObjectUpdate(({ object }) => fadesOf(object)[g]),
    ),
  );
  const child = attribute('_child', 'float');
  // 원-핫 가중: max(0, 1 − |child − k|) — 정수 child에서 정확히 한 성분만 1.
  const weight = (g: number) =>
    max(vec4(0), vec4(1).sub(abs(vec4(child).sub(vec4(g * 4, g * 4 + 1, g * 4 + 2, g * 4 + 3)))));
  const [g0, g1, g2, g3] = groups as [
    (typeof groups)[number],
    (typeof groups)[number],
    (typeof groups)[number],
    (typeof groups)[number],
  ];
  const fade = dot(g0, weight(0))
    .add(dot(g1, weight(1)))
    .add(dot(g2, weight(2)))
    .add(dot(g3, weight(3)));
  // 정점에서 한 번(배치 페이지 = 인스턴스 데이터 4텍셀) → 프래그먼트는 varying(자식 영역은 삼각형마다 같다).
  m.opacityNode = varying(fade, 'v_hlodFade');
  // 완전히 숨긴 자식은 정점을 원점으로 붕괴 → 삼각형 퇴화(프래그먼트 비용 0).
  m.positionNode = positionLocal.mul(step(0.001, fade));
  return m;
}
