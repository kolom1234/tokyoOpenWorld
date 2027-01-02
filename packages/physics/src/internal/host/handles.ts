// 바디 핸들 발급(메인): 핸들 = 슬롯 | (세대 << SLOT_BITS) — 재사용 슬롯의 옛 핸들은 세대로 구별한다.
import type { BodyHandle } from '../../api.ts';
import { MAX_BODIES, SLOT_BITS, slotOf } from '../protocol.ts';

export interface Handles {
  alloc(): BodyHandle;
  free(h: BodyHandle): void;
  readonly count: number;
}

export function createHandles(): Handles {
  const gen = new Uint32Array(MAX_BODIES);
  const used = new Uint8Array(MAX_BODIES);
  let count = 0;
  return {
    alloc() {
      const slot = used.indexOf(0);
      if (slot < 0) throw new Error(`physics: body slots exhausted (${MAX_BODIES})`);
      used[slot] = 1;
      count++;
      gen[slot] = ((gen[slot] ?? 0) + 1) & 0xffff;
      return (slot | ((gen[slot] ?? 0) << SLOT_BITS)) as BodyHandle;
    },
    free(h) {
      const s = slotOf(h);
      if (used[s]) count--;
      used[s] = 0;
    },
    get count() {
      return count;
    },
  };
}
