// 상세 구역 밖 안내(docs/12-ui-ux.md §2.1): 위치(traversal.player — 걷기 = 몸, freecam = 카메라)에 L0 셀이 없으면 '구역 밖'.
// 그곳은 원경 HLOD뿐(작은 건물 = 64 m 격자 블록 매스, ADR-0024)이라 가까이 가면 같은 상자가 줄지어 보인다 → 고장이 아니라는 안내.
// 나갈 때 알림 1번 + 밖에 있는 동안 HUD outsideArea(미니맵 표식). 카메라는 막지 않는다(경계 밖 지평선 감상은 그대로 — 사용자 결정 2026-11-30).
import type { CellKey } from '@sanpo/core';
import { cellOf } from '@sanpo/geo';

/** 경계에서 오락가락할 때 같은 알림을 다시 띄우지 않는 시간(알림 표시 4 s의 몇 배 — 다시 나가도 조용히 미니맵만). */
export const AREA_NOTICE_COOLDOWN_MS = 30_000;

/** cells.idx → 이 위치(WF m)에 상세(L0) 셀이 있는가. */
export function detailAreaOf(index: ReadonlyMap<CellKey, unknown>): (x: number, z: number) => boolean {
  return (x, z) => index.has(cellOf(0, x, z));
}

export interface AreaEdge {
  /** HUD 틱마다(밖 여부, 단조 ms). 반환 = 지금 알림을 띄울지(안 → 밖으로 바뀐 순간이고 쿨다운이 지났을 때). */
  update(outside: boolean, nowMs: number): boolean;
}

export function createAreaEdge(cooldownMs = AREA_NOTICE_COOLDOWN_MS): AreaEdge {
  let wasOutside = false;
  let lastNoticeMs = Number.NEGATIVE_INFINITY;
  return {
    update(outside, nowMs) {
      const leaving = outside && !wasOutside;
      wasOutside = outside;
      if (!leaving || nowMs - lastNoticeMs < cooldownMs) return false;
      lastNoticeMs = nowMs;
      return true;
    },
  };
}
