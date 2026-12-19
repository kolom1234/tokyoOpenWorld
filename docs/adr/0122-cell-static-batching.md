# ADR-0122: 렌더 CPU 3차 — 셀 정적 메시 배치(BatchedMesh 페이지), 1단계 = L0 지형·도로·노면 표시·전선
- Status: Accepted (1단계 2026-12-12, 2단계 = Amendment 1 2026-12-13, 노드 빌드 공유 = Amendment 2 2026-12-19)
- Date: 2026-12-12

## Context
- 렌더 CPU가 프레임의 대부분이다(ADR-0100·0117·0119). 2026-12-12 headless CDP 프로파일(스크램블 질주, 2560×1440 High): 메인 스레드 ≈ 17 ms/프레임 중 렌더 파이프라인 15.5 ms(그림자 4.8 ms).
  비용은 한 함수에 몰리지 않고 three의 객체당 경로(바인딩·노드 갱신·캐시 키·컬링)에 퍼져 있다 — 드로우 1회 ≈ 30–90 µs.
- 드로우 분류(three `_renderObjectDirect` 감싸기, 중첩 렌더 제외 배타 시간, 계측 오버헤드 포함):

  | 대상(걷기) | 호출/프레임 | ms/프레임 |
  |---|---|---|
  | L0 본 패스(건물·랜드마크·데칼·지형·도로) | 62 | ≈ 3.8 |
  | L0 그림자(건물·랜드마크) | 42 | ≈ 1.8 |
  | HLOD L1–L3 | 76 | ≈ 2.3 |

  신주쿠 상공 180 m도 L0 본 패스 62·그림자 61·HLOD 57회. 셀 정적 메시가 프레임 드로우(≈ 320회)의 60 %다.
- 셀 메시는 (슬롯, 머티리얼)마다 모든 셀이 같은 속성 형식이고 색인은 Uint32다(실측 덤프). 셀 재질은 `positionWorld`·`uv`만 쓴다.
  객체별 uniform은 두 가지뿐: HLOD 페이드(`onObjectUpdate` vec4 × 4)·파사드 지붕 지도(`roofMap` vec4). `cellSeed`는 더는 재질이 읽지 않는다.

## Decision
1. **three `BatchedMesh` 페이지**(`scene/batch-page.ts` — `CellBatchPage`): 렌더 객체 1개가 여러 셀을 그린다. WebGPU 백엔드는 보이는 셀마다 `drawIndexed(firstInstance = i)`만 반복하고, 컬링(셀 경계 구 — 그림자 카메라 포함)·앞→뒤 정렬은 페이지 `onBeforeRender`가 패스마다 한다.
   - 정점·색인 구간 = `scene/range-alloc.ts`(first-fit, 해제 때 이웃 병합) — r186 `addGeometry`는 뒤에만 붙이고(`optimize` 전까지 빈자리 재사용 없음) `setGeometryAt`은 색인을 getX/setX로 옮기고 예약 꼬리를 0으로 채워서, 둘 다 쓰지 않고 `_geometryInfo`를 직접 쓴다(r186 내부 필드 — three를 올리면 재확인).
   - 복사 = 속성 `TypedArray.set` + 색인에 정점 시작을 더하는 루프, 올릴 범위 = 그 셀 구간만(`addUpdateRange`). 원본 셀 배열은 GPU에 올리지 않고 버린다.
2. **페이지 풀**(`scene/cell-batch.ts`): 고정 용량 페이지 여러 장 — 가득 차면 새 페이지(재할당·압축 없음), 빈 페이지는 종류당 1장만 남긴다(페이지마다 노드 캐시 키가 달라 — 행렬 텍스처 uuid — 다시 만들면 노드 빌드가 다시 든다).
   형식(`layoutKey` — 이름·배열 타입·성분 수·정규화·색인)이 다르거나 한 페이지보다 큰 셀은 개별 메시로(옛 경로 그대로).
