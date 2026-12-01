// 지붕 사진 지도 배열 층(슬롯) 계획(M12-T11, ADR-0114) — 순수 함수: 카메라에 가까운 셀 capacity개가 층을 원한다(이미 가진 셀은 거리 0.8배 —
// 경계에서 층이 오락가락하지 않게). 트랜스코드 = 원하는 셀 중 가까운 순으로 동시 maxBusy개까지, 설치 = 프레임당 1개
// (빈 층이 없으면 원하지 않는 셀 중 가장 먼 셀의 층을 비운다), 원하지 않게 된 설치 대기 결과는 버린다(메모리).

export interface RoofSlotState {
  key: number;
  /** 카메라 ~ 지도 중심 수평 거리²(m²). */
  d2: number;
  /** 배열 층(없음 = −1). */
  slot: number;
  /** 트랜스코드 결과가 있음(설치 대기). */
  ready: boolean;
  /** 트랜스코드 중. */
  busy: boolean;
}

export interface RoofSlotPlan {
  transcode: number[];
  install: number | null;
  /** install 전에 층을 비울 셀(빈 층 없음). */
  evict: number | null;
  /** 설치 대기 결과를 버릴 셀(원하지 않게 됨). */
  discard: number[];
}

/** 이미 층을 가진 셀의 거리² 배율(= 0.8²). */
const KEEP = 0.64;

export function planRoofSlots(
  entries: readonly RoofSlotState[],
  capacity: number,
  freeSlots: number,
  maxBusy: number,
): RoofSlotPlan {
  const score = (e: RoofSlotState): number => e.d2 * (e.slot >= 0 ? KEEP : 1);
  const order = [...entries].sort((a, b) => score(a) - score(b) || a.key - b.key);
  const wanted = order.slice(0, capacity);
  const wantedKeys = new Set(wanted.map((e) => e.key));
  const busy = entries.filter((e) => e.busy).length;
  const transcode = wanted
    .filter((e) => e.slot < 0 && !e.ready && !e.busy)
    .slice(0, Math.max(0, maxBusy - busy))
    .map((e) => e.key);
  const discard = entries.filter((e) => e.ready && e.slot < 0 && !wantedKeys.has(e.key)).map((e) => e.key);
  const next = wanted.find((e) => e.slot < 0 && e.ready);
  if (!next) return { transcode, install: null, evict: null, discard };
  if (freeSlots > 0) return { transcode, install: next.key, evict: null, discard };
  const victim = entries
    .filter((e) => e.slot >= 0 && !wantedKeys.has(e.key))
    .sort((a, b) => b.d2 - a.d2 || a.key - b.key)[0];
  return victim
    ? { transcode, install: next.key, evict: victim.key, discard }
    : { transcode, install: null, evict: null, discard };
}
