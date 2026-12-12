// 배치 페이지 구간 GPU 업로드(ADR-0122 Amendment 1): 셀 하나를 페이지에 넣을 때 정점·색인 구간을 매핑된 스테이징 버퍼(mappedAtCreation)에 담아
// copyBufferToBuffer 한 번으로 페이지 버퍼에 복사한다. three의 갱신 범위 경로(queue.writeBuffer)는 이 환경에서 MB당 ≈ 9 ms가 메인 스레드에서 들었고
// (먼 순간이동 25초: 107 MB → +440 ms, 한 번 최대 218 ms), 개별 메시가 쓰던 mappedAtCreation 버퍼 생성은 MB당 ≈ 0.2 ms였다(2026-12-13 실측).
// GPU 버퍼가 아직 없으면(첫 렌더 전) 할 일이 없다 — three가 만들 때 CPU 배열 전체를 올린다. WebGL2(장치 없음)는 null → three 경로.
// three r186 백엔드 내부(backend.get(attribute).buffer·_paddedItemSize)에 기댄다(버전 올릴 때 WebGPUAttributeUtils와 대조).
import type { BufferAttribute, WebGPURenderer } from 'three/webgpu';

export interface RangeUpload {
  readonly attr: BufferAttribute;
  /** CPU 배열 안 바이트 오프셋 = GPU 버퍼 오프셋(같은 배치 — 페이지는 늘림 없음). */
  readonly byteOffset: number;
  readonly byteLength: number;
}

/** 올리고 남은(호출자가 three 갱신 범위로 넘길) 구간을 돌려준다. */
export type PageUploader = (ranges: readonly RangeUpload[]) => RangeUpload[];

interface GpuBufferLike {
  getMappedRange(): ArrayBuffer;
  unmap(): void;
  destroy(): void;
}

interface GpuDeviceLike {
  createBuffer(d: { size: number; usage: number; mappedAtCreation: boolean }): GpuBufferLike;
  createCommandEncoder(): {
    copyBufferToBuffer(src: GpuBufferLike, so: number, dst: unknown, d: number, n: number): void;
    finish(): unknown;
  };
  queue: { submit(cmds: unknown[]): void };
}

interface BackendLike {
  device?: GpuDeviceLike;
  get(o: object): { buffer?: unknown; _paddedItemSize?: number };
}

/** GPUBufferUsage.COPY_SRC(브라우저 밖 테스트에서도 상수로). */
const COPY_SRC = 0x0004;

export function createPageUploader(renderer: WebGPURenderer): PageUploader | null {
  const backend = renderer.backend as unknown as BackendLike;
  const device = backend.device;
  if (!device) return null;
  return (ranges) => {
    const rest: RangeUpload[] = [];
    const jobs: { r: RangeUpload; gpu: unknown; at: number }[] = [];
    let total = 0;
    for (const r of ranges) {
      const data = backend.get(r.attr);
      if (data.buffer === undefined) continue; // 첫 렌더가 배열 전체로 만든다
      if (data._paddedItemSize !== undefined || r.byteOffset % 4 !== 0 || r.byteLength % 4 !== 0) {
        rest.push(r);
        continue;
      }
      jobs.push({ r, gpu: data.buffer, at: total });
      total += r.byteLength;
    }
    if (total === 0) return rest;
    const staging = device.createBuffer({ size: total, usage: COPY_SRC, mappedAtCreation: true });
    const dst = new Uint8Array(staging.getMappedRange());
    for (const { r, at } of jobs) {
      const a = r.attr.array as Uint8Array;
      dst.set(new Uint8Array(a.buffer, a.byteOffset + r.byteOffset, r.byteLength), at);
    }
    staging.unmap();
    const enc = device.createCommandEncoder();
    for (const { r, gpu, at } of jobs) enc.copyBufferToBuffer(staging, at, gpu, r.byteOffset, r.byteLength);
    device.queue.submit([enc.finish()]);
    staging.destroy(); // 제출한 복사가 끝날 때까지 장치가 붙잡는다(WebGPU 규약)
    return rest;
  };
}
