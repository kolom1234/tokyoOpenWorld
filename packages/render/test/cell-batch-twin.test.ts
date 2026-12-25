// 배치 2단계(ADR-0122 Amendment 1·3): 쌍둥이(파사드 선패스 mirror·HLOD 디더 swap), 인스턴스 데이터(roofMap·HLOD 페이드), 구간 업로더·GPU 버퍼 직접, 셀 집합 디더 전환.
import { packCellKey } from '@sanpo/core';
import { type BufferAttribute, Group, Vector4, type WebGPURenderer } from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import { createMaterialLibrary } from '../src/internal/materials/library.ts';
import { createMaterialRegistry } from '../src/internal/materials/registry.ts';
import { CellBatchPage } from '../src/internal/scene/batch-page.ts';
import {
  createPageUploader,
  type GpuWrite,
  type PageUploader,
  type RangeUpload,
} from '../src/internal/scene/batch-upload.ts';
import { type BatchKind, batchKinds, createCellBatches } from '../src/internal/scene/cell-batch.ts';
import { buildGeometry, createCellSet, PREPASS_RENDER_ORDER } from '../src/internal/scene/cell-node.ts';
import type { LayerRoot } from '../src/internal/scene/scene-graph.ts';
import { createEnvUniforms } from '../src/internal/weather/wetness.ts';

const O = { x: 0, y: 0, z: 0 };

function prim(n: number, materialId: string, child = false) {
  return {
    materialId,
    attributes: {
      POSITION: { array: new Float32Array(n * 3).map((_, i) => i), itemSize: 3, normalized: false },
      NORMAL: { array: new Int8Array(n * 3).map((_, i) => (i % 3 === 1 ? 127 : 0)), itemSize: 3, normalized: true },
      _SURF: { array: new Uint8Array(n), itemSize: 1, normalized: false },
      ...(child ? { _CHILD: { array: new Uint8Array(n).fill(2), itemSize: 1, normalized: false } } : {}),
    },
    index: new Uint32Array(n * 2).map((_, i) => i % n),
    boundsLocal: { min: [0, 0, 0] as [number, number, number], max: [10, 1, 10] as [number, number, number] },
  };
}

function setup() {
  const reg = createMaterialRegistry(createMaterialLibrary('/basis/'), createEnvUniforms());
  const roots = Object.fromEntries(
    ['terrain', 'road', 'building', 'override', 'prop', 'vegetation', 'dynamic', 'light'].map((k) => [k, new Group()]),
  ) as Record<LayerRoot, Group>;
  const size = { instances: 4, vertices: 1024, indices: 2048 };
  const kinds = batchKinds(reg, roots).map((k): BatchKind => ({ ...k, size }));
  return { reg, roots, batches: createCellBatches(kinds) };
}

describe('batch twins', () => {
  it('gives facade pages a depth-prepass twin that shares geometry and mirrors visibility', () => {
    const { reg, roots, batches } = setup();
    batches.setStaging(true);
    const h = batches.add('l0-facade', buildGeometry(prim(10, 'facade_default')), O, O);
    const twin = h?.page.twin;
    if (!h || !twin) throw new Error('unreachable');
    expect(roots.building.children).toEqual([h.page, twin]);
    expect([twin.geometry === h.page.geometry, twin.material === reg.prepass()]).toEqual([true, true]);
    expect([twin.renderOrder, twin.castShadow, h.page.castShadow]).toEqual([PREPASS_RENDER_ORDER, false, true]);
    expect([h.page.getVisibleAt(h.instanceId), twin.isShown(h.instanceId), twin.visible]).toEqual([
      false,
      false,
      false,
    ]);
    batches.commitStaged();
    expect([h.page.getVisibleAt(h.instanceId), twin.isShown(h.instanceId), twin.visible]).toEqual([true, true, true]);
    expect(batches.renderables()).toEqual([h.page, twin]);
    batches.remove(h);
    expect(twin.visible).toBe(false); // 빈 쌍둥이는 객체째 숨김
  });

  it('swaps HLOD instances to the dither twin and back', () => {
    const { reg, batches } = setup();
    const h = batches.add('hlod-ground', buildGeometry(prim(10, 'terrain_ground', true)), O, O);
    const twin = h?.page.twin;
    if (!h || !twin) throw new Error('unreachable');
    expect(twin.material).toBe(reg.getHlod('terrain_ground', true));
    expect([h.page.getVisibleAt(h.instanceId), twin.visible]).toEqual([true, false]);
    batches.setAlt(h, true); // 자식별로 나눠 그린다(다 보이는 자식 = 주 페이지, 페이드 중 = 쌍둥이 — batch-cull.test.ts)
    expect([h.page.getVisibleAt(h.instanceId), twin.isShown(h.instanceId), twin.visible]).toEqual([true, true, true]);
    batches.setAlt(h, false);
    expect([h.page.getVisibleAt(h.instanceId), twin.visible]).toEqual([true, false]);
  });
});

