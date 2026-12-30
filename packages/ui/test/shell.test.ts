// M10-T01 UI 셸: i18n 키 동등성·치환, 공간 내비게이션, 패드 메뉴 입력, 화면 스택, 키 재바인딩, 설정 정규화, 도움말 줄.
import { describe, expect, it } from 'vitest';
import { LANGS, REBIND_ACTIONS } from '../src/api.ts';
import { nextStack } from '../src/internal/app.tsx';
import { DICTS, pick, t } from '../src/internal/i18n/t.ts';
import { DEFAULT_KEYS, keyLabel, rebindKeys } from '../src/internal/keys.ts';
import { dirOfKey, pickNext } from '../src/internal/nav/focus.ts';
import { initPadState, stepPad } from '../src/internal/nav/pad.ts';
import { StyleWarmup } from '../src/internal/screens/boot.tsx';
import { helpItems } from '../src/internal/screens/help.ts';
import { DEFAULT_SETTINGS, langFromNavigator, normalizeSettings } from '../src/internal/settings.ts';
import { THEME_CSS } from '../src/internal/theme.ts';

const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

describe('i18n', () => {
  it('ko·ja·en have the same keys, no empty strings and the same placeholders', () => {
    const keys = Object.keys(DICTS.ko).sort();
    for (const l of LANGS) {
      expect(Object.keys(DICTS[l]).sort()).toEqual(keys);
      for (const k of keys) {
        expect(DICTS[l][k]?.trim(), `${l}:${k}`).toBeTruthy();
        expect(placeholders(DICTS[l][k] as string), `${l}:${k}`).toEqual(placeholders(DICTS.ko[k] as string));
      }
    }
  });
  it('every rebindable action, quality tier and settings tab has a label', () => {
    for (const a of REBIND_ACTIONS) expect(DICTS.ko[`action.${a}`]).toBeTruthy();
    for (const q of ['auto', 'low', 'medium', 'high', 'ultra']) expect(DICTS.ja[`quality.${q}`]).toBeTruthy();
    for (const tab of ['graphics', 'camera', 'controls', 'audio', 'general'])
      expect(DICTS.en[`settings.tab.${tab}`]).toBeTruthy();
  });
  it('substitutes params and local names', () => {
    const name = { ko: '하라주쿠', ja: '原宿', en: 'Harajuku' };
    expect(t('boot.detail.shaders', { done: 3, total: 9 }, 'en')).toBe('Shaders 3/9');
    expect(t('hud.prompt.toPlatform', { kInteract: 'F', exit: name }, 'ja')).toContain('原宿');
    expect(pick(name, 'ko')).toBe('하라주쿠');
    expect(t('missing.key', undefined, 'ko')).toBe('missing.key');
  });
});

describe('style warm-up', () => {
  it('the loading screen paints the same shapes as a focused menu button (ADR-0128)', () => {
    const rules = THEME_CSS.split('}').filter((r) => (r.split('{')[0] as string).includes('.btn:focus'));
    expect(rules.length).toBeGreaterThan(0);
    for (const r of rules) expect(r.split('{')[0]).toContain('.btn.focused');
    // 완전히 투명하거나 숨기면 브라우저가 그리지 않는다.
    expect(THEME_CSS).toMatch(/\.style-warmup\{[^}]*opacity:\.01;/);
    expect(StyleWarmup().props.class).toContain('menu');
  });
});

