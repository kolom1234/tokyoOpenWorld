// 지붕 사진 지도 층 계획(M12-T11): 가까운 셀 우선·이미 가진 셀 유지 여유, 트랜스코드 동시 한도, 설치 1개·빈 층 없으면 가장 먼 비희망 셀 비움,
// 원하지 않게 된 설치 대기 결과 버림, 비울 셀이 없으면 설치 보류.
import { describe, expect, it } from 'vitest';
import { planRoofSlots, type RoofSlotState } from '../src/internal/roofs/slots.ts';

const e = (key: number, d: number, extra: Partial<RoofSlotState> = {}): RoofSlotState => ({
  key,
  d2: d * d,
  slot: -1,
  ready: false,
  busy: false,
  ...extra,
});

describe('roof map slot plan (M12-T11)', () => {
  it('transcodes the nearest wanted cells up to the busy limit', () => {
    const plan = planRoofSlots([e(1, 500), e(2, 100), e(3, 300), e(4, 50, { busy: true })], 3, 3, 2);
    expect(plan.transcode).toEqual([2]); // 4 = 진행 중(한도 2 중 1), 3·1 중 원하는 것은 3이지만 한도
    expect(plan.install).toBeNull();
    const more = planRoofSlots([e(1, 500), e(2, 100), e(3, 300)], 2, 2, 4);
    expect(more.transcode).toEqual([2, 3]);
  });

  it('installs one ready cell into a free layer, else evicts the farthest unwanted holder', () => {
    expect(planRoofSlots([e(1, 100, { ready: true }), e(2, 50, { ready: true })], 4, 1, 2)).toMatchObject({
      install: 2,
      evict: null,
    });
    const full = planRoofSlots([e(1, 900, { slot: 0 }), e(2, 800, { slot: 1 }), e(3, 100, { ready: true })], 2, 0, 2);
    expect(full).toMatchObject({ install: 3, evict: 1 });
  });

  it('keeps holders a little longer (0.8 × distance) so the boundary does not flicker', () => {
    // 보유 셀 1(600 m → 점수 480 m) vs 새 셀 2(500 m): 보유 셀이 이긴다.
    const plan = planRoofSlots([e(1, 600, { slot: 0 }), e(2, 500, { ready: true })], 1, 0, 2);
    expect(plan.install).toBeNull();
    expect(plan.discard).toEqual([2]);
    // 새 셀이 충분히 가까우면(400 m < 480 m) 바뀐다.
    expect(planRoofSlots([e(1, 600, { slot: 0 }), e(2, 400, { ready: true })], 1, 0, 2)).toMatchObject({
      install: 2,
      evict: 1,
    });
  });

  it('holds the install when every holder is still wanted', () => {
    const plan = planRoofSlots([e(1, 100, { slot: 0 }), e(2, 50, { ready: true })], 2, 0, 2);
    expect(plan).toMatchObject({ install: null, evict: null });
  });
});

describe('facade inputs stay branch-safe (M12-T11 finding)', () => {
  it('reads class·floors·tint·flags straight from the flat varying (no fragment math to cache inside a branch)', async () => {
    const { facadeInputs } = await import('../src/internal/materials/facade/grid.ts');
    const i = facadeInputs();
    // `f.z` 등은 VaryingNode를 직접 가리켜야 한다 — 프래그먼트에서 연산(add·floor)을 붙이면 TSL이 그 결과를 처음 쓰인 select 분기 안
    // private 변수로 캐시해, 분기 밖 조각(지붕)이 0을 읽는다.
    for (const n of [i.tint, i.flags, i.floors]) {
      expect((n as unknown as { node?: { isVaryingNode?: boolean } }).node?.isVaryingNode).toBe(true);
    }
  });
});
