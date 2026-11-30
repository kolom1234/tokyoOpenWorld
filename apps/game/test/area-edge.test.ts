// 상세 구역 밖 안내(shell/area-edge): 나가는 순간만 알림·쿨다운, 판정 = cells.idx에 그 자리 L0 셀이 있는가.
import { cellOf } from '@sanpo/geo';
import { describe, expect, it } from 'vitest';
import { AREA_NOTICE_COOLDOWN_MS, createAreaEdge, detailAreaOf } from '../src/shell/area-edge.ts';

describe('area edge notice', () => {
  it('notifies once when leaving, not while staying outside or inside', () => {
    const e = createAreaEdge();
    expect(e.update(false, 0)).toBe(false);
    expect(e.update(false, 100)).toBe(false);
    expect(e.update(true, 200)).toBe(true);
    expect(e.update(true, 300)).toBe(false);
    expect(e.update(true, 10 * AREA_NOTICE_COOLDOWN_MS)).toBe(false);
  });

  it('starting outside notifies once; wobbling across the edge stays quiet until the cooldown passes', () => {
    const e = createAreaEdge();
    expect(e.update(true, 0)).toBe(true);
    expect(e.update(false, 1_000)).toBe(false);
    expect(e.update(true, 2_000)).toBe(false);
    expect(e.update(false, 3_000)).toBe(false);
    expect(e.update(true, AREA_NOTICE_COOLDOWN_MS - 1)).toBe(false);
    expect(e.update(false, AREA_NOTICE_COOLDOWN_MS)).toBe(false);
    expect(e.update(true, AREA_NOTICE_COOLDOWN_MS + 1)).toBe(true);
  });

  it('detail area = an L0 cell of cells.idx at that position (HLOD-only cells do not count)', () => {
    const at = detailAreaOf(new Map([[cellOf(0, 10, -10), {}]]));
    expect(at(10, -10)).toBe(true);
    expect(at(10 + 1000, -10)).toBe(false);
    expect(at(10, -10 - 1000)).toBe(false);
    const hlodOnly = detailAreaOf(new Map([[cellOf(1, 10, -10), {}]]));
    expect(hlodOnly(10, -10)).toBe(false);
  });
});
