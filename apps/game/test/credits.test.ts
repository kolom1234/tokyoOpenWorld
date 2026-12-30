// 상시 출처 표기: ODbL(OSM)·PLATEAU·GSI와 측량법 제30조 승인 문구(승인서 国地情使 제697호 조건 (1) — 글자 그대로, 03 §6.1). 지우거나 바꾸면 승인 조건 위반.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { creditText, GSI_APPROVAL } from '../src/credits.ts';

const ROOT = join(import.meta.dirname, '../../..');
const APPROVAL = '測量法に基づく国土地理院長承認（使用）R 8JHs 697';

describe('always-on credit line', () => {
  it('shows the sources and the GSI approval, with and without live weather', () => {
    expect(GSI_APPROVAL).toBe(APPROVAL);
    for (const live of [false, true]) {
      const lines = creditText(live).split('\n');
      expect(lines).toHaveLength(2);
      expect(lines[0]).toContain('© OpenStreetMap contributors');
      expect(lines[0]).toContain('国土交通省 PLATEAU');
      expect(lines[0]).toContain('国土地理院');
      expect(lines[1]).toBe(APPROVAL);
    }
    expect(creditText(true)).toContain('Open-Meteo.com');
  });

  it('credits screen carries the approval for the DEM in all languages, not for the elevation tiles', () => {
    const { entries } = JSON.parse(readFileSync(join(ROOT, 'content/ATTRIBUTION.json'), 'utf8')) as {
      entries: { id: string; attribution: Record<string, string> }[];
    };
    const of = (id: string) => Object.values(entries.find((e) => e.id === id)?.attribution ?? {});
    expect(of('gsi-dem')).toHaveLength(3);
    for (const t of of('gsi-dem')) expect(t).toContain(APPROVAL);
    for (const t of of('gsi-dem-tiles')) expect(t).not.toContain('R 8JHs');
  });
});
