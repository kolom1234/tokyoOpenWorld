// @sanpo/tile-format 공개 계약 — 셀 메시 디코드 결과(glb 섹션 → TypedArray). api.ts가 재수출한다(api.ts 400줄 제한).
export type Vec3Tuple = [number, number, number];

/**
 * 프리미티브 안 공간 조각(ADR-0125) — 파일 형식이 아니라 **디코더가 만든다**: 삼각형을 조각 순서로 다시 묶고(조각 안 순서는 그대로)
 * 조각마다 index 구간과 상자를 준다. 렌더가 셀 통째 대신 조각 단위로 컬링한다. 작은 프리미티브에는 없다(통째로 그린다).
 */
export interface MeshClusters {
  /** 조각마다 (index 시작, 개수) — 0부터 빈틈없이 이어지고 합 = index 길이. */
  ranges: Uint32Array;
  /** 조각마다 AABB (min xyz, max xyz), 셀 로컬 m. */
  boxes: Float32Array;
  /** `_CHILD`가 있는 메시(hlod.mesh): 조각의 자식 번호 0..15. */
  child?: Uint8Array;
}

export interface DecodedMesh {
  primitives: Array<{
    materialId: string;
    /** HLOD 자식 그룹 0..15. */
    child?: number;
    /**
     * 키 = glTF 의미 이름(`POSITION`, `NORMAL`, `TEXCOORD_0`, `_SURF`, `_BLDG`, `_FACADE`). 배열은 밀집(인터리브 없음).
     * POSITION은 셀 로컬 미터 float32(양자화는 디코더가 해제). ADR-0020.
     */
    attributes: Record<string, { array: ArrayBufferView; itemSize: number; normalized: boolean }>;
    index?: Uint32Array | Uint16Array;
    clusters?: MeshClusters;
    boundsLocal: { min: Vec3Tuple; max: Vec3Tuple };
  }>;
}
