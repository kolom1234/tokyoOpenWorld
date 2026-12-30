// 화면 오른쪽 아래 상시 출처 표기(03 §6 ODbL "Produced Work" 표기 + 측량법 제30조 승인 문구 03 §6.1). 저장 사진에도 같은 글을 찍는다(shell/bridge `photoCredit`).
/** 짧은 표기(자세한 목록 = content/ATTRIBUTION.json). */
export const CREDIT_LINE = '© OpenStreetMap contributors · 3D都市モデル: 国土交通省 PLATEAU · 標高: 国土地理院';

/**
 * 측량법 제30조 사용 승인 문구 — 승인서(国地情使 제697호, 2026-12-22) 조건 (1)의 글자 그대로. 바꾸거나 지우지 않는다.
 * 대상 = `gsi-dem`(기반지도정보 DEM1A·5A). 지형이 화면에 있는 동안 늘 보이고 출력물에도 들어가야 한다(承認申請Q&A Q5-2).
 */
export const GSI_APPROVAL = '測量法に基づく国土地理院長承認（使用）R 8JHs 697';

/** 실시간 날씨(M09-T01 live — Open-Meteo, CC BY 4.0)가 켜지면 출처 줄에 덧붙인다. */
export const LIVE_WEATHER_CREDIT = ' · 날씨: Open-Meteo.com (CC BY 4.0)';

/** 상시 표기 전체(두 줄 — CSS `white-space: pre-line`). */
export const creditText = (liveWeather = false): string =>
  `${CREDIT_LINE}${liveWeather ? LIVE_WEATHER_CREDIT : ''}\n${GSI_APPROVAL}`;

export function mountCredits(doc: Document): HTMLElement {
  const el = doc.createElement('div');
  el.className = 'credits';
  el.textContent = creditText();
  doc.body.append(el);
  return el;
}

export function setLiveCredit(doc: Document, on: boolean): void {
  const el = doc.querySelector<HTMLElement>('.credits');
  if (el) el.textContent = creditText(on);
}
