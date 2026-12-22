// 배치 페이지 GPU 업로드(ADR-0122 Amendment 1·3): 셀 하나를 페이지에 넣을 때 정점·색인 구간을 매핑된 스테이징 버퍼(mappedAtCreation)에 담아
// copyBufferToBuffer 한 번으로 페이지 버퍼에 복사한다. three의 갱신 범위 경로(queue.writeBuffer)는 이 환경에서 MB당 ≈ 9 ms가 메인 스레드에서 들었고
// (먼 순간이동 25초: 107 MB → +440 ms, 한 번 최대 218 ms), 개별 메시가 쓰던 mappedAtCreation 버퍼 생성은 MB당 ≈ 0.2 ms였다(2026-12-13 실측).
// Amendment 3: 페이지 GPU 버퍼를 용량째 직접 만들고(adopt — three는 기존 버퍼를 보면 배열로 만들지 않는다) 셀 원본을 스테이징에 바로 쓴다(write)
// → 페이지 CPU 배열(용량 전체)을 들지 않는다. CPU 배열 페이지(upload)는 GPU 버퍼가 아직 없으면(첫 렌더 전) 할 일이 없다 — three가 배열 전체를 올린다.
// WebGL2(장치 없음)는 null → three 경로. three r186 백엔드 내부(backend.get(attribute).buffer·_paddedItemSize)에 기댄다(버전 올릴 때 WebGPUAttributeUtils와 대조).
import type { BufferAttribute, WebGPURenderer } from 'three/webgpu';

export interface RangeUpload {
  readonly attr: BufferAttribute;
  /** CPU 배열 안 바이트 오프셋 = GPU 버퍼 오프셋(같은 배치 — 페이지는 늘림 없음). */
  readonly byteOffset: number;
  readonly byteLength: number;
}

/** GPU 버퍼 구간 쓰기: fill이 스테이징 매핑 범위의 [at, at + byteLength)를 채운다. 오프셋·길이는 4의 배수. */
export interface GpuWrite extends RangeUpload {
  fill(dst: ArrayBuffer, at: number): void;
}

export interface PageUploader {
  /** 속성 GPU 버퍼를 용량째(0으로 채워진 채) 만든다 — three createAttribute는 버퍼가 있으면 배열로 만들지 않는다. */
  adopt(attr: BufferAttribute, byteLength: number, kind: 'vertex' | 'index'): void;
  /** adopt한 버퍼를 three가 안 지웠으면(한 번도 안 그린 페이지) 지운다. */
  release(attr: BufferAttribute): void;
  /** 쓰기 묶음 → 스테이징 1개 + 복사. GPU 버퍼가 없거나 three가 늘린 속성·4바이트 어긋남은 돌려준다. */
  write(jobs: readonly GpuWrite[]): GpuWrite[];
  /** CPU 배열 구간 올리기(write + 배열 복사). 아직 버퍼가 없는 구간은 버리고(첫 생성이 전체를 올린다) three 경로로 넘길 나머지를 돌려준다. */
  upload(ranges: readonly RangeUpload[]): RangeUpload[];
}

interface GpuBufferLike {
  getMappedRange(): ArrayBuffer;
  unmap(): void;
  destroy(): void;
}

interface GpuDeviceLike {
  createBuffer(d: { label?: string; size: number; usage: number; mappedAtCreation: boolean }): GpuBufferLike;
  createCommandEncoder(): {
    copyBufferToBuffer(src: GpuBufferLike, so: number, dst: unknown, d: number, n: number): void;
    finish(): unknown;
  };
  queue: { submit(cmds: unknown[]): void };
}

interface BufferData {
  buffer?: unknown;
  _paddedItemSize?: number;
}

interface BackendLike {
  device?: GpuDeviceLike;
  get(o: object): BufferData;
}

/** GPUBufferUsage(브라우저 밖 테스트에서도 상수로) — three createAttribute·createIndexAttribute와 같은 조합. */
const COPY_SRC = 0x0004;
const COPY_DST = 0x0008;
const INDEX = 0x0010;
const VERTEX = 0x0020;

const align4 = (n: number): number => n + ((4 - (n % 4)) % 4);

function copyFromArray(r: RangeUpload): GpuWrite {
  return {
    ...r,
    fill(dst, at) {
      const a = r.attr.array as Uint8Array;
      new Uint8Array(dst, at, r.byteLength).set(new Uint8Array(a.buffer, a.byteOffset + r.byteOffset, r.byteLength));
    },
  };
}

function stageAndCopy(device: GpuDeviceLike, backend: BackendLike, jobs: readonly GpuWrite[]): GpuWrite[] {
  const rest: GpuWrite[] = [];
  const ok: { j: GpuWrite; gpu: unknown; at: number }[] = [];
  let total = 0;
  for (const j of jobs) {
    if (j.byteLength === 0) continue;
    const data = backend.get(j.attr);
    if (
      data.buffer === undefined ||
      data._paddedItemSize !== undefined ||
      j.byteOffset % 4 !== 0 ||
      j.byteLength % 4 !== 0
    ) {
      rest.push(j);
      continue;
    }
    ok.push({ j, gpu: data.buffer, at: total });
    total += j.byteLength;
  }
  if (total === 0) return rest;
  const staging = device.createBuffer({ size: total, usage: COPY_SRC, mappedAtCreation: true });
  const mapped = staging.getMappedRange();
  for (const { j, at } of ok) j.fill(mapped, at);
  staging.unmap();
  const enc = device.createCommandEncoder();
  for (const { j, gpu, at } of ok) enc.copyBufferToBuffer(staging, at, gpu, j.byteOffset, j.byteLength);
  device.queue.submit([enc.finish()]);
  staging.destroy(); // 제출한 복사가 끝날 때까지 장치가 붙잡는다(WebGPU 규약)
  return rest;
}

export function createPageUploader(renderer: WebGPURenderer): PageUploader | null {
  const backend = renderer.backend as unknown as BackendLike;
  const device = backend.device;
  if (!device) return null;
  return {
    adopt(attr, byteLength, kind) {
      const usage = (kind === 'index' ? INDEX : VERTEX) | COPY_SRC | COPY_DST;
      backend.get(attr).buffer = device.createBuffer({
        label: attr.name,
        size: align4(byteLength),
        usage,
        mappedAtCreation: false,
      });
    },
    release(attr) {
      const data = backend.get(attr);
      (data.buffer as GpuBufferLike | undefined)?.destroy();
      data.buffer = undefined;
    },
    write: (jobs) => stageAndCopy(device, backend, jobs),
    upload(ranges) {
      const pending = ranges.filter((r) => backend.get(r.attr).buffer !== undefined);
      return stageAndCopy(device, backend, pending.map(copyFromArray));
    },
  };
}