describe('batch instance data', () => {
  it('copies roofMap and HLOD fades into the page texture on sync, re-uploading only on change', () => {
    const { batches } = setup();
    const f = batches.add('l0-facade', buildGeometry(prim(10, 'facade_default')), O, O);
    const h = batches.add('hlod-facade', buildGeometry(prim(10, 'terrain_ground', true)), O, O);
    if (!f || !h) throw new Error('unreachable');
    const roof = new Vector4(-1, 4, 8, 0.25);
    f.userData.roofMap = roof;
    const fades = [1, 2, 3, 4].map(() => new Vector4(1, 1, 1, 1));
    h.userData.hlodFade = fades;
    batches.sync();
    const ft = f.page.instanceData;
    const ht = h.page.instanceData;
    if (!ft || !ht) throw new Error('unreachable');
    expect([ft.image.width, ht.image.width]).toEqual([1, 4]); // 인스턴스당 vec4 수
    const v0 = ft.version;
    roof.x = 3; // 층 설치(roof-maps가 제자리에서 바꾼다)
    (fades[2] as Vector4).y = 0.5;
    batches.sync();
    const fd = ft.image.data as Float32Array;
    expect(Array.from(fd.subarray(f.instanceId * 4, f.instanceId * 4 + 4))).toEqual([3, 4, 8, 0.25]);
    const hd = ht.image.data as Float32Array;
    expect(hd[h.instanceId * 16 + 2 * 4 + 1]).toBe(0.5);
    expect(ft.version).toBeGreaterThan(v0);
    const v1 = ft.version;
    batches.sync();
    expect(ft.version).toBe(v1); // 바뀐 것 없음 → 다시 올리지 않는다
    delete f.userData.roofMap;
    batches.sync();
    expect(Array.from(fd.subarray(f.instanceId * 4, f.instanceId * 4 + 4))).toEqual([-1, 0, 0, 0]); // ROOF_NONE
  });
});

