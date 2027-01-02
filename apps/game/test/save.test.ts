// 세이브(M10-T06, ADR-0096·0103): data URL 디코드, 내보내기 → 가져오기 왕복, 걸은 거리 누적(접속을 넘어 이어짐), 가져오기 상한.
import { describe, expect, it } from 'vitest';

describe('save (M10-T06)', () => {
  it('dataUrlToBlob decodes base64 without fetch (deploy CSP connect-src blocks data:)', async () => {
    const { dataUrlToBlob } = await import('../src/shell/save.ts');
    const orig = globalThis.fetch;
    globalThis.fetch = (() => Promise.reject(new Error('CSP'))) as typeof fetch;
    try {
      const b = dataUrlToBlob('data:image/jpeg;base64,/9j/');
      expect(b?.type).toBe('image/jpeg');
      expect([...new Uint8Array(await (b as Blob).arrayBuffer())]).toEqual([0xff, 0xd8, 0xff]);
      expect(dataUrlToBlob('data:text/plain,hi')).toBeNull();
      expect(dataUrlToBlob('data:image/png;base64,@@@')).toBeNull();
    } finally {
      globalThis.fetch = orig;
    }
  });
  it('export → import round-trips the collection through a store', async () => {
    const { applyCollection, blobToDataUrl, exportBlob, importFile } = await import('../src/shell/save.ts');
    const { createDiscovery } = await import('../src/shell/pois.ts');
    const { createTravelState } = await import('../src/shell/travel.ts');
    const { signal, DEFAULT_SETTINGS } = await import('@sanpo/ui');
    const mem = new Map<string, unknown>();
    const thumbsMem = new Map<string, Blob>();
    const store = {
      load: async () => (mem.get('save') as never) ?? null,
      write: async (s: unknown, t?: ReadonlyMap<string, Blob>) => {
        mem.set('save', s);
        for (const [k, v] of t ?? []) thumbsMem.set(k, v);
      },
      thumbs: async (ids: readonly string[]) =>
        new Map(ids.flatMap((id) => (thumbsMem.has(id) ? [[id, thumbsMem.get(id) as Blob]] : []))),
    };
    const thumb = new Blob([new Uint8Array([0xff, 0xd8, 0xff])], { type: 'image/jpeg' });
    expect(await blobToDataUrl(thumb)).toBe('data:image/jpeg;base64,/9j/');
    const photos: { id: string; thumb: Blob; url: string; atMs: number; poiId: string | null }[] = [];
    const photo = {
      photos: () => photos,
      restore: (l: { id: string; thumb: Blob; atMs: number; poiId: string | null }[]) => {
        for (const r of l) photos.push({ ...r, url: 'blob:x' });
      },
    };
    const save = {
      v: 2 as const,
      savedAt: 1,
      posWF: { x: 1, y: 2, z: 3 },
      yawRad: 0.5,
      mode: 'walk' as const,
      gameTimeMs: 10,
      discoveries: [{ id: 'meiji-jingu', atMs: 9, weather: 'rain', photoIds: ['p1'] }],
      unlocked: ['omotesando'],
      photos: [{ id: 'p1', atMs: 9, poiId: 'meiji-jingu' }],
      stats: { walkedM: 120 },
    };
    const settings = signal({ ...DEFAULT_SETTINGS, lang: 'ja' as const });
    photo.restore([{ id: 'p1', thumb, atMs: 9, poiId: 'meiji-jingu' }]);
    const parts = (doc: Document) => {
      const places = signal([] as never[]);
      const travel = createTravelState(places as never);
      return {
        discovery: createDiscovery(doc, signal([] as never[]) as never, () => {}),
        travel,
        photo: photo as never,
        settings,
        walked: { m: 0 },
        places,
      };
    };
    const a = parts({} as Document);
    const blob = await exportBlob(save, a, store);
    photos.length = 0;
    const x = await importFile(blob, store);
    expect(x.settings.lang).toBe('ja');
    const b = parts({} as Document);
    await applyCollection(x.save, b, store);
    expect(b.discovery.records().map((r) => r.id)).toEqual(['meiji-jingu']);
    expect(b.travel.isUnlocked('omotesando')).toBe(true);
    expect(b.travel.isUnlocked('poi:meiji-jingu')).toBe(true);
    expect(photos.map((p) => p.id)).toEqual(['p1']);
  });

  it('keeps adding to the saved walking distance across sessions, in autosave and export', async () => {
    const { autosaveSystem, createSaveCommands } = await import('../src/shell/save.ts');
    const { signal, DEFAULT_SETTINGS, migrateSave } = await import('@sanpo/ui');
    let saved = migrateSave({ v: 2, stats: { walkedM: 1200 } });
    const store = {
      load: async () => saved,
      write: async (s: typeof saved) => {
        saved = s;
      },
      thumbs: async () => new Map<string, Blob>(),
    };
    /** 새 접속 하나: 저장본 읽기 → x로 meters만큼 걷기 → 자동 저장(60 s). */
    const session = async (meters: number) => {
      const player = { posWF: { x: 0, y: 0, z: 0 }, yawRad: 0 };
      const w = { traversal: { mode: 'walk', player }, sim: { clock: { gameTimeMs: 0 } } } as never;
      const p = {
        discovery: { records: () => [], restore: () => undefined, entries: [] },
        travel: { unlocked: new Set<string>(), restore: () => undefined },
        photo: { photos: () => [], restore: () => undefined },
        settings: signal({ ...DEFAULT_SETTINGS }),
        walked: { m: 0 },
      } as never;
      const cmds = createSaveCommands(
        store,
        p,
        () => w,
        async () => undefined,
        signal(false),
      );
      await cmds.init();
      const sys = autosaveSystem(w, p, store, () => true);
      for (let i = 1; i <= 60; i++) {
        player.posWF.x = (meters * i) / 60;
        sys.update({ dtReal: 1 } as never);
      }
      await new Promise((r) => setTimeout(r, 0));
      return cmds;
    };
    await session(100);
    expect(saved?.stats.walkedM).toBe(1300);
    const cmds = await session(50);
    expect(saved?.stats.walkedM).toBe(1350);
    const file = JSON.parse(await (await cmds.exportSave()).text());
    expect(file.save.stats.walkedM).toBe(1350);
  });

  it('refuses an oversize save file before reading it and over-limit content without writing (ADR-0103)', async () => {
    const { importFile } = await import('../src/shell/save.ts');
    const { SAVE_LIMITS, SaveImportError } = await import('@sanpo/ui');
    let writes = 0;
    const store = {
      load: async () => null,
      write: async () => {
        writes++;
      },
      thumbs: async () => new Map(),
    };
    let read = false;
    const text = async (): Promise<string> => {
      read = true;
      return '{}';
    };
    const huge = { size: SAVE_LIMITS.fileBytes + 1, text } as unknown as Blob;
    await expect(importFile(huge, store)).rejects.toMatchObject({ problem: 'too_large' });
    expect(read).toBe(false);
    const many = new Blob([
      JSON.stringify({
        format: 'tokyo-sanpo-save',
        save: { v: 2, photos: Array.from({ length: SAVE_LIMITS.photos + 1 }, (_, i) => ({ id: `p${i}` })) },
      }),
    ]);
    const err = await importFile(many, store).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SaveImportError);
    expect((err as InstanceType<typeof SaveImportError>).problem).toBe('too_many');
    await expect(importFile(new Blob(['nope']), store)).rejects.toMatchObject({ problem: 'invalid' });
    expect(writes).toBe(0);
  });
});