3. **1단계 종류** = 객체별 uniform이 없는 L0: `l0-ground`(지형·도로 — 같은 `terrain_ground`라 한 종류), `l0-marking`, `l0-wire`. 용량은 실측 셀 크기로(지형+도로 ≈ 6셀, 표시·전선 ≈ 15–25셀/페이지).
4. **원점 재설정** = 인스턴스 행렬(이동)만. **부팅 대기**(M06 사전 4) = 대기 중 추가된 인스턴스를 숨겼다가 `commitStaged`에서 보이고, `compileStaged`는 실제 페이지를 묶음으로 잠깐 옮겨 노드·파이프라인을 만든다. `precompileBase`는 빈 페이지로 GPU 파이프라인(같은 WGSL)을 미리 만든다.
5. **A/B 스위치** `RenderConfig.cellBatching`(기본 true, `?batch=0`) — 같은 빌드에서 렌더 CPU를 비교한다. `RenderStats.batches`(페이지·인스턴스·용량·사용 MB).

## Consequences
같은 월드 `20261201-86b5612-8d96b9f4`, 로컬 dev(port 5199), headless 실제 GPU Chrome 2560×1440 High, 가짜 Pointer Lock, `?batch=0` ↔ 기본을 같은 세션에서 번갈아.
- **드로우(걷기, 본 패스)**: 지형·도로·데칼 33.5회/프레임 → 페이지 3–5개(지면 페이지 수 + 표시 1 + 전선 1). `stats.drawCalls`(GPU 그리기 수)는 그대로.
  같은 회차 안 이 범주의 객체 처리 시간(계측 포함): 1.12 / 1.45 → 0.40 / 0.41 ms/프레임 — 실제 ≈ 0.5–0.8 ms/프레임 절감(메인 스레드 ≈ 17–25 ms의 3–4 %).
- **프레임 시간 A/B**는 기계 흔들림(같은 설정끼리 17.7 ↔ 24.8 ms, 회차마다 데워짐)보다 작아 판정하지 못했다 — 위 범주 시간으로 판정.
- **순간이동(시부야 → 신주쿠 3.4 km, 25 s)**: 첫 구현은 > 100 ms 프레임이 끔 2·4회 → 켬 10·9회로 **나빠졌다**.
  원인 = three r186 WebGPU가 4바이트 맞춤이 안 되는 속성(법선 Int8×3)을 갱신할 때마다 **배열 전체를 정점 단위로 다시 늘려 복사**(`updateAttribute` 2.8 ms/프레임 평균).
  → 페이지가 3성분 8·16비트 속성을 처음부터 4성분으로 갖고 복사 때 늘린다(`pagedItemSize`). 뒤: > 100 ms 끔 4·6 / 켬 5·6, > 50 ms 14·17 / 17·16 — 같은 수준.
  새 페이지는 노드 빌드(≈ 0.2 s, 페이지마다 캐시 키가 달라서)가 들어 지면 페이지를 ≈ 11셀(1M 정점·5.2M 색인 ≈ 44 MB)로 키웠다 — 걷기 1–2장, 순간이동 뒤 +1장.
- **메모리(스크램블 걷기)**: 페이지 용량 57–64 MB·사용 40–48 MB(CPU 사본과 GPU 버퍼 각각). 셀 원본 배열은 GPU에 올리지 않고 버려 사용분은 전과 같고, 차이 = 빈 용량.
- **화면**: 골든 core 4뷰 SSIM(끔 대비) 주택가 0.998·요요기 상공 0.995·스크램블 0.987–0.992·신주쿠 0.982–0.989 — 같은 코드 반복과 같은 범위(ADR-0117: 0.982–0.998).
  차이 이미지 = 보행자·차량·영상 화면 프레임·나무 바람뿐, 지면·도로·노면 표시는 같다. 콘솔 오류 0.
- e2e(WebGL2·SwiftShader — BatchedMesh는 WebGL 백엔드에서 다른 그리기 경로) 19/19, 단위 테스트 1,115 통과(`test/cell-batch.test.ts` 8개 추가).
- 남은 큰 몫(2단계): L0 파사드·랜드마크 본 패스 28회 + 그림자 42회(≈ 3.5 ms 계측), HLOD 57–76회(≈ 2.3 ms). 페이지 첫 노드 빌드는 부팅 대기 컴파일이 실제 페이지를 미리 만들고, 그 뒤 새 페이지만 든다.