describe('page uploader', () => {
  it('hands CPU-array cell ranges to the uploader and falls back to three update ranges for what it returns', () => {
    const { reg } = setup();
    const seen: RangeUpload[][] = [];
    let refuse = false;
    const g = buildGeometry(prim(10, 'terrain_ground'));
    const uploader = fakeUploader();
    uploader.upload = (r) => {
      seen.push([...r]);
      return refuse ? [...r] : [];
    };
    const page = new CellBatchPage(
      g,
      reg.get('terrain_ground'),
      { instances: 4, vertices: 1024, indices: 2048 },
      { uploader, cpuArrays: true },
    );
    expect(uploader.adopted).toEqual([]); // CPU 배열 페이지 = GPU 버퍼는 three가 배열로
    const pos = page.geometry.getAttribute('position') as BufferAttribute;
    const v0 = pos.version;
    page.addCell(g);
    expect(pos.version).toBe(v0); // 업로더가 올렸다 → three 갱신 없음
    const ranges = seen[0] ?? [];
    expect(ranges.map((r) => [r.attr === pos, r.byteOffset, r.byteLength]).find(([p]) => p)).toEqual([true, 0, 120]);
    expect(ranges.at(-1)?.byteLength).toBe(80); // 색인 20개 × 4 B(WebGPU 페이지 = Uint32)
    refuse = true;
    page.addCell(g);
    expect(pos.version).toBe(v0 + 1);
    expect(pos.updateRanges).toEqual([{ start: 64 * 3, count: 30 }]); // 둘째 셀 = 정점 64(맞춤)부터
  });

  it('owns capacity-sized GPU buffers and writes cells straight into staging in GPU layout (no page CPU arrays)', () => {
    const { reg } = setup();
    const uploader = fakeUploader();
    const g = buildGeometry(prim(10, 'terrain_ground'));
    const page = new CellBatchPage(
      g,
      reg.get('terrain_ground'),
      { instances: 4, vertices: 1024, indices: 2048 },
      { uploader },
    );
    const pos = page.geometry.getAttribute('position') as BufferAttribute;
    const nrm = page.geometry.getAttribute('normal') as BufferAttribute;
    const idx = page.geometry.index as BufferAttribute;
    expect([pos.array.length, pos.count, nrm.array.length, nrm.count, idx.array.length, idx.count]).toEqual([
      3, 1024, 4, 1024, 1, 2048,
    ]);
    expect([idx.array.constructor, nrm.array.constructor, nrm.normalized]).toEqual([Uint32Array, Int8Array, true]);
    expect(uploader.adopted.map(([a, n, k]) => [a === pos ? 'pos' : a === idx ? 'idx' : 'other', n, k])).toEqual([
      ['pos', 1024 * 12, 'vertex'],
      ['other', 1024 * 4, 'vertex'], // 법선 Int8×3 → ×4
      ['other', 1024 * 4, 'vertex'], // _surf → Float32×1
      ['other', 1024 * 4, 'vertex'], // _sky(지면 — 없으면 255로 채움) → Float32×1
      ['idx', 2048 * 4, 'index'],
    ]);
    page.addCell(g);
    page.addCell(g); // 둘째 셀 = 정점 64·색인 64부터
    const jobs = uploader.written[1] ?? [];
    const job = (a: BufferAttribute) => jobs.find((j) => j.attr === a);
    expect([job(pos)?.byteOffset, job(pos)?.byteLength, job(idx)?.byteOffset, job(idx)?.byteLength]).toEqual([
      64 * 12,
      120,
      64 * 4,
      80,
    ]);
    const out = (a: BufferAttribute, C: typeof Float32Array | typeof Int8Array | typeof Uint32Array) => {
      const j = job(a);
      if (!j) throw new Error('unreachable');
      const buf = new ArrayBuffer(j.byteLength);
      j.fill(buf, 0);
      return Array.from(new C(buf));
    };
    expect(out(pos, Float32Array).slice(0, 6)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(out(nrm, Int8Array).slice(0, 8)).toEqual([0, 127, 0, 0, 0, 127, 0, 0]); // 넷째 성분 0
    expect(out(idx, Uint32Array).slice(0, 3)).toEqual([64, 65, 66]); // 정점 시작만큼 더함
    page.dispose();
    expect(uploader.released.length).toBe(5); // 그린 적 없는 페이지 = 직접 만든 버퍼를 지운다
  });

  it('creates owned buffers, stages writes in one mapped buffer and skips buffers three has not created yet', () => {
    const made: { size: number; usage: number; mapped: boolean }[] = [];
    const copies: [number, unknown, number, number][] = [];
    let submits = 0;
    let destroyed = 0;
    const gpuA = { id: 'a' };
    const a = { array: new Float32Array(8) } as unknown as BufferAttribute;
    const b = { array: new Float32Array(8) } as unknown as BufferAttribute;
    const padded = { array: new Int8Array(12) } as unknown as BufferAttribute;
    const own = { array: new Uint32Array(1), name: '' } as unknown as BufferAttribute;
    const res = new Map<object, { buffer?: unknown; _paddedItemSize?: number }>([
      [a, { buffer: gpuA }],
      [b, {}],
      [padded, { buffer: {}, _paddedItemSize: 4 }],
      [own, {}],
    ]);
    const device = {
      createBuffer: (d: { size: number; usage: number; mappedAtCreation: boolean }) => {
        made.push({ size: d.size, usage: d.usage, mapped: d.mappedAtCreation });
        const mem = new ArrayBuffer(d.size);
        return { getMappedRange: () => mem, unmap() {}, destroy: () => destroyed++ };
      },
      createCommandEncoder: () => ({
        copyBufferToBuffer: (_s: unknown, so: number, dst: unknown, d: number, n: number) =>
          copies.push([so, dst, d, n]),
        finish: () => ({}),
      }),
      queue: { submit: () => submits++ },
    };
    const renderer = { backend: { device, get: (o: object) => res.get(o) ?? {} } } as unknown as WebGPURenderer;
    const up = createPageUploader(renderer);
    if (!up) throw new Error('unreachable');
    up.adopt(own, 6, 'index');
    expect(made).toEqual([{ size: 8, usage: 0x1c, mapped: false }]); // INDEX|COPY_SRC|COPY_DST, 4의 배수
    const rest = up.upload([
      { attr: a, byteOffset: 8, byteLength: 16 },
      { attr: b, byteOffset: 0, byteLength: 32 },
      { attr: padded, byteOffset: 0, byteLength: 12 },
    ]);
    expect(made.at(-1)).toEqual({ size: 16, usage: 4, mapped: true });
    expect(copies).toEqual([[0, gpuA, 8, 16]]);
    expect(submits).toBe(1);
    expect(rest.map((r) => r.attr)).toEqual([padded]); // three가 늘려 둔 속성은 오프셋이 달라 three 경로로
    up.release(own);
    up.release(own);
    expect(destroyed).toBe(2); // 스테이징 1 + 직접 버퍼 1(두 번째 release는 할 일 없음)
    expect(createPageUploader({ backend: { get: () => ({}) } } as unknown as WebGPURenderer)).toBeNull(); // WebGL2
  });
});

/** 기록용 업로더(GPU 없음): adopt·write·release를 모아 두고 write는 전부 받아들인다. */
function fakeUploader(): PageUploader & {
  adopted: [BufferAttribute, number, string][];
  written: GpuWrite[][];
  released: BufferAttribute[];
} {
  const adopted: [BufferAttribute, number, string][] = [];
  const written: GpuWrite[][] = [];
  const released: BufferAttribute[] = [];
  return {
    adopted,
    written,
    released,
    adopt: (attr, n, kind) => adopted.push([attr, n, kind]),
    release: (attr) => released.push(attr),
    write: (jobs) => {
      written.push([...jobs]);
      return [];
    },
    upload: () => [],
  };
}

describe('cell set dither with batched HLOD', () => {
  it('moves a fading HLOD cell to the dither twin and back', () => {
    const { reg, roots, batches } = setup();
    const cells = createCellSet(reg, roots, undefined, undefined, batches);
    cells.add(
      {
        key: packCellKey(1, 0, 0),
        id: 'L1_0_0',
        originWF: O,
        meshes: { hlod: { primitives: [prim(10, 'terrain_ground', true)] } },
      } as never,
      O,
    );
    const page = batches.pages[0];
    const twin = page?.twin;
    if (!page || !twin) throw new Error('unreachable');
    const fades = (page as unknown as { readers: (() => readonly Vector4[])[] }).readers[0]?.() ?? [];
    expect(fades).toHaveLength(4);
    (fades[0] as Vector4).z = 0.5; // 자식 2 페이드 중
    expect(cells.syncHlodMaterials()).toBe(1);
    expect([page.getVisibleAt(0), twin.isShown(0)]).toEqual([true, true]);
    (fades[0] as Vector4).z = 1;
    expect(cells.syncHlodMaterials()).toBe(0);
    expect([page.getVisibleAt(0), twin.isShown(0)]).toEqual([true, false]);
  });
});
