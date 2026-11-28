# ADR-0027: 공유 머티리얼 라이브러리 — KTX2 배열 크기·지연 적재·셰이더 규칙 (M03-T01)
- Status: Accepted
- Date: 2026-09-29

## Context
07 §4는 `shared/materials`의 KTX2 배열(albedo/normal/ORM) 1024² 레이어를, 14 §2는 초기 다운로드 ≤ 60 MB를 정했다(M03 시작 시 staging 59.8 MB).
32개 CC0 재질(ambientCG)을 1024² 3장 모두로 인코딩하면 albedo ETC1S 6.3 MB + normal UASTC 29.2 MB + ORM UASTC 20.3 MB = **55.8 MB**였다.

## Decision
1. **원천**: ambientCG 1K-JPG zip(CC0) 32종 — 목록 `content/materials/library.json`(레이어 순서 = 배열 인덱스, 끝에만 추가), zip sha256은 `data/sources.lock.json`
   `ambientcg.sha256`(파일별 맵, `--update-lock`일 때만 기록), 출처는 `content/ATTRIBUTION.json` `ambientcg-<asset>`(자산마다). 유리는 텍스처 없이 절차 셰이더(T05).
2. **크기**: albedo **1024²** ETC1S(sRGB, qlevel 255) / normal·ORM **512²** UASTC(RDO λ 1.0/2.0 + zstd 19), 모두 밉맵. 결과 **18.0 MB**(6.3 + 7.0 + 4.7),
   GPU(BC7 트랜스코드) 67.1 MB ≤ 400 MB. 512² 근거: 2.5 m 타일에서 ≈ 5 mm/texel — 보행 시점에서도 법선·거칠기 디테일은 충분, 다운로드는 1/4.
3. **지연 적재**: 첫 표시(스폰 whenReady) 뒤 `render.loadMaterials(world.json files.materials)` → 초기 다운로드 예산에 들어가지 않는다. 텍스처 전에는 manifest의
   레이어 평균색(`avgColor`·`avgOrm`)으로 그린다. 픽스처(world-mini)는 텍스처 없음.
4. **재컴파일 없는 교체**: 셰이더는 부팅 선컴파일 때 1×1 자리표시 `DataArrayTexture`로 만들고, 적재 후 `TextureNode.value`만 바꾼다(바인딩 형식 동일).
   **자리표시에도 최종과 같은 샘플러 필터(LinearMipmapLinear·이방성 8)**를 준다 — three는 텍스처 필터로 샘플러를 고르므로 다르면 교체 후 LOD가 어긋날 수 있다.
5. **셰이더 규칙**: 그룹 → 레이어 범위는 uniform 배열(`MATERIAL_GROUPS` 13종 고정 순서, 파이프라인 group 이름과 1:1 — `materials.test.ts`가 대조).
   건물 해시는 `_bldg`(≤ 65535)만 varying으로 넘기고 프래그먼트에서 반올림 → 셀 시드(per-object uniform, 0..4095)와 **uint로 결합**한다.
   큰 float(시드 × 65536)를 varying으로 보간하면 삼각형 안에서 값이 흔들려 픽셀마다 다른 레이어·타일 크기가 골라져 심한 노이즈(미분 폭주)가 생긴다(실측).
6. **도구**: 파이프라인 이미지에 KTX-Software 4.4.2(deb, sha256 고정) + ImageMagick(apt, ORM 채널 패킹). 결과 캐시 `data/derived/materials/<hash>`
   (library + 인코더 인자 + toktx 버전), `--build-id`면 `data/build/<id>/shared/materials/`로 설치 → publish가 함께 올린다. validate가 manifest 스키마·크기·KTX2 헤더를 검사.

## Consequences
- 32레이어 인코딩 ≈ 2.5 min(캐시 후 0 s). 레이어 추가 = library.json 끝에 추가 + `--update-lock` + 재인코딩(해시가 바뀜).
- normal·ORM 512²가 근접 매크로 촬영(포토모드)에서 부족하면 해당 그룹만 1024² 두 번째 배열로 분리(ADR 갱신).
- 금속면은 환경 반사(M03-T02) 전까지 금속도 상한 0.3(검게 보임 방지) — T02에서 해제.

## Amendment (2026-11-29, M12-T09 — 일본 외장재 확장)
- **"끝에만 추가" 폐기 → 그룹 연속**: 셰이더는 그룹을 `[start, count]` 범위(첫 인덱스·개수)로 고르므로 같은 그룹 레이어는 배열에서 연속이어야 한다.
  기존 그룹에 레이어를 넣으려면 library.json을 그룹별로 재정렬한다(인덱스는 manifest `groups`로만 참조되고 월드 셀에 레이어 인덱스가 구워지지 않으므로 안전).
  `parseLibrary`와 validate가 연속을 검사한다. 재정렬·추가는 레이어 평균색을 바꾸므로 S1 실측 tint(ADR-0111)를 다시 계산하는 전체 월드 재빌드가 따른다.
- **그룹 추가 = `MATERIAL_GROUPS` 끝에 + 대체 그룹**: 새 그룹(`stone`)은 core `MATERIAL_GROUP_FALLBACK`에 옛 그룹(`concrete`)을 적는다 —
  `materialGroupRange`가 옛 manifest(그 그룹 없음)에서 대체 범위를 주므로 새 코드 + 옛 월드 = 예전과 같은 레이어 선택(코드 배포와 월드 publish 순서 무관).
- 32 → 49층(ambientCG CC0 17종: 타일 +5, 미장 +3, 사이딩 +3, 금속 +2, ALC +1, 석재 +3). `MAX_LAYERS` 64 그대로.
- **정수비 직사각형 맵**(ambientCG 2:1 — Concrete034·WoodSiding009 등 5종)은 `-resize N×N!`로 짧은 축이 2배 늘어났다 → 짧은 축으로 이어 붙여 정사각형(`squareArgs`, 캐시 해시 `PREP_VERSION` 2). tileM = 원본 긴 변.
- library.json 새 필드(manifest로 전달, 파이프라인 tint 고르기용 — ADR-0111 Amendment 2): 최상위 `layerSeed`(파사드 레이어 해시 오프셋), 레이어 `measuredOnly`(원색 계열 — 실측 전용, 그룹 전체가 전용이면 parse 오류).

