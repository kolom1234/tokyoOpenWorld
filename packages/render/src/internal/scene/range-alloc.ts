// 고정 용량 구간 할당기(렌더 CPU 3차, ADR-0122): 셀 배치 페이지의 정점·색인 범위. first-fit + 해제 때 이웃 빈 구간과 병합.
// 셀이 들고 나도(스트리밍) 버퍼를 다시 만들거나 압축하지 않고 빈 자리를 재사용한다. see docs/07-rendering.md §3

export interface RangeAllocator {
  readonly capacity: number;
  /** 쓰는 원소 수(맞춤 올림 포함). */
  readonly used: number;
  /** 가장 큰 빈 구간(이보다 큰 요청은 실패). */
  readonly largestFree: number;
  /** n개(> 0) 구간 시작 또는 −1(자리 없음). 시작은 `align`의 배수. */
  alloc(n: number): number;
  /** alloc이 돌려준 시작·같은 n. */
  free(start: number, n: number): void;
}

interface Span {
  start: number;
  size: number;
}

const roundUp = (n: number, align: number): number => Math.ceil(n / align) * align;

/** `align` = 구간 시작·크기 맞춤(원소). 빈 구간 목록은 시작 순으로 정렬해 둔다(셀 수십 개 — 선형 탐색). */
export function createRangeAllocator(capacity: number, align = 1): RangeAllocator {
  const spans: Span[] = capacity > 0 ? [{ start: 0, size: capacity }] : [];
  let used = 0;
  return {
    capacity,
    get used() {
      return used;
    },
    get largestFree() {
      let m = 0;
      for (const s of spans) if (s.size > m) m = s.size;
      return m;
    },
    alloc(n) {
      if (!(n > 0)) return -1;
      const size = roundUp(n, align);
      const i = spans.findIndex((s) => s.size >= size);
      if (i < 0) return -1;
      const s = spans[i] as Span;
      const start = s.start;
      if (s.size === size) spans.splice(i, 1);
      else {
        s.start += size;
        s.size -= size;
      }
      used += size;
      return start;
    },
    free(start, n) {
      const size = roundUp(n, align);
      let i = 0;
      while (i < spans.length && (spans[i] as Span).start < start) i++;
      const prev = spans[i - 1];
      const next = spans[i];
      if (prev && prev.start + prev.size > start) throw new Error(`range-alloc: double free at ${start}`);
      if (next && start + size > next.start) throw new Error(`range-alloc: double free at ${start}`);
      used -= size;
      const joinPrev = prev !== undefined && prev.start + prev.size === start;
      const joinNext = next !== undefined && start + size === next.start;
      if (joinPrev && joinNext) {
        prev.size += size + next.size;
        spans.splice(i, 1);
      } else if (joinPrev) prev.size += size;
      else if (joinNext) {
        next.start = start;
        next.size += size;
      } else spans.splice(i, 0, { start, size });
    },
  };
}