describe('navigation', () => {
  const r = (x: number, y: number, w = 100, h = 30) => ({ x, y, w, h });
  it('moves to the nearest control in the pressed direction, none behind', () => {
    const list = [r(0, 0), r(0, 50), r(0, 100), r(200, 50)];
    expect(pickNext(list[1] ?? null, list, 'down')).toBe(2);
    expect(pickNext(list[1] ?? null, list, 'up')).toBe(0);
    expect(pickNext(list[1] ?? null, list, 'right')).toBe(3);
    expect(pickNext(list[0] ?? null, [r(0, -50)], 'down')).toBe(-1);
    expect(pickNext(null, list, 'down')).toBe(0);
  });
  it('arrow keys only (WASD stays with the game)', () => {
    expect(dirOfKey('ArrowLeft')).toBe('left');
    expect(dirOfKey('KeyW')).toBeNull();
  });
  it('gamepad: button edges, held Start ignored on open, D-pad repeat', () => {
    const btn = (on: number[]) => ({ buttons: Array.from({ length: 16 }, (_, i) => on.includes(i)), axes: [0, 0] });
    const st = initPadState(btn([9]));
    expect(stepPad(st, btn([9]), 0.016)).toEqual([]);
    expect(stepPad(st, btn([0]), 0.016)).toEqual([{ kind: 'button', button: 'a' }]);
    expect(stepPad(st, btn([13]), 0.016)).toEqual([{ kind: 'dir', dir: 'down' }]);
    expect(stepPad(st, btn([13]), 0.2)).toEqual([]);
    expect(stepPad(st, btn([13]), 0.2)).toEqual([{ kind: 'dir', dir: 'down' }]);
    expect(stepPad(st, { buttons: [], axes: [0.9, 0.1] }, 0.016)).toEqual([{ kind: 'dir', dir: 'right' }]);
    expect(stepPad(st, btn([1]), 0.016)).toContainEqual({ kind: 'button', button: 'b' });
  });
});

describe('screen stack', () => {
  it('push over hud, back pops to hud, play resets, boot is locked', () => {
    expect(nextStack(['hud'], 'push', 'pause')).toEqual(['hud', 'pause']);
    expect(nextStack(['hud', 'pause', 'settings'], 'back')).toEqual(['hud', 'pause']);
    expect(nextStack(['hud'], 'back')).toEqual(['hud']);
    expect(nextStack(['title'], 'back')).toEqual(['title']);
    expect(nextStack(['title', 'settings'], 'back')).toEqual(['title']);
    expect(nextStack(['hud', 'pause', 'settings'], 'play')).toEqual(['hud']);
    expect(nextStack(['boot'], 'push', 'pause')).toEqual(['boot']);
    expect(nextStack(['hud', 'pause'], 'title')).toEqual(['title']);
  });
});

describe('keys & settings', () => {
  it('rebinding swaps a taken key, rejects reserved keys and drops defaults', () => {
    const r = rebindKeys({ keys: {} }, 'interact', 'KeyV');
    expect(r?.keys).toEqual({ interact: 'KeyV', toggleView: 'KeyF' });
    expect(r?.swapped).toBe('toggleView');
    expect(rebindKeys({ keys: {} }, 'interact', 'KeyW')).toBeUndefined();
    expect(rebindKeys({ keys: { interact: 'KeyJ' } }, 'interact', DEFAULT_KEYS.interact)?.keys).toEqual({});
    expect(keyLabel('ShiftLeft')).toBe('Shift');
    expect(keyLabel('KeyF')).toBe('F');
    expect(keyLabel('Digit3')).toBe('3');
  });
  it('normalizes unknown/invalid values and clamps ranges', () => {
    const s = normalizeSettings({
      lang: 'fr',
      fovDeg: 300,
      volume: { master: -1, sfx: 'x' },
      keys: { interact: '<b>' },
      junk: 1,
    });
    expect(s.lang).toBe(DEFAULT_SETTINGS.lang);
    expect(s.fovDeg).toBe(100);
    expect(s.volume.master).toBe(0);
    expect(s.volume.sfx).toBe(1);
    expect(s.keys).toEqual({});
    expect('junk' in s).toBe(false);
    expect(normalizeSettings(null, 'ja').lang).toBe('ja');
    // M11-T04 접근성: 색각 보정·자막(모르는 값 → 기본).
    expect(normalizeSettings({ colorVision: 'deutan', captions: true })).toMatchObject({
      colorVision: 'deutan',
      captions: true,
    });
    expect(normalizeSettings({ colorVision: 'x', captions: 'y' })).toMatchObject({
      colorVision: 'off',
      captions: false,
    });
    expect(langFromNavigator(['ja-JP', 'en'])).toBe('ja');
    expect(langFromNavigator(['fr-FR'])).toBe('en');
  });
  it('help lines follow the mode, rebinding and gamepad', () => {
    const walk = helpItems('walk', { keys: { interact: 'KeyJ' } }, false);
    expect(walk.find((i) => i.action === 'action.interact')?.keys).toBe('J');
    expect(helpItems('drive', { keys: {} }, false).some((i) => i.action === 'action.handbrake')).toBe(true);
    const pad = helpItems('walk', { keys: {} }, true);
    expect(pad.find((i) => i.action === 'action.interact')?.keys).toBe('X');
    expect(pad.some((i) => i.action === 'action.map')).toBe(false);
  });
});

