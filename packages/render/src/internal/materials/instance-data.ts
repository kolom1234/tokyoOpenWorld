// 배치 페이지 인스턴스 데이터(렌더 CPU 3차 2단계, ADR-0122 Amendment 1): 객체별 uniform(onObjectUpdate — 파사드 roofMap·HLOD 페이드)을
// 페이지 하나에 셀 여러 개가 들어가도 셀마다 읽게 한다. 페이지마다 RGBA32F DataTexture(가로 = 인스턴스당 vec4 수, 세로 = 인스턴스 수)를 두고,
// 셰이더는 그리는 객체가 이 텍스처를 가진 배치 페이지면 textureLoad(슬롯, batchIndirectIndex), 아니면 원래 uniform을 쓴다(빌드 때 builder.object로 고른다).
// 같은 머티리얼의 페이지들은 노드 빌드 하나를 같이 쓴다(three 패치 — Amendment 2) → 텍스처 노드 값은 그리는 객체마다 바꿔 끼운다(OnObjectUpdate).
import { batchIndirectIndex, Fn, int, ivec2, OnObjectUpdate, textureLoad } from 'three/tsl';
import { DataTexture, FloatType, RGBAFormat, type Node as TslNode, type Vector4 } from 'three/webgpu';

/** 인스턴스 데이터를 가진 객체(배치 페이지·그 쌍둥이). */
export interface InstanceDataHost {
  readonly instanceData: DataTexture | null;
}

export function createInstanceDataTexture(instances: number, vec4s: number): DataTexture {
  const t = new DataTexture(new Float32Array(instances * vec4s * 4), vec4s, instances, RGBAFormat, FloatType);
  t.name = 'batch-instance-data';
  t.needsUpdate = true;
  return t;
}

/** 인스턴스 `id`의 vec4들을 텍스처 배열에 쓴다. 반환 = 값이 바뀌었음(호출자가 needsUpdate). */
export function writeInstanceVec4s(t: DataTexture, id: number, values: readonly Vector4[]): boolean {
  const data = t.image.data as Float32Array;
  const stride = t.image.width * 4;
  let changed = false;
  for (let s = 0; s < values.length && s < t.image.width; s++) {
    const v = values[s] as Vector4;
    const o = id * stride + s * 4;
    if (data[o] !== v.x || data[o + 1] !== v.y || data[o + 2] !== v.z || data[o + 3] !== v.w) {
      data[o] = v.x;
      data[o + 1] = v.y;
      data[o + 2] = v.z;
      data[o + 3] = v.w;
      changed = true;
    }
  }
  return changed;
}

/**
 * 객체별 vec4: 배치 페이지면 인스턴스 데이터 슬롯 `slot`, 아니면 `fallback`(onObjectUpdate uniform). 정점·프래그먼트 어느 단계에서도 —
 * batchIndirectIndex는 정점에서 batch()가 먼저 쓰고(setupPosition), 프래그먼트에서는 flat varying.
 */
export function instanceVec4(slot: number, fallback: TslNode<'vec4'>): TslNode<'vec4'> {
  // 입력 없는 Fn은 jsFunc(builder)로 불린다(three r186 ShaderCallNodeInternal.call) — 빌드마다 다시.
  const pick = Fn((builder: { object?: Partial<InstanceDataHost> | null }) => {
    const tex = builder.object?.instanceData;
    if (!tex) return fallback;
    const node = textureLoad(tex, ivec2(int(slot), int(batchIndirectIndex)));
    // 바인딩은 렌더 객체마다 복제되고 갱신 때 node.value를 읽는다 → 객체 갱신(그리기 전)에서 그 페이지의 텍스처로.
    OnObjectUpdate(({ object }) => {
      node.value = (object as Partial<InstanceDataHost> | null)?.instanceData ?? tex;
    });
    return node;
  }) as unknown as () => TslNode<'vec4'>;
  return pick();
}