## Alternatives
- **렌더 번들(BundleGroup)**: 녹화 시점 카메라로만 컬링(ADR-0100) — 기각.
- **셀 안 슬롯 병합만**(지형+도로처럼 같은 머티리얼): 셀당 1회만 준다(걷기 ≈ 9회) — 셀 사이 병합이 근본.
- **한 페이지 + 키우기(`setGeometrySize`)**: 커질 때마다 전체 복사·GPU 버퍼 재생성(≈ 100 MB면 수십 ms 멈춤) — 고정 페이지 여러 장으로.
- **색인 오프셋 대신 baseVertex**(three 백엔드 패치): WebGL2 코어에 baseVertex가 없다 — 오프셋 루프(≈ 20만 색인 < 0.5 ms)로 충분.
- **파사드·랜드마크·HLOD도 지금**: 객체별 uniform(roofMap·페이드)을 인스턴스 데이터 텍스처(배치 id = `batchIndirectIndex`)로 옮기고, 파사드 깊이 프리패스 쌍둥이·그림자 캐스터·HLOD 디더 변형 전환을 함께 바꿔야 한다 → 2단계(다음 PR).

## Amendment 1 (2026-12-13): 2단계 — L0 파사드·랜드마크·HLOD 배치
### Decision
1. **종류 추가**: `l0-facade`(buildings × facade_default — 그림자 드리움), `l0-landmark`(overrides × landmark — 그림자 드리움), `hlod-facade`·`hlod-ground`(hlod × facade_default·terrain_ground — 레벨 L1–L3 공용, 그림자 없음).
   용량(실측 셀 크기): 파사드·랜드마크 1M 정점·2M 색인(≈ 25셀·54 / 37 MB), HLOD 파사드 2M·2.6M(≈ 20셀·74 MB), HLOD 지면 1M·4.7M(≈ 40셀·42 MB).
2. **인스턴스 데이터 텍스처**(`materials/instance-data.ts`): 객체별 uniform(`onObjectUpdate`)을 페이지마다 RGBA32F `DataTexture`(가로 = 인스턴스당 vec4 수, 세로 = 인스턴스)로.
   셰이더 `instanceVec4(slot, fallback)` = 그리는 객체가 이 텍스처를 가진 페이지면 `textureLoad(slot, batchIndirectIndex)`, 아니면 원래 uniform — 노드 빌드가 페이지마다 따로라(r186 캐시 키에 `_matricesTexture.uuid`) 빌드 때 `builder.object`로 고른다.
   파사드 `roofMap`(1 vec4)은 정점에서 읽어 flat varying, HLOD 페이드(4 vec4)도 정점에서 한 번 계산해 varying(픽셀마다 텍셀 읽기 없음).
   원천 Vector4(roof-maps·hlod-switch가 제자리에서 바꾼다)는 핸들 `userData`에 달리고, renderPrep(`batches.sync()` — HLOD 페이드·지붕 층 갱신 뒤)이 바뀐 값만 텍스처에 쓴다(바뀌면 4 KB 재업로드).
3. **쌍둥이**(`scene/batch-twin.ts` — `BatchTwin`): 주 페이지의 정점·색인 버퍼·기하 정보·행렬 텍스처·인스턴스 데이터를 함께 쓰고 머티리얼만 다른 두 번째 렌더 객체.
   파사드 깊이 선패스 = mirror(같이 보임, renderOrder −1), HLOD 디더 변형 = swap(인스턴스마다 불투명 페이지 ↔ 디더 쌍둥이 — `CellSet.syncHlodMaterials`가 `setAlt`).
   보이기·컬링 결과(indirect 텍스처·multiDraw 배열)는 따로 둔다 — 같은 패스에서 한 indirect 텍스처를 두 객체가 다른 내용으로 올리면 나중 업로드가 앞 draw를 덮는다(`queue.writeTexture`는 그 패스 submit보다 먼저 실행).
   보이는 인스턴스가 없는 쌍둥이는 객체째 숨긴다(빈 렌더 객체도 패스마다 ≈ 8 µs — 디더 쌍둥이는 대부분 비어 있다). `compileStaged`는 컴파일 동안만 보이게 한다.
4. **구간 업로드**(`scene/batch-upload.ts`): 셀 하나의 정점·색인 구간을 매핑된 스테이징 버퍼(`mappedAtCreation`)에 담아 `copyBufferToBuffer` 한 번 + submit — three 갱신 범위(`queue.writeBuffer`)를 쓰지 않는다.
   GPU 버퍼가 아직 없으면(첫 렌더 전) three가 만들 때 CPU 배열 전체를 올린다. WebGL2·three가 늘려 둔 속성·4바이트 맞춤이 아닌 구간은 three 경로.

