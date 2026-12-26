// 2D 캔버스용 GPU 연결을 부팅 첫머리에 연다(ADR-0127). Chrome은 페이지의 첫 2D 캔버스에서 GPU 프로세스와 연결을 만들며 답을 기다린다 —
// 로딩 중(역 안내판·미니맵)에 처음 만들면 셰이더 컴파일이 끝날 때까지 메인 스레드가 1.7–2.3 s 멈췄다. 컴파일이 없는 지금은 ≈ 0.03 s.

/** 1×1 캔버스를 한 번 그려 화면 전송까지 마친다. OffscreenCanvas가 없으면 아무것도 하지 않는다. */
export function warmCanvas2d(): void {
  if (typeof OffscreenCanvas === 'undefined') return;
  const canvas = new OffscreenCanvas(1, 1);
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.fillRect(0, 0, 1, 1);
  canvas.transferToImageBitmap().close();
}
