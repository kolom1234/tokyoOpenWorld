// 지붕 사진 지도 셰이더 노드(M12-T11, ADR-0114): 배열 텍스처(자리표시 1×1 → 첫 설치 때 roof-maps가 `.value` 교체 — 파생 노드는
// referenceNode로 따라간다)와 객체 uniform `roofMap`(x = 배열 층 또는 −1, yz = 지도 서북 모서리 셀 로컬 m, w = 1/한 변) — 건물 메시 userData.roofMap.
// 모듈 단일 인스턴스(렌더 컨텍스트 1개 — night.ts nightU와 같은 방식).
import { dFdx, dFdy, Fn, If, int, texture, uniform, varying, vec4 } from 'three/tsl';
import {
  ClampToEdgeWrapping,
  DataArrayTexture,
  LinearFilter,
  LinearMipmapLinearFilter,
  type Object3D,
  SRGBColorSpace,
  type Node as TslNode,
  Vector4,
} from 'three/webgpu';
import type { B } from '../materials/facade/grid.ts';
import { instanceVec4 } from '../materials/instance-data.ts';

/** 지도 없음(슬롯 −1). 공유 — 바꾸지 말 것. */
export const ROOF_NONE = new Vector4(-1, 0, 0, 0);

function placeholder(): DataArrayTexture {
  const t = new DataArrayTexture(new Uint8Array([128, 128, 128, 255]), 1, 1, 1);
  t.magFilter = LinearFilter;
  t.minFilter = LinearMipmapLinearFilter;
  t.generateMipmaps = false;
  // 샘플러는 이 자리표시 기준으로 만들어진다(library.ts와 같은 이유) → 최종 배열과 같은 필터·이방성을 미리.
  t.anisotropy = 4;
  t.wrapS = ClampToEdgeWrapping;
  t.wrapT = ClampToEdgeWrapping;
  t.colorSpace = SRGBColorSpace;
  t.needsUpdate = true;
  return t;
}

const base = placeholder();

/** 지붕 사진 배열 텍스처 노드(값은 roof-maps가 교체). */
export const roofTexture = texture(base);

/** 객체별 지도 배치(onObjectUpdate — 그리는 메시의 userData.roofMap). */
export const roofMap = uniform(new Vector4(-1, 0, 0, 0), 'vec4').onObjectUpdate(
  ({ object }) => ((object as Object3D | null)?.userData.roofMap as Vector4 | undefined) ?? ROOF_NONE,
);

/**
 * 지붕 사진 알베도(선형) + 가중치 w(0|1): `want`(사진 지붕 건물의 위를 보는 면)이고 슬롯이 있을 때만 실제 분기로 표본.
 * UV = (셀 로컬 x, z − 서북 모서리) / 한 변 — 기울기는 분기 밖에서(분기 안 암시 미분은 쿼드 가장자리에서 밉이 흔들린다).
 */
export function roofPhoto(cellXZ: TslNode<'vec2'>, want: B): TslNode<'vec4'> {
  // 배치 페이지(ADR-0122 Amendment 1)는 인스턴스 데이터, 개별 메시는 객체 uniform — 정점에서 한 번 읽어 flat varying으로.
  const map = varying(instanceVec4(0, roofMap), 'v_roofMap').setInterpolation('flat');
  const uv = cellXZ.sub(map.yz).mul(map.w);
  const gx = dFdx(uv);
  const gy = dFdy(uv);
  return Fn(() => {
    const out = vec4(0).toVar();
    If(want.and(map.x.greaterThanEqual(0)), () => {
      out.assign(vec4(roofTexture.sample(uv).depth(int(map.x)).grad(gx, gy).rgb, 1));
    });
    return out;
  })();
}