### Consequences
같은 조건(월드 `20261201-86b5612-8d96b9f4`, 로컬 dev 5199, headless 실제 GPU Chrome 2560×1440 High, 가짜 Pointer Lock, `?batch=0` ↔ 기본 번갈아).
- **렌더 객체 호출/프레임**(three `_renderObjectDirect`): 걷기 330 → 175(그림자 95 → 58, 본 패스 210 → 91), 신주쿠 상공 180 m 319 → 156(그림자 113 → 55, 본 패스 181 → 76). `stats.drawCalls`(GPU 그리기 수)는 그대로.
- **메인 스레드 작업/프레임**(CDP 프로파일 합 − `submit`·`getCurrentTexture` 대기 − 유휴): 걷기 12.45 / 11.38 → 8.69 / 8.60 ms, 상공 12.29 / 11.83 → 8.89 / 8.37 ms — **≈ −3.3 ms(−28 %)**.
  이 기계는 GPU·합성 대기(`submit` 7–15 ms)에 묶여 프레임 시간 A/B(걷기 20.8 / 25.1 ↔ 23.5 / 25.2, 상공 22.4 / 22.7 ↔ 21.2 / 22.4 ms)는 흔들림 안 — 렌더 CPU가 병목인 기기(사용자 노트북 production p50 33 ms)에서 효과가 난다.
- **GPU**(`?gpuTiming=1`): 프레임 6.2–8.4 ms(흔들림 ±1 ms), 장면 패스를 같은 회차 후처리 패스로 정규화하면 +2–14 %(≈ +0.2–0.4 ms) — 정점마다 행렬 4·indirect 1텍셀 읽기(three BatchNode).
- **순간이동(스크램블 → 신주쿠 서쪽 ≈ 3 km, 25 s)**: 첫 구현은 > 100 ms 프레임이 끔 3·4회 → 켬 10·7회로 **나빠졌다**. 원인 둘:
  ① 셀 데이터가 개별 메시의 `mappedAtCreation` 버퍼 생성(MB당 ≈ 0.2 ms) 대신 three 갱신 범위 `queue.writeBuffer`(이 환경 MB당 ≈ 9 ms, 한 번 최대 218 ms)로 갔다 — 25초 동안 +107 MB → 메인 스레드 +440 ms. → 4번 구간 업로드: writeBuffer 110–128 MB(끔 108–121 MB, 나머지는 다른 시스템), 스테이징 135 MB를 15–18 ms에.
  ② 새 페이지·쌍둥이의 첫 노드 빌드(페이지마다 캐시 키가 달라서 ≈ 0.2–0.3 s).
  뒤(번갈아 3회씩): > 100 ms 끔 6·6·6 / 켬 7·6·5회, 최대 302–459 / 416–434 ms, > 50 ms 11–20 / 13–17회 — 같은 수준. 긴 작업(> 50 ms) 메인 스레드 합 끔 522 / 켬 400 ms(노드 빌드 256 / 300 ms).
- **메모리**: 순간이동 뒤 신주쿠 서쪽(225 인스턴스) 페이지 11장·용량 455 MB·사용 350 MB(CPU 사본과 GPU 버퍼 각각). 사용분은 개별 메시와 같고 빈 용량 ≈ 105 MB가 늘었다(예산 JS 힙 ≤ 1.5 GB·GPU ≤ 2.0 GB 안).
- **화면**: 골든 core 4뷰 SSIM(끔 대비) 주택가 0.998·스크램블 0.987·신주쿠 0.980·요요기 상공 0.995(지붕 사진 포함) — 1단계와 같은 범위. 차이 이미지 = 보행자·차량·영상 화면·나무 바람·TAA 잡음뿐.
- 남은 몫: 페이지·쌍둥이를 새로 만들 때의 노드 빌드. three BatchNode가 행렬·indirect 텍스처를 객체별 갱신으로 읽고 캐시 키에서 uuid를 빼면(three 패치) 페이지가 노드 빌드를 공유한다 — 순간이동이 끔과 같은 수준이라 미뤘다.

