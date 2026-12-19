# ADR-0119: 렌더 CPU 2차 — 균일 배열(uniformArray)은 내용이 바뀔 때만 올린다 (three 패치)
- Status: Accepted
- Date: 2026-12-09

## Context
렌더 CPU 1차(ADR-0117) 뒤 프로파일(headless·가짜 잠금, 걷기 = 스크램블 질주, 비행 = 신주쿠 상공 180 m)에서 큰 몫은 세 가지였다.
- 그림자 패스 재질 진동(ADR-0117에서 보류).
- 객체마다 바인딩 갱신(`_update` 걷기 5.2 ms/프레임 — 그중 `updateBinding` 2.8 ms·`writeBuffer` 3.3 ms).
- 군중 속성 쓰기.

`GPUQueue.writeBuffer`를 감싸 바인딩 버퍼 쓰기를 셌다(걷기): **프레임당 1,516회·520 KiB**.
- 맨 위는 1 KiB 버퍼 13개(296회/프레임 — 296 KiB)였다. `undefined_UniformBuffer`라는 이름은 객체 그룹이 아니라 `uniformArray`다.
  재질 라이브러리 레이어 표(49층)와 나무 계절·반경·수피 표 등이다.
- three r186 원인:
  - `UniformArrayNode`는 렌더마다 `array` → 패딩 버퍼로 복사한다.
  - 그 바인딩(`NodeUniformBuffer`)은 기본 클래스 `Buffer.update()`가 늘 `true`다.
  - 그래서 `Bindings._update`가 **그리기마다 배열 전체를 writeBuffer** 했다 — 값이 그대로여도.
- 먼저 의심한 젖음 파문 시각(`envUniforms.time`, 매 프레임 바뀜)을 `renderGroup`으로 옮겨 봤다. 쓰기 수 변화가 없어 되돌렸다.

## Decision
**three 패치**(`patches/three@0.186.1.patch` — build 2개 + src `UniformArrayNode.js`·`NodeUniformBuffer.js`):
1. `UniformArrayNode.updateBuffer()`: 복사 뒤 지난번 패딩 버퍼와 비교한다. 다르면 `sanpoVersion`을 올리고 사본을 남긴다.
   렌더마다 한 번, 배열 길이만큼의 비교다.
2. `NodeUniformBuffer.update()`:
   - 배열 노드(`isArrayBufferNode`)는 바인딩이 마지막으로 올린 버전과 다를 때만 `true`를 돌려준다.
   - 다른 버퍼(`buffer()` 등 — 제자리 수정에 버전이 없다)는 기존대로 늘 `true`다.
   - 바인딩마다 자기 버전을 들고 있다 → 같은 노드를 여러 바인딩이 써도, 바뀐 뒤 처음 그릴 때 각자 한 번씩 올린다.

패치 생성:
- `pnpm patch-commit`은 사용자 경로(한글)를 8진 이스케이프한 절대 경로로 diff 머리를 써서 pnpm이 읽지 못했다.
- 그래서 원본(`pnpm patch --ignore-existing`)과 편집본을 상대 경로 `git diff --no-index`로 비교해 머리를 `a/`·`b/`로 고쳤다.
- three를 올리면 이 패치(와 ADR-0040·0086)를 다시 확인한다 — 업스트림이 바인딩 변경 추적을 넣었는지.
- 같은 패치 파일에 ADR-0122 Amendment 2(BatchedMesh 행렬·indirect 텍스처 객체별 교체 + 캐시 키에서 uuid 제거, `Batch.js`·`RenderObject.js`)가 함께 있다(2026-12-19).

## Consequences
- **바인딩 버퍼 쓰기(걷기, 같은 장면)**: 1,516 → 741회/프레임, 520 → 133 KiB/프레임. 1 KiB 배열 버퍼가 목록에서 사라졌다.
  남은 것은 객체 그룹(모델·법선 행렬 — 카메라와 함께 바뀜, three 기본 구조)이다.
- **CPU 프로파일(걷기)**: `updateBinding` 2.75 → 0.73 ms/프레임, `writeBuffer` 3.30 → 1.82 ms/프레임, 바인딩 갱신 전체 `_update` 5.17 → 3.48 ms/프레임.
- **화면**: 골든 6뷰 콘솔 오류 0. 패치 전 같은 코드와 SSIM 주택가 0.998·요요기 상공 0.997.
  메이지·오모테산도 차이는 바람 흔들림·차량 위치(잎 화소 통계 같음, 눈 확인).
- **프레임 시간 A/B는 못 했다**(2026-12-10):
  - 측정 중 사용자 Ollama(`llama-server`)가 GPU·CPU(전체의 24 %)를 같이 써서 GPU가 77 °C·757 MHz(열 감속)였다.
  - 기준 코드조차 주행 p50 53 ms·비행 41 ms로 평소의 2–3배라 비교가 의미 없었다.
  - 사용자 작업을 방해하지 않게 중단했다.
  - 이 변경은 같은 내용의 중복 업로드만 없애는 일(일만 줄어듦)이라 위 프로파일 수치로 판정한다. 프레임 시간은 다음 성능 재측정 때 같은 세션 A/B로 확인한다.
- 위험: 배열 노드의 `array`를 바꾸고도 노드 갱신(렌더마다)이 돌지 않는 경로가 있으면 올라가지 않는다.
  지금은 모든 배열 노드가 렌더마다 갱신된다(updateType RENDER) → 해당 없음. 단위 테스트는 three 내부라 두지 않고 골든·e2e로 본다.

## Alternatives
- **재질 배열을 텍스처로**: 화소마다 텍스처 표본(GPU)이 늘고 재질 코드를 크게 바꾼다 → 기각.
- **배열 값을 셰이더 상수로**: 재질 라이브러리는 첫 표시 뒤 적재라 다시 컴파일해야 한다 → 기각.
- **업스트림 수정 기다리기**: r186 고정(ADR-0011 등 의존성 정책) → 패치로 하고 버전 올릴 때 확인.
- **그림자 재질 진동(≈ 2 ms)**: ADR-0117 Alternatives(이 GPU에서 비행 p95 악화) — 그대로 보류.
