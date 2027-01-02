// 셀 콜라이더 적재 상태(워커 cellLoaded 알림) + 레이·구 캐스트 대기(id → resolve). 워커가 다시 뜨면 둘 다 비운다(reset).
import type { CellKey } from '@sanpo/core';
import type { PhysicsService, PhysicsTransport, RayHit } from '../../api.ts';
import type { CommandQueue } from './command-queue.ts';

export interface Tracking {
  readonly loaded: Set<CellKey>;
  cellLoaded(key: CellKey): void;
  rayHit(id: number, hit: RayHit | null): void;
  ray(post: (id: number) => void): Promise<RayHit | null>;
  /** 워커 재시작: 적재된 셀 없음, 답을 못 받을 레이는 null(안 맞음)로 끝낸다 — 기다리던 쪽이 멈추지 않게. */
  reset(): void;
}

export function createTracking(): Tracking {
  const loaded = new Set<CellKey>();
  const rays = new Map<number, (h: RayHit | null) => void>();
  let rayId = 0;
  return {
    loaded,
    cellLoaded: (key) => void loaded.add(key),
    rayHit(id, hit) {
      rays.get(id)?.(hit);
      rays.delete(id);
    },
    ray(post) {
      const id = ++rayId;
      return new Promise((resolve) => {
        rays.set(id, resolve);
        post(id);
      });
    },
    reset() {
      loaded.clear();
      const waiting = [...rays.values()];
      rays.clear();
      for (const resolve of waiting) resolve(null);
    },
  };
}

type CellApi = Pick<PhysicsService, 'addCell' | 'removeCell' | 'hasCell' | 'raycast' | 'sphereCast'>;

export function cellApi(transport: PhysicsTransport, queue: CommandQueue, track: Tracking): CellApi {
  return {
    addCell(key, originWF, jcol, hf) {
      track.loaded.delete(key);
      const transfer: Transferable[] = [];
      if (jcol) transfer.push(jcol);
      if (hf) transfer.push(hf.data.buffer as ArrayBuffer);
      transport.post({ t: 'addCell', key, originWF: { ...originWF }, jcol, hf }, transfer);
    },
    removeCell(key) {
      track.loaded.delete(key);
      queue.push({ c: 'removeCell', key });
    },
    hasCell: (key) => track.loaded.has(key),
    raycast: (originWF, dir, maxDist) =>
      track.ray((id) => transport.post({ t: 'ray', id, originWF: { ...originWF }, dir: { ...dir }, maxDist })),
    sphereCast: (originWF, dir, radius, maxDist) =>
      track.ray((id) =>
        transport.post({ t: 'sphere', id, originWF: { ...originWF }, dir: { ...dir }, radius, maxDist }),
      ),
  };
}
