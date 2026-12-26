// 프레임 큐(ADR-0126): 모아서 제출해도 원래 큐와 같은 값을 패스가 읽는지, 제출 1회, destroy·매핑·큰 쓰기 처리.
import { createRng } from '@sanpo/core';
import { describe, expect, it } from 'vitest';
import { CHUNK_BYTES, createFrameQueue, type DeviceLike, sourceBytes } from '../src/internal/renderer/frame-queue.ts';

type Cmd = () => void;

/** 큐 시간축을 흉내 내는 장치: 명령은 제출 때 실행되고, 지워진 버퍼를 쓰는 제출·매핑된 버퍼 제출은 오류다. */
function fakeGpu() {
  const log: string[] = [];
  class Buf {
    bytes: Uint8Array;
    mapped: boolean;
    dead = false;
    readonly label: string;
    constructor(size: number, mapped: boolean, label: string) {
      this.bytes = new Uint8Array(size);
      this.mapped = mapped;
      this.label = label;
    }
    getMappedRange() {
      return this.bytes.buffer as ArrayBuffer;
    }
    unmap() {
      this.mapped = false;
    }
    async mapAsync() {
      log.push(`map ${this.label}`);
      await Promise.resolve();
      this.mapped = true;
      return undefined;
    }
    destroy() {
      this.dead = true;
      log.push(`destroy ${this.label}`);
    }
    use() {
      if (this.dead) throw new Error(`destroyed ${this.label}`);
      if (this.mapped) throw new Error(`mapped ${this.label}`);
      return this;
    }
  }
  class Tex {
    texels = new Uint8Array(0);
    readonly format: string;
    constructor(format: string) {
      this.format = format;
    }
    destroy() {
      log.push('destroy tex');
    }
  }
  const made: Buf[] = [];
  const queue = {
    submits: 0,
    submit(cmds: unknown[]) {
      queue.submits++;
      for (const c of cmds as Cmd[][]) for (const run of c) run();
    },
    writeBuffer(dst: unknown, at: number, data: ArrayBufferView, off?: number, size?: number) {
      log.push('raw write');
      (dst as Buf).bytes.set(sourceBytes(data, off, size), at);
    },
    writeTexture(dst: { texture: unknown }, data: ArrayBufferView) {
      log.push('raw texture');
      (dst.texture as Tex).texels = sourceBytes(data).slice();
    },
    copyExternalImageToTexture() {
      log.push('image');
    },
  };
  const device = {
    queue,
    createBuffer(d: { size: number; mappedAtCreation?: boolean; label?: string }) {
      const b = new Buf(d.size, d.mappedAtCreation === true, d.label ?? 'buf');
      made.push(b);
      return b;
    },
    createTexture: (d: { format: string }) => new Tex(d.format),
    createCommandEncoder() {
      const cmds: Cmd[] = [];
      return {
        cmds,
        copyBufferToBuffer(src: Buf, so: number, dst: Buf, at: number, n: number) {
          cmds.push(() => dst.use().bytes.set(src.use().bytes.subarray(so, so + n), at));
        },
        copyBufferToTexture(
          src: { buffer: Buf; offset: number; bytesPerRow: number; rowsPerImage: number },
          dst: { texture: Tex },
          size: { width: number; height: number },
        ) {
          expect(src.offset % 256).toBe(0);
          expect(src.bytesPerRow % 256).toBe(0);
          const row = size.width * 4;
          cmds.push(() => {
            const out = new Uint8Array(row * size.height);
            for (let y = 0; y < size.height; y++) {
              const from = src.offset + y * src.bytesPerRow;
              out.set(src.buffer.use().bytes.subarray(from, from + row), y * row);
            }
            dst.texture.texels = out;
          });
        },
        finish: () => cmds,
      };
    },
  };
  return { device: device as unknown as DeviceLike, queue, log, made, Buf };
}

type Gpu = ReturnType<typeof fakeGpu>;
const UNIFORM_COPY_DST = 0x48;
const uniform = (g: Gpu, size = 16) => g.device.createBuffer({ size, usage: UNIFORM_COPY_DST, label: 'ubo' });

/** 버퍼 값을 읽는 패스 제출(읽기는 실행 때). */
function pass(g: Gpu, reads: number[], b: unknown): void {
  const buf = b as { use(): { bytes: Uint8Array } };
  g.device.queue.submit([[() => reads.push(new Float32Array(buf.use().bytes.slice(0, 4).buffer)[0] ?? Number.NaN)]]);
}

