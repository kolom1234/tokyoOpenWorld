// 같은 스레드 전송: 워커 대신 워커 코어를 직접 돌린다(Node 테스트·도구 — 브라우저 게임은 쓰지 않는다). flush() = 마지막 메시지 처리 완료,
// crash()·restart() = 워커가 죽고(보낸 것은 버려진다) 빈 상태로 다시 뜨는 것을 흉내낸다(감독자 재시작 — 복구 테스트).
import type { PhysicsTransport } from '../api.ts';
import type { ToWorker } from './protocol.ts';
import { createPhysicsCore, type PhysicsCore } from './worker/core.ts';

export interface InlineTransport extends PhysicsTransport {
  flush(): Promise<void>;
  crash(): void;
  restart(): void;
}

export function createInlineTransport(): InlineTransport {
  let handler: ((d: unknown) => void) | undefined;
  let restarted: (() => void) | undefined;
  let core: PhysicsCore | undefined;
  const boot = (): void => {
    const mine: PhysicsCore = createPhysicsCore((msg) => {
      if (core === mine) handler?.(msg);
    });
    core = mine;
  };
  boot();
  let pending: Promise<void> = Promise.resolve();
  return {
    post(m) {
      const to = core;
      pending = pending.then(() => (to && to === core ? to.handle(m as ToWorker) : undefined));
    },
    onMessage(h) {
      handler = h;
      return () => {
        handler = undefined;
      };
    },
    onRestart(h) {
      restarted = h;
    },
    terminate() {},
    flush: () => pending,
    crash() {
      core = undefined;
    },
    restart() {
      boot();
      restarted?.();
    },
  };
}
