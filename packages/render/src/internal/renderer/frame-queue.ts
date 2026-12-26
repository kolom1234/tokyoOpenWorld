// 프레임 큐(ADR-0126): three는 렌더 패스마다 따로 제출하고(≈ 31회/프레임) 유니폼·텍스처를 작은 queue.write*로 하나씩 올린다(≈ 270회).
// 제출마다 Chrome이 GPU 프로세스로 명령을 넘겨 그 스레드가 프레임당 ≈ 10 ms CPU를 썼다(메인 스레드도 submit에서 기다린다).
// 그래서 frame() 안에서는 제출을 모으고, 쓰기는 매핑된 스테이징 버퍼에 담아 **같은 순서의 복사 명령**으로 바꿔 끝에 한 번만 제출한다.
// 순서 규칙: 큐 쓰기는 "뒤에 제출하는 패스"에만 보인다 → 쓰기를 모으는 인코더를 다음 제출 바로 앞에 끼워 넣으면 결과가 같다.
// 모으는 동안 하면 안 되는 일은 여기서 막는다: 버퍼·텍스처 destroy는 제출 뒤로 미루고, 읽기 mapAsync·담을 수 없는 쓰기는 먼저 제출한다.
// frame() 밖(적재·선컴파일)에서는 원래 큐 그대로다. WebGL2(장치 없음)는 통과만 한다.
import type { WebGPURenderer } from 'three/webgpu';

export interface FrameQueueStats {
  /** 실제 제출 횟수(누적). */
  submits: number;
  /** 모은 제출 수(누적) — submits와의 차이가 절약분. */
  merged: number;
  /** 스테이징으로 바꾼 쓰기 수(누적). */
  staged: number;
}

export interface FrameQueue {
  /** run 안의 제출·쓰기를 모아 끝에서 한 번에 제출한다(예외가 나도 제출한다). */
  frame(run: () => void): void;
  readonly stats: Readonly<FrameQueueStats>;
}

/** 스테이징 조각 크기 — 스크램블 정오 ≈ 200 KB/프레임. */
export const CHUNK_BYTES = 512 * 1024;
/** 이보다 큰 쓰기는 담지 않는다(먼저 제출하고 원래 경로). */
const MAX_STAGED_BYTES = 64 * 1024;
/** 놀고 있는 조각을 이만큼만 둔다(GPU가 밀렸다 풀린 뒤 메모리를 돌려준다). */
const MAX_FREE_CHUNKS = 6;
/** GPUBufferUsage·GPUMapMode 상수(브라우저 밖 테스트에서도). */
const MAP_READ = 0x0001;
const MAP_WRITE = 0x0002;
const COPY_SRC = 0x0004;
const MODE_WRITE = 0x0002;
/** copyBufferToTexture 행 정렬(WebGPU 규약). */
const ROW_ALIGN = 256;

interface GpuObject {
  destroy(): void;
}

interface GpuBuffer extends GpuObject {
  getMappedRange(): ArrayBuffer;
  unmap(): void;
  mapAsync(mode: number, offset?: number, size?: number): Promise<undefined>;
}

interface TextureTarget {
  texture: { format: string };
}

interface TexelLayout {
  offset?: number;
  bytesPerRow?: number;
  rowsPerImage?: number;
}

type Extent = { width: number; height?: number; depthOrArrayLayers?: number } | readonly number[];

interface Encoder {
  copyBufferToBuffer(src: GpuBuffer, so: number, dst: GpuObject, d: number, n: number): void;
  copyBufferToTexture(src: TexelLayout & { buffer: GpuBuffer }, dst: TextureTarget, size: Extent): void;
  finish(): unknown;
}

type Bytes = ArrayBufferView | ArrayBufferLike;

/** 이 모듈이 쓰는 GPUQueue 부분. */
export interface QueueLike {
  submit(commands: unknown[]): void;
  writeBuffer(dst: GpuObject, at: number, data: Bytes, dataOffset?: number, size?: number): void;
  writeTexture(dst: TextureTarget, data: Bytes, layout: TexelLayout, size: Extent): void;
  copyExternalImageToTexture(...a: unknown[]): void;
}

/** 이 모듈이 쓰는 GPUDevice 부분. */
export interface DeviceLike {
  readonly queue: QueueLike;
  createBuffer(d: { size: number; usage: number; mappedAtCreation?: boolean; label?: string }): GpuBuffer;
  createTexture(d: unknown): GpuObject;
  createCommandEncoder(d?: { label?: string }): Encoder;
}

interface Chunk {
  readonly buffer: GpuBuffer;
  bytes: Uint8Array;
}