describe('hud info (M10-T02)', () => {
  it('formats JST clock, speed units and guide arrows', async () => {
    const { jstClock, speedText } = await import('../src/internal/screens/hud-info.tsx');
    const { arrowOf, distText } = await import('../src/internal/screens/hud.tsx');
    expect(jstClock(Date.parse('2026-05-15T03:04:00Z'))).toBe('12:04');
    expect(speedText(100, 'imperial')).toEqual({ value: '62', unit: 'mph' });
    expect(speedText(42.4, 'metric')).toEqual({ value: '42', unit: 'km/h' });
    expect(arrowOf(90)).toBe('←');
    expect(distText(1234, 'metric')).toBe('1.2 km');
    expect(distText(10, 'imperial')).toBe('33 ft');
  });
});

describe('map view (M10-T03)', () => {
  it('screen ↔ mercator round-trips with rotation; tiles cover the view', async () => {
    const { toMerc, toScreen, tilesInView, tileZoomFor, metersPerPx } = await import('../src/internal/map/view.ts');
    const v = { cx: 0.888, cy: 0.394, zoom: 16, rotation: 0.7, w: 800, h: 600 };
    const [mx, my] = toMerc(v, 123, 456);
    const [sx, sy] = toScreen(v, mx, my);
    expect(sx).toBeCloseTo(123, 6);
    expect(sy).toBeCloseTo(456, 6);
    expect(toScreen(v, v.cx, v.cy)).toEqual([400, 300]);
    const tiles = tilesInView({ ...v, rotation: 0 }, 16);
    expect(tiles.length).toBeGreaterThanOrEqual(12);
    expect(tileZoomFor(18.4, 13, 16)).toBe(16);
    expect(tileZoomFor(12, 13, 16)).toBe(13);
    expect(metersPerPx({ ...v, cy: 0.5 })).toBeCloseTo(40_075_016.7 / (256 * 2 ** 16), 3);
  });
  it('map pan/zoom steps from held keys', async () => {
    const { stepView } = await import('../src/internal/map/controller.ts');
    const v = { cx: 0.5, cy: 0.5, zoom: 15, rotation: 0, w: 100, h: 100 };
    const none = { px: 0, py: 0, zoom: 0 };
    expect(stepView(v, { keys: new Set(), drag: null }, 0.1, none)).toBe(false);
    expect(stepView(v, { keys: new Set(['KeyD', 'KeyE']), drag: null }, 0.1, none)).toBe(true);
    expect(v.cx).toBeGreaterThan(0.5);
    expect(v.zoom).toBeCloseTo(15.16, 6);
  });
});