describe('frame queue', () => {
  it('gives every pass the same buffer values as separate submits (random orders)', () => {
    for (let seed = 1; seed <= 20; seed++) {
      const play = (gathered: boolean) => {
        const g = fakeGpu();
        const fq = createFrameQueue(g.device);
        const bufs = [uniform(g), uniform(g), uniform(g)];
        const rng = createRng(seed);
        const reads: number[] = [];
        const ops = () => {
          for (let i = 0; i < 60; i++) {
            const b = bufs[Math.floor(rng.next() * 3)] as (typeof bufs)[0];
            if (rng.next() < 0.6) g.device.queue.writeBuffer(b, 0, new Float32Array([i, 0]), 0, 1);
            else pass(g, reads, b);
          }
        };
        if (gathered) fq.frame(ops);
        else ops();
        return { reads, submits: g.queue.submits };
      };
      const one = play(true);
      expect(one.reads).toEqual(play(false).reads);
      expect(one.submits).toBe(1);
    }
  });

  it('leaves the queue alone outside frame()', () => {
    const g = fakeGpu();
    createFrameQueue(g.device);
    const b = uniform(g);
    g.device.queue.writeBuffer(b, 0, new Float32Array([7]));
    b.destroy();
    expect(g.log).toEqual(['raw write', 'destroy ubo']);
  });

  it('submits what was gathered even when the frame throws', () => {
    const g = fakeGpu();
    const fq = createFrameQueue(g.device);
    const reads: number[] = [];
    const b = uniform(g);
    expect(() =>
      fq.frame(() => {
        g.device.queue.writeBuffer(b, 0, new Float32Array([3]));
        pass(g, reads, b);
        throw new Error('boom');
      }),
    ).toThrow('boom');
    expect(reads).toEqual([3]);
    fq.frame(() => pass(g, reads, b));
    expect(reads).toEqual([3, 3]);
  });

  it('delays destroy until the gathered commands were submitted', () => {
    const g = fakeGpu();
    const fq = createFrameQueue(g.device);
    const reads: number[] = [];
    fq.frame(() => {
      const b = uniform(g);
      g.device.queue.writeBuffer(b, 0, new Float32Array([5]));
      pass(g, reads, b);
      b.destroy();
      expect(g.log).not.toContain('destroy ubo');
    });
    expect(reads).toEqual([5]);
    expect(g.log).toContain('destroy ubo');
  });

  it('submits before a readback map and around writes it cannot stage', () => {
    const g = fakeGpu();
    const fq = createFrameQueue(g.device);
    const reads: number[] = [];
    const b = uniform(g);
    const big = g.device.createBuffer({ size: 1 << 20, usage: UNIFORM_COPY_DST, label: 'big' });
    const read = g.device.createBuffer({ size: 16, usage: 0x9, label: 'read' });
    fq.frame(() => {
      g.device.queue.writeBuffer(b, 0, new Float32Array([1]));
      pass(g, reads, b);
      void read.mapAsync(1);
      expect(reads).toEqual([1]); // 매핑 전에 제출됨
      pass(g, reads, big);
      const data = new Float32Array(1 << 18).fill(9);
      g.device.queue.writeBuffer(big, 0, data); // 1 MB — 원래 경로, 앞 패스 다음에
      pass(g, reads, big);
      g.device.queue.copyExternalImageToTexture();
    });
    expect(reads).toEqual([1, 0, 9]);
    expect(fq.stats.merged).toBe(3);
  });

  it('stages small textures with 256-byte rows and passes block formats through', () => {
    const g = fakeGpu();
    const fq = createFrameQueue(g.device);
    const tex = g.device.createTexture({ format: 'r32uint' }) as unknown as { format: string; texels: Uint8Array };
    const bc = g.device.createTexture({ format: 'bc1-rgba-unorm' }) as unknown as { format: string };
    const data = Uint32Array.from({ length: 32 * 4 }, (_, i) => i * 3);
    fq.frame(() => {
      g.device.queue.writeBuffer(uniform(g), 0, new Float32Array([1])); // 자리 어긋나게
      g.device.queue.writeTexture({ texture: tex }, data, { bytesPerRow: 128 }, { width: 32, height: 4 });
      g.device.queue.writeTexture({ texture: bc }, new Uint8Array(8), { bytesPerRow: 8 }, { width: 4, height: 4 });
    });
    expect([...new Uint32Array(tex.texels.buffer)]).toEqual([...data]);
    expect(g.log.filter((l) => l === 'raw texture')).toHaveLength(1);
  });

  it('reuses staging chunks once the GPU released them', async () => {
    const g = fakeGpu();
    const fq = createFrameQueue(g.device);
    const b = uniform(g, 65536);
    const step = async () => {
      fq.frame(() => {
        for (let i = 0; i < 12; i++) g.device.queue.writeBuffer(b, 0, new Uint8Array(65536));
      });
      await new Promise((r) => setTimeout(r, 0));
    };
    for (let i = 0; i < 5; i++) await step();
    const chunks = g.made.filter((m) => m.label === 'sanpo_frame_staging');
    expect(chunks).toHaveLength(Math.ceil((12 * 65536) / CHUNK_BYTES));
  });
});