/** 원본 바이트 보기 — 오프셋·길이 단위는 writeBuffer 규약(형식 배열이면 원소, 아니면 바이트). */
export function sourceBytes(data: Bytes, dataOffset = 0, size?: number): Uint8Array {
  if (!ArrayBuffer.isView(data)) return new Uint8Array(data, dataOffset, size ?? data.byteLength - dataOffset);
  const unit = (data as { BYTES_PER_ELEMENT?: number }).BYTES_PER_ELEMENT ?? 1;
  const from = dataOffset * unit;
  return new Uint8Array(data.buffer, data.byteOffset + from, size === undefined ? data.byteLength - from : size * unit);
}

const extentOf = (s: Extent): [number, number] =>
  'width' in s ? [s.height ?? 1, s.depthOrArrayLayers ?? 1] : [s[1] ?? 1, s[2] ?? 1];

/** 블록 압축(행 = 블록 행)은 담지 않는다. */
const isBlockFormat = (f: string): boolean => /^(bc|etc2|eac|astc)/.test(f);

/** 매핑된 스테이징 조각 풀: 채운 조각은 제출 뒤 다시 매핑돼 돌아온다(GPU가 다 쓴 다음). */
function createStagingPool(make: () => GpuBuffer) {
  const free: Chunk[] = [];
  let used: Chunk[] = [];
  let cur: Chunk | null = null;
  let at = 0;
  const open = (): Chunk => {
    const c = free.pop() ?? { buffer: make(), bytes: new Uint8Array(0) };
    c.bytes = new Uint8Array(c.buffer.getMappedRange());
    used.push(c);
    return c;
  };
  const recycle = (c: Chunk): void => {
    c.buffer.mapAsync(MODE_WRITE).then(
      () => (free.length < MAX_FREE_CHUNKS ? free.push(c) : c.buffer.destroy()),
      () => undefined, // 장치 유실 — 버린다
    );
  };
  return {
    /** n바이트 자리(n ≤ MAX_STAGED_BYTES × 행 정렬) — 돌려준 조각의 bytes[offset…]에 채운다. */
    alloc(n: number, align: number): { chunk: Chunk; offset: number } {
      let offset = Math.ceil(at / align) * align;
      if (cur === null || offset + n > CHUNK_BYTES) {
        cur = open();
        offset = 0;
      }
      at = offset + n;
      return { chunk: cur, offset };
    },
    /** 제출 직전: 매핑을 푼다(매핑된 버퍼는 제출할 수 없다). 반환 = 제출 뒤 부를 재매핑. */
    close(): () => void {
      const done = used;
      used = [];
      cur = null;
      at = 0;
      for (const c of done) c.buffer.unmap();
      return () => done.forEach(recycle);
    },
  };
}

type StagingPool = ReturnType<typeof createStagingPool>;

/** 원래 메서드(장치·큐에 묶음). */
const rawOf = (device: DeviceLike) => ({
  submit: device.queue.submit.bind(device.queue),
  writeBuffer: device.queue.writeBuffer.bind(device.queue),
  writeTexture: device.queue.writeTexture.bind(device.queue),
  copyImage: device.queue.copyExternalImageToTexture.bind(device.queue),
  createBuffer: device.createBuffer.bind(device),
  createTexture: device.createTexture.bind(device),
});
type Raw = ReturnType<typeof rawOf>;

/** 모으는 상태: 제출 대기 명령 + 그 사이에 낄 쓰기 인코더 + 미뤄 둔 destroy. */
function createGather(device: DeviceLike, raw: Raw, pool: StagingPool) {
  const stats: FrameQueueStats = { submits: 0, merged: 0, staged: 0 };
  let pending: unknown[] = [];
  let writes: Encoder | null = null;
  let doomed: (() => void)[] = [];
  const sealWrites = (): void => {
    if (writes === null) return;
    pending.push(writes.finish());
    writes = null;
  };
  const g = {
    stats,
    /** frame() 안인가. */
    on: false,
    /** 다음 제출 바로 앞에 낄 쓰기 인코더. */
    writes(): Encoder {
      writes ??= device.createCommandEncoder({ label: 'sanpo_frame_writes' });
      stats.staged++;
      return writes;
    },
    submit(commands: unknown[]): void {
      sealWrites();
      pending.push(...commands);
      stats.merged++;
    },
    destroyLater(destroy: () => void): void {
      doomed.push(destroy);
    },
    /** 모은 것을 지금 제출한다. */
    flush(): void {
      sealWrites();
      const remap = pool.close();
      if (pending.length > 0) {
        raw.submit(pending);
        stats.submits++;
        pending = [];
      }
      remap();
      const late = doomed;
      doomed = [];
      for (const destroy of late) destroy();
    },
  };
  return g;
}
type Gather = ReturnType<typeof createGather>;