describe('photo grading (M10-T05)', () => {
  it('white balance tints warm/cool, photo screen keeps the game running', async () => {
    const { wbColor, vignetteAlpha, grainAlpha } = await import('../src/internal/photo/grade.ts');
    const { isPlaying } = await import('../src/internal/app.tsx');
    expect(wbColor(0)).toEqual([255, 255, 255]);
    const warm = wbColor(1);
    expect(warm[2]).toBeLessThan(warm[0]);
    const cool = wbColor(-1);
    expect(cool[0]).toBeLessThan(cool[2]);
    expect(vignetteAlpha(2)).toBeCloseTo(0.75, 6);
    expect(grainAlpha(-1)).toBe(0);
    expect(isPlaying('photo')).toBe(true);
    expect(isPlaying('pause')).toBe(false);
  });

  it('stamps the credit on saved photos: every line, inside the picture, shrunk when narrow', async () => {
    const { stampCredit } = await import('../src/internal/photo/grade.ts');
    const run = (w: number, h: number) => {
      const drawn: { t: string; x: number; y: number; px: number }[] = [];
      const ctx = {
        font: '',
        measureText: (t: string) => ({ width: t.length * Number.parseFloat(ctx.font) }),
        fillText: (t: string, x: number, y: number) => drawn.push({ t, x, y, px: Number.parseFloat(ctx.font) }),
      };
      stampCredit(ctx as unknown as OffscreenCanvasRenderingContext2D, w, h, 'first line\nsecond longer line');
      return drawn;
    };
    for (const [w, h] of [
      [3840, 2160],
      [300, 900],
    ] as const) {
      const d = run(w, h);
      expect(d.map((x) => x.t)).toEqual(['first line', 'second longer line']);
      expect(d[0]?.y).toBeLessThan(d[1]?.y ?? 0);
      for (const x of d) {
        expect(x.x - x.t.length * x.px).toBeGreaterThanOrEqual(0);
        expect(x.x).toBeLessThan(w);
        expect(x.y).toBeLessThan(h);
      }
    }
    expect(run(3840, 2160)[0]?.px).toBeGreaterThan(20);
  });
  it('draws the film grain only when it is on (building the tile stalls the first opening — ADR-0129)', async () => {
    const { grainOn } = await import('../src/internal/photo/grade.ts');
    const { DEFAULT_PHOTO } = await import('../src/internal/screens/photo.tsx');
    expect(grainOn(DEFAULT_PHOTO.grain)).toBe(false);
    expect(grainOn(0.05)).toBe(true);
  });
});

describe('save schema (M10-T06)', () => {
  it('migrates an old v1 save to v2', async () => {
    const { migrateSave, SAVE_VERSION } = await import('../src/internal/save/migrations.ts');
    const v1 = {
      v: 1,
      posWF: { x: 190, y: 32, z: -1200 },
      yaw: 1.5,
      mode: 'walk',
      discovered: ['meiji-jingu', 'yoyogi-park', 42],
      photos: [{ id: 'p1', atMs: 5 }],
      stats: {},
      gameTimeMs: 1000,
    };
    const s = migrateSave(v1);
    expect(SAVE_VERSION).toBe(2);
    expect(s?.v).toBe(2);
    expect(s?.yawRad).toBe(1.5);
    expect(s?.discoveries.map((d) => d.id)).toEqual(['meiji-jingu', 'yoyogi-park']);
    expect(s?.discoveries[0]?.atMs).toBe(1000);
    expect(s?.photos[0]).toEqual({ id: 'p1', atMs: 5, poiId: null });
    expect(s?.unlocked).toContain('harajuku-gate');
  });
  it('rejects garbage and future versions, sanitizes bad fields', async () => {
    const { migrateSave } = await import('../src/internal/save/migrations.ts');
    expect(migrateSave(null)).toBeNull();
    expect(migrateSave('x')).toBeNull();
    expect(migrateSave({ v: 99 })).toBeNull();
    const s = migrateSave({ v: 2, posWF: { x: 'a' }, mode: 'drive', discoveries: [{ id: '<script>' }], photos: 7 });
    expect(s?.posWF).toEqual({ x: 0, y: 0, z: 0 });
    expect(s?.mode).toBe('walk');
    expect(s?.discoveries).toEqual([]);
    expect(s?.photos).toEqual([]);
  });
  it('parses an export file and drops non-image thumbnails', async () => {
    const { parseSaveExport } = await import('../src/internal/save/migrations.ts');
    const file = {
      format: 'tokyo-sanpo-save',
      save: { v: 2, unlocked: ['omotesando'] },
      settings: { lang: 'ja', fovDeg: 90 },
      thumbs: { p1: 'data:image/jpeg;base64,AAAA', p2: 'javascript:alert(1)' },
    };
    const x = parseSaveExport(JSON.stringify(file));
    expect(x?.save.unlocked).toEqual(['omotesando']);
    expect(x?.settings.lang).toBe('ja');
    expect(Object.keys(x?.thumbs ?? {})).toEqual(['p1']);
    expect(parseSaveExport('{"format":"other"}')).toBeNull();
    expect(parseSaveExport('not json')).toBeNull();
  });
});