### Alternatives
- **HLOD 디더를 한 페이지에서**(늘 alphaHash): discard가 깊이 쓰기를 늦춰 원경 겹침 비용이 커진다(ADR-0039) → 쌍둥이 swap.
- **디더 전환 때 셀을 다른 페이지로 옮기기**: HLOD 셀 ≈ 10만 정점을 페이드마다 복사·업로드 → 쌍둥이(같은 버퍼, 보이기만).
- **쌍둥이가 indirect 텍스처까지 공유**: 같은 패스의 두 업로드가 겹쳐 앞 draw가 뒤 내용으로 그려진다(위 3) → 컬링 결과는 따로.
- **three BatchNode 패치로 노드 빌드 공유**: 효과가 크지만 three 내부(텍스처 바인딩 갱신·이전 프레임 행렬) 패치가 넓다 — 남은 몫으로.

## Amendment 2 (2026-12-19): 페이지 노드 빌드 공유 — three 패치
### Context
- three r186은 BatchedMesh의 행렬·indirect 텍스처를 셰이더 노드에 **값으로 굽고**(`batch()` → `textureLoad(batchMesh._matricesTexture)`), 렌더 객체 캐시 키에 `_matricesTexture.uuid`를 넣는다.
  → 같은 머티리얼·속성 형식의 페이지도 페이지마다 노드 빌드(메인 스레드 ≈ 0.2–0.3 s)를 따로 한다. 순간이동처럼 페이지·쌍둥이가 새로 생기면 그 빌드가 긴 작업이 됐다(Amendment 1: 긴 작업 400 ms 중 빌드 300 ms).
- three 바인딩은 렌더 객체마다 복제되고(`NodeBuilderState.createBindings`), 텍스처 바인딩은 갱신 때 노드의 `.value`를 읽어 바뀌면 바인드 그룹을 다시 만든다(`NodeSampledTexture.update` → `reset()` → generation 불일치).
  객체 갱신(`OnObjectUpdate`)은 그리기마다 바인딩 갱신보다 먼저 돈다(`NodeFrame.updateNode` OBJECT = 매번).

### Decision
1. **three 패치**(`patches/three@0.186.1.patch` — build 2개 + src `nodes/accessors/Batch.js`·`renderers/common/RenderObject.js`):
   - `batch()`: 행렬·indirect 텍스처 노드를 만들고 `OnObjectUpdate`가 그리는 객체의 `_matricesTexture`·`_indirectTexture`로 `.value`를 바꿔 끼운다. 이전 프레임 행렬(속도 벡터)도 객체별 텍스처(`getPreviousData`)를 같은 방식으로.
   - `RenderObject.getCacheKey`: BatchedMesh는 `_matricesTexture.uuid` 대신 고정 `'batch,'`(배치 색 텍스처는 여전히 구워지므로 그 uuid는 남긴다).
2. **인스턴스 데이터**(`instanceVec4`)도 같은 방식 — 빌드 때 고른 텍스처 노드의 `.value`를 `OnObjectUpdate`가 그리는 페이지의 `instanceData`로.
   규칙: 배치 페이지 머티리얼은 객체별 텍스처를 노드에 굽지 않는다(같은 종류 페이지가 빌드를 공유한다).
3. 각 렌더 객체는 늘 같은 페이지를 그리므로 바인드 그룹 재생성은 그 객체의 첫 그리기 한 번뿐이다(두 번째부터 `.value` = 바인딩의 텍스처).

### Consequences
같은 조건(월드 `20261201-86b5612-8d96b9f4`, 로컬 dev 5199, headless 실제 GPU Chrome 2560×1440 High, 가짜 Pointer Lock, `?batch=0` ↔ 기본 번갈아 3회).
- **순간이동(스크램블 → 신주쿠 서쪽, 25 s)**: 배치 노드 빌드 0회(끔은 개별 메시 빌드 9회, 최대 136–197 ms). > 100 ms 프레임 끔 8·6·3 / 켬 4·2·2회, > 50 ms 36·32·42 / 19·22·19회, 최대 375–519 / 108–271 ms, 프레임 수 1,104–1,226 / 1,318–1,357.
  Amendment 1(패치 전)은 켬이 끔과 같은 수준이었다(6·6·6 / 7·6·5회) — 이제 켬이 낫다. 프로파일 긴 작업(> 50 ms) 합 183 ms(패치 전 켬 400 ms·끔 522 ms), 노드 빌드 없음.
