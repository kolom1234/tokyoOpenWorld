// 지면 알베도 보정(M12-T13, ADR-0116): 재질 라이브러리 텍스처(ambientCG)는 절대 반사율이 맞춰져 있지 않다 — 지형이 쓰는 그룹 첫 레이어의
// 평균(선형 휘도)이 아스팔트 0.024·보도 0.33·광장 콘크리트 0.48·자갈 0.68이라 상공에서 보도·광장·선로가 하얗고 차도만 검었다.
// 지면 용도(L0 지형 `terrain_ground`·원경 landcover)에서만 레이어 평균을 실측 범위 목표로 맞추는 배율을 곱한다 — 벽(파사드)은
// 파이프라인 실측 틴트 고르기(facade-tint.ts)가 매니페스트 평균색에 맞춰 골랐으므로 건드리지 않는다.

/** 지면 용도 목표 선형 알베도(그룹 평균 휘도). 문헌 범위의 가운데 — 오래된 아스팔트 0.10–0.15, 보도 블록 0.2–0.3, 오래된 콘크리트 0.2–0.3, 도상 쇄석 0.15–0.25. */
export const GROUND_TARGET: Readonly<Record<string, number>> = {
  asphalt: 0.1,
  sidewalk: 0.22,
  concrete: 0.26,
  gravel: 0.18,
  grass: 0.12,
  soil: 0.1,
};
/** 배율 범위 — 텍스처가 아주 어둡거나 밝아도 무늬가 뭉개지지 않게. */
const SCALE_MIN = 0.2;
const SCALE_MAX = 5;

/** 선형 RGB 평균 → 휘도(Rec.709). */
export const linearLuma = (c: readonly number[]): number =>
  0.2126 * (c[0] ?? 0) + 0.7152 * (c[1] ?? 0) + 0.0722 * (c[2] ?? 0);

/** 레이어 평균(선형)·그룹 → 지면 용도 배율(목표 없는 그룹 = 1). */
export function groundScaleOf(avgLinear: readonly number[], group: string): number {
  const target = GROUND_TARGET[group];
  if (target === undefined) return 1;
  const y = linearLuma(avgLinear);
  if (!(y > 0)) return 1;
  return Math.min(Math.max(target / y, SCALE_MIN), SCALE_MAX);
}
