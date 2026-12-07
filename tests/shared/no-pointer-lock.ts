// 가짜 Pointer Lock(2026-12-07): Windows에서는 headless Chrome도 Pointer Lock을 실제로 건다. Chrome은 잠금을 ClipCursor로 구현해
// 사용자의 시스템 커서를 보이지 않는 창 영역에 가둔다 — 같은 노트북 작업 중 커서가 한 구역에서만 움직였다(ETW로 호출자 확인).
// 테스트 페이지에서는 잠금을 흉내만 낸다: requestPointerLock = 대상 요소 잠김 + pointerlockchange, exitPointerLock = 풀림 + pointerlockchange.
// 게임 쪽 분기(pause.ts 자동 일시정지·mouse.ts 잠금 중 시점 회전)는 그대로 돈다. OS 커서는 건드리지 않는다.
// 모든 스펙은 `test`를 여기서 가져온다(biome noRestrictedImports). 직접 만든 컨텍스트(browser.newContext)는 addInitScript(fakePointerLock).
import { test as base } from '@playwright/test';

/** 페이지 스크립트보다 먼저 도는 초기화 스크립트(직렬화되므로 바깥 변수를 쓰지 않는다). */
export function fakePointerLock(): void {
  let locked: Element | null = null;
  const fire = (): void => {
    document.dispatchEvent(new Event('pointerlockchange'));
  };
  Object.defineProperty(Document.prototype, 'pointerLockElement', {
    configurable: true,
    get: () => (locked?.isConnected ? locked : null),
  });
  Element.prototype.requestPointerLock = function requestPointerLock(this: Element) {
    locked = this;
    queueMicrotask(fire);
    return Promise.resolve();
  } as Element['requestPointerLock'];
  Document.prototype.exitPointerLock = function exitPointerLock() {
    if (!locked) return;
    locked = null;
    queueMicrotask(fire);
  };
}

/** `@playwright/test`의 test + 컨텍스트마다 가짜 Pointer Lock. */
export const test = base.extend({
  context: async ({ context }, use) => {
    await context.addInitScript(fakePointerLock);
    await use(context);
  },
});

export { expect } from '@playwright/test';