- **정상 상태**(이번 회차는 기계가 CPU에 묶여 `submit` 대기 0.4–3 ms): 걷기 프레임 끔 22.0·21.3 → 켬 18.0·18.5 ms, 메인 작업 20.8·20.0 → 16.1·13.7 ms. 상공 17.9·25.3 → 17.8·17.6 ms(끔 회차 흔들림).
- **화면**: 골든 core 4뷰 SSIM(끔 대비) 주택가 0.998·스크램블 0.980·신주쿠 0.979·요요기 상공 0.997 — 차이 이미지 = 보행자·차량·영상 화면·나무뿐, 건물·지면은 같다(행렬·인스턴스 데이터가 페이지를 바꿔도 맞다).
- **측정 주의**: Claude 앱 브라우저 창에 같은 게임 탭이 떠 있으면 GPU를 나눠 써서 headless 측정이 수 배 느려진다(켬 25초 266프레임) — 측정 전에 그 탭을 닫는다.
- three를 올리면 이 패치를 다시 확인한다(업스트림 `Batch.js`·`RenderObject.getCacheKey` — ADR-0119 패치와 같은 파일).

### `pnpm perf` A/B (2026-12-20 — 1·2단계 + Amendment 2 production 뒤)
같은 월드·로컬 dev 5199, 경로 3종 40 s(14 §2), `PERF_QUERY=batch=0` ↔ 기본 번갈아 3쌍(15:51–16:12 UTC, 회차마다 기계가 데워져 둘 다 느려짐).
- 프레임 p50 ms(켬 / 끔, 쌍 순서): 도보 19.8·23.8·24.3 / 17.1·20.9·21.0 · 주행 20.4·22.9·23.5 / 22.8·22.0·22.6 · 비행 10.3·9.6·20.9 / 13.2·13.8·17.9.
  p95: 도보 30.8·31.3·34.4 / 34.7·28.7·34.9 · 주행 32.6·32.3·36.9 / 32.7·34.1·44.4 · 비행 47.0·47.5·35.4 / 35.6·37.8·35.3(비행 p99 186·234·65 / 152·171·82).
  render 시스템 평균(CPU + GPU 대기): 도보 +1.6·+2.9·+1.9 · 주행 −2.7·+0.3·−1.0 · 비행 −0.1·−0.4·−0.3 ms.
- **도보는 3쌍 모두 켬이 느리다(p50 +2.7–3.3 ms)**. 도보만 `PERF_GPU_TIMING=1` 2쌍: 장면 패스 비중 끔 39.7·41.1 % → 켬 48.0·47.4 %(다른 패스가 같다고 보면 장면 패스 GPU ≈ +35 %), p50 21.4·22.0 → 26.6·24.7 ms.
  → 도보(GPU에 묶인 경로)에서는 장면 패스 GPU 증가가 CPU 이득보다 크다. 원인 후보(미확인): 객체 거리 정렬이 페이지 원점 하나로 묶여 지면·노면·파사드 사이 앞→뒤 순서가 깨짐(덮어 그리기), 정점마다 indirect·행렬(4텍셀)·인스턴스 데이터 텍스처 읽기, 3성분 속성 4성분 패딩.
- 드로우콜 수는 같다(켬 272–373 / 끔 272–367): three r186 WebGPU 백엔드는 BatchedMesh도 인스턴스마다 `drawIndexed`를 낸다. 줄어드는 것은 렌더 객체·바인딩 CPU 일뿐이다.
- **JS 힙 최대 켬 1,239–1,349 / 끔 691–815 MB(≈ +530 MB)**: 페이지가 용량 전체 TypedArray를 CPU에 들고 있다(11페이지 용량 492.5 MB·사용 348 MB — 추정 원인). 예산 1,536 MB 안이지만 여유 ≈ 190 MB.
- 예산 대비(켬, 첫 회 전체 측정 = `docs/generated/perf-latest.md`): 프레임 p50·p95·메인 p95·초기 다운로드는 여전히 초과, 물리·sim·힙·GPU 메모리·스트리밍 정지·첫 표시(11.46 s)는 안. 포토 DOF 첫 켜기 5,509 ms(기준 4,800 — 12-08에도 6,683, 셰이더 컴파일 흔들림).

### Alternatives
- **페이지를 미리 많이 만들어 두기**: 빌드 수는 그대로이고 빈 GPU 버퍼만 는다.
- **빌드를 유휴 시간으로 미루기**(compileAsync 선빌드): 새 페이지 생성 시점이 순간이동 한가운데라 미룰 곳이 없다.
- **한 종류 = 한 페이지(키우기)**: Amendment 1 이전 기각 사유와 같다(전체 복사·버퍼 재생성).
