// 그림자 파이프라인 비동기 생성(ADR-0129): 그림자 패스 변형은 compileAsync가 만들지 못해 새 물체(아바타·늦게 붙는 레이어)가 처음 그림자를 드리울 때
// 동기로 만들어졌고, 그동안 GPU 프로세스가 막혀 화면이 멈췄다. 첫 표시 뒤에는 three 패치(`Pipelines.shadowPromises`)로 비동기로 만든다 —
// 준비될 때까지 그 물체의 그림자만 빠지고, 준비되면 onReady로 그림자 지도를 다시 그린다(멈춰 있으면 캐스케이드를 다시 그리지 않으므로 필요).
import type { WebGPURenderer } from 'three/webgpu';

interface PatchedPipelines {
  shadowPromises?: Promise<unknown>[] | null;
}

export interface AsyncShadows {
  /** 첫 표시 뒤 한 번 — 그 전에는 동기(첫 화면에 그림자가 빠지지 않게). */
  enable(): void;
  /** 프레임 그리기 뒤: 이번 프레임에 시작한 생성이 모두 끝나면 onReady. */
  afterFrame(): void;
}

export function createAsyncShadows(renderer: WebGPURenderer, onReady: () => void): AsyncShadows {
  let list: Promise<unknown>[] | null = null;
  return {
    enable() {
      const pipelines = (renderer as unknown as { _pipelines?: PatchedPipelines | null })._pipelines;
      if (list || !pipelines) return;
      list = [];
      pipelines.shadowPromises = list;
    },
    afterFrame() {
      if (!list || list.length === 0) return;
      // three의 비동기 생성은 실패해도 resolve한다(오류는 콘솔에).
      void Promise.all(list.splice(0)).then(onReady);
    },
  };
}