/** 새 버퍼·텍스처: 모으는 중이면 destroy는 제출 뒤로 미루고, 읽기 mapAsync는 먼저 제출한 뒤 부른다(담는 복사가 대기 중일 수 있다). */
function guardResources(device: DeviceLike, raw: Raw, g: Gather): void {
  const guard = <T extends GpuObject>(o: T): T => {
    const destroy = o.destroy.bind(o);
    o.destroy = () => (g.on ? g.destroyLater(destroy) : destroy());
    return o;
  };
  device.createTexture = (d) => guard(raw.createTexture(d));
  device.createBuffer = (d) => {
    const b = guard(raw.createBuffer(d));
    if ((d.usage & MAP_READ) === 0) return b;
    const map = b.mapAsync.bind(b);
    b.mapAsync = (mode, offset, size) => {
      if (g.on) g.flush();
      return map(mode, offset, size);
    };
    return b;
  };
}

/** 텍스처 쓰기를 스테이징에 담는다(행을 256바이트로 맞춤). 못 담으면 false. */
function stageTexture(
  g: Gather,
  pool: StagingPool,
  dst: TextureTarget,
  data: Bytes,
  layout: TexelLayout,
  size: Extent,
): boolean {
  const [rows, layers] = extentOf(size);
  const row = layout.bytesPerRow ?? 0;
  const stride = Math.ceil(row / ROW_ALIGN) * ROW_ALIGN;
  const total = stride * rows * layers;
  if (row === 0 || total > MAX_STAGED_BYTES || isBlockFormat(dst.texture.format)) return false;
  const src = sourceBytes(data);
  const { chunk, offset } = pool.alloc(total, ROW_ALIGN);
  const perImage = layout.rowsPerImage ?? rows;
  for (let z = 0; z < layers; z++)
    for (let y = 0; y < rows; y++) {
      const from = (layout.offset ?? 0) + (z * perImage + y) * row;
      chunk.bytes.set(src.subarray(from, from + row), offset + (z * rows + y) * stride);
    }
  g.writes().copyBufferToTexture({ buffer: chunk.buffer, offset, bytesPerRow: stride, rowsPerImage: rows }, dst, size);
  return true;
}

function routeQueue(queue: QueueLike, raw: Raw, g: Gather, pool: StagingPool): void {
  queue.submit = (commands) => (g.on ? g.submit(commands) : raw.submit(commands));
  queue.writeBuffer = (dst, at, data, dataOffset, size) => {
    if (g.on) {
      const src = sourceBytes(data, dataOffset, size);
      if (src.byteLength <= MAX_STAGED_BYTES) {
        const { chunk, offset } = pool.alloc(src.byteLength, 4);
        chunk.bytes.set(src, offset);
        g.writes().copyBufferToBuffer(chunk.buffer, offset, dst, at, src.byteLength);
        return;
      }
      g.flush();
    }
    raw.writeBuffer(dst, at, data, dataOffset, size);
  };
  queue.writeTexture = (dst, data, layout, size) => {
    if (g.on) {
      if (stageTexture(g, pool, dst, data, layout, size)) return;
      g.flush();
    }
    raw.writeTexture(dst, data, layout, size);
  };
  queue.copyExternalImageToTexture = (...a) => {
    if (g.on) g.flush();
    raw.copyImage(...a);
  };
}

export function createFrameQueue(device: DeviceLike): FrameQueue {
  const raw = rawOf(device);
  const pool = createStagingPool(() =>
    raw.createBuffer({
      label: 'sanpo_frame_staging',
      size: CHUNK_BYTES,
      usage: MAP_WRITE | COPY_SRC,
      mappedAtCreation: true,
    }),
  );
  const g = createGather(device, raw, pool);
  guardResources(device, raw, g);
  routeQueue(device.queue, raw, g, pool);
  return {
    stats: g.stats,
    frame(run) {
      if (g.on) return run();
      g.on = true;
      try {
        run();
      } finally {
        g.flush();
        g.on = false;
      }
    },
  };
}

/** 렌더러의 장치에 프레임 큐를 건다(초기화 직후 1회 — 그 뒤 만드는 버퍼·텍스처를 모두 지킨다). WebGL2 = 통과. */
export function attachFrameQueue(renderer: WebGPURenderer): FrameQueue {
  const device = (renderer.backend as unknown as { device?: DeviceLike }).device;
  if (device) return createFrameQueue(device);
  return { stats: { submits: 0, merged: 0, staged: 0 }, frame: (run) => run() };
}
