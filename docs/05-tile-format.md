# 05 — World Data Format (TKC v1 & 전역 파일)

> 파이프라인(쓰기)과 런타임(읽기)의 유일한 계약. 구현은 `@sanpo/tile-format` 한 곳에만 존재한다.
> 모든 정수/실수는 **리틀엔디언**. 모든 섹션 시작은 **16바이트 정렬**.

## 1. 퍼블리시 레이아웃 (R2 `world/<buildId>/`)
```
world.json                    월드 매니페스트 (schemas/world.schema.json)
cells.idx                     존재하는 셀 인덱스 (바이너리, §5)
L0/<ix>/<iz>.tkc              상세 셀 (256 m)
L1/<ix>/<iz>.tkc … L3/…       HLOD 셀
shared/materials/manifest.json + *.ktx2    머티리얼 라이브러리 (텍스처 배열 레이어 정의)
shared/props/<typeId>.glb     소품 프로토타입 (LOD0/1/2 포함) — M05-T03은 렌더 코드 절차 모델(ADR-0051), 파일 없음
shared/trees/<species>.glb    나무 프로토타입 + 임포스터 아틀라스 — M05-T04는 게임 해시 에셋(apps/game/src/assets/trees, ADR-0052)
(shared/characters 없음 — 보행자 팩은 게임 해시 에셋 apps/game/src/assets/characters/crowd.{json,bin,ktx2}, ADR-0057·0061)
shared/vehicles/*.glb         차량 (교통/플레이어)
global/rail.bin               전 노선 선로 스플라인·역·정차위치
global/timetables/<lineId>.json  컴파일된 운행표 (GTFS 또는 합성)
global/poi-index.json         전체 POI 목록 (지도·도감)
global/map.pmtiles            2D 지도 벡터 타일 (미니맵/전체지도 — PMTiles v3, MVT z13–16, 레이어 water·park·building·road·rail·station·place, `pnpm pipeline map` — ADR-0093)
odbl/osm-derived.gpkg         ODbL 공개용 파생 DB
credits.json                  출처 표기
```

## 2. `world.json` (요약)
```json
{
  "schema": 1, "formatVersion": 1, "buildId": "20261101-a1b2c3d-9f8e7d6c",
  "crs": { "projected": "EPSG:6677", "E0": -12000.0, "N0": -37760.0, "heightDatum": "TP" },
  "cellSize": 256, "levels": [256, 1024, 4096, 16384],
  "areas": [{ "id": "mvp-shibuya-shinjuku", "l0": { "minIx": -7, "maxIx": 6, "minIz": -17, "maxIz": 3 } }],
  "spawn": { "posWF": [-22.3, 0, 8.6], "yawDeg": 0 },
  "files": { "cellsIndex": "cells.idx", "materials": "shared/materials/manifest.json", "rail": "global/rail.bin", "map": "global/map.pmtiles", "landcover": "shared/landcover/landcover.json" },
  "createdAt": "2026-11-01T00:00:00Z"
}
```

## 3. TKC 컨테이너 구조
| 오프셋 | 타입 | 필드 |
|---|---|---|
| 0 | u8[4] | magic `"TKC1"` (0x54 0x4B 0x43 0x31) |
| 4 | u16 | formatVersion = 1 |
| 6 | u16 | flags — v1은 **항상 0**(bit0 "헤더 JSON gzip"은 예약만. reader는 0이 아니면 `flags` 오류, ADR-0017) |
| 8 | u32 | headerByteLength = N (패딩 제외 JSON 바이트 수) |
| 12 | u32 | reserved = 0 |
| 16 | u8[N] | 헤더 JSON (UTF-8), 이후 0 패딩으로 16바이트 정렬 |
| … | … | 섹션 데이터 (각 16바이트 정렬, 오프셋은 파일 시작 기준 절대값) |

헤더 JSON (`schemas/cell-header.schema.json`):
```json
{
  "cell": { "level": 0, "ix": -1, "iz": 0 },
  "buildId": "…",
  "originWF": [-256, 0, 0],
  "aabbWF": { "min": [-300, 18.2, -40], "max": [30, 231.0, 296] },
  "sections": [
    { "type": "terrain.mesh", "offset": 1024, "length": 181233, "codec": "glb", "sources": ["gsi-dem"], "hash": "xxh64:…" }
  ],
  "materials": ["asphalt_old", "sidewalk_tile_gray"],
  "stats": { "tris": 312000, "colliderTris": 41000, "instances": 3200 }
}
```
- `originWF` = `(ix*size, 0, iz*size)`. 섹션 내 위치는 **셀 로컬**(`WF − originWF`) float32 → 정밀도 확보.
- `aabbWF`는 경계를 넘는 건물을 포함한 확장 AABB (컬링·우선순위에 사용).

### 3.1 결정론·검사 규칙 (ADR-0017)
- **writer**: 헤더 JSON은 위 예시의 고정 키 순서(스키마 밖 필드 없음), `sections`는 `type` 사전순(UTF-16 코드 유닛), `sources`는 정렬·중복 제거, `codec`은 §4 레지스트리 값. 첫 섹션은 `16 + pad16(N)`, 이후 `pad16(이전 끝)`에 배치(0 패딩). 파일은 마지막 섹션 끝에서 끝난다(꼬리 패딩 없음). 헤더 길이 ↔ 오프셋은 고정점 반복으로 결정. 같은 입력 → 같은 바이트.
- **hash**: `"xxh64:" + XXH64(seed 0)` 16자리 소문자 hex(정규 big-endian 표기), 대상 = 파일에 저장된 섹션 바이트(압축 후). 로드 시 검사는 선택(`verifyTkc`, 파이프라인 validate·테스트).
- **reader** 거부 조건 → 오류 코드: 길이 < 16 또는 헤더가 파일 밖 `truncated` · 매직 `magic` · `formatVersion ≠ 1` `version` · flags ≠ 0 `flags` · UTF-8/JSON/구조 오류, 등록 타입의 코덱 불일치·중복 `header` · 오프셋 %16 ≠ 0 `align` · 헤더와 겹침, 파일 밖, 섹션끼리 겹침 `range`. `reserved`와 마지막 섹션 뒤 여분 바이트는 무시.
- **미지 섹션**: 레지스트리에 없는 `type`은 코덱 검사·색인 없이 무시(범위·정렬 검사는 적용). 추가 헤더 필드도 무시.

## 4. 섹션 레지스트리 (새 섹션은 여기 등록 후 사용)
| type | codec | 내용 | 소비자 | 레벨 |
|---|---|---|---|---|
| `terrain.mesh` | glb | 지면 메시. 속성: POSITION, NORMAL, `_SKY`(u8 0..255, 선택 — 빌드 때 구운 정점 하늘 가시도, M12-T05 ADR-0110; 없으면 렌더가 255로 채움), `_SURF`(u8: 0 asphalt,1 sidewalk,2 grass,3 soil,4 gravel,5 water,6 rail_ballast,7 plaza — L0 = PLATEAU 도로 폴리곤 1 m 래스터(차도·횡단보도 0, 보도·교통섬 1, 나머지 7), 차도 경계 삼각형 1 m·그 밖 분류 경계 ≤ 4 m(M03-T06, ADR-0031). 녹지·흙·수면·도상은 M05 데이터. HLOD는 7 고정) | render | L0–L3 |
| `terrain.height` | bin+gzip | `{u16 size=257, f32 minH, f32 step=0.01}` + `u16[size*size]` (h = minH + v*step), **minH = 모든 셀 공통 −100**(ADR-0018, 이웃 경계 u16 비트 일치), 1 m 간격, 행 우선 `[iz*size + ix]`(iz=0 북쪽 가장자리, ix=0 서쪽) | physics, 지면 질의 | L0 |
| `buildings.mesh` | glb | 파사드 클래스별 프리미티브. 속성: `_SKY`(u8 0..255, 선택 — 빌드 때 구운 정점 하늘 가시도, M12-T05 ADR-0110; 없으면 렌더가 255로 채움), `_BLDG`(u16 셀내 건물 인덱스), `_FACADE`(u8×4: class 0 오피스·1 맨션·2 주택·3 상업·4 공공·5 공업, floors, tintIdx = 건물 해시, flags bit0 상점 1층·bit1 커튼월·bit2 지붕 사진(셀 `roofs.map`, M12-T11)·상위 4비트 창 시드), UV0 = 벽: (같은 평면 묶음 시작점부터 m, 건물 최저점부터 m) / 지붕: 셀 로컬 (x, z), **TEXCOORD_1 = (벽 평면 묶음 폭 m, 건물 높이 m)**(지붕·부속물 = (0, 높이)). 벽과 동일 평면인 부속물 면은 제외(ADR-0030) | render | L0–L1 |
| `roofs.map` | bin+gzip | 지붕 사진 알베도 지도(M12-T11, ADR-0114): `{u32 'ROOF', u16 version=1, u16 px, f32 x0, f32 z0, f32 side, u32 ktxLength}` + KTX2(ETC1S sRGB + 밉, px² = 1024²). 셀 소속 사진 지붕 건물(`buildings.mesh` `_FACADE.flags` bit2)의 지붕을 위에서 본 정사각 지도 — 열 = +X(동), 행 = +Z(남), (0, 0) = 서북 모서리 (x0, z0)(셀 로컬 m), 한 변 side m. 없으면 절차 지붕 | render | L0 |
| `roads.mesh` | glb | `_SKY`(u8 0..255, 선택 — 빌드 때 구운 정점 하늘 가시도, M12-T05 ADR-0110; 없으면 렌더가 255로 채움). 보도·교통섬 윗면(성형 윗면 + 8 mm, 4 m 조각) + 연석 세로 면 + 바깥 가장자리 치마(M05-T01, ADR-0049). 머티리얼 `terrain_ground`, 속성: POSITION(u16 양자화 + 노드 이동·균일 스케일), NORMAL(i8), `_SURF`(1 보도·7 연석 콘크리트). 차도·광장은 terrain.mesh | render | L0 |
| `decals.mesh` | glb | 노면 표시 (별도 폴리곤 오프셋) | render | L0 |
| `overrides.mesh` | glb | 랜드마크(M05-T05, ADR-0053) + 옥상 설비·외부 비상계단(M05-T07, ADR-0055 — UV 0) + 교량 면·높이 계단(M05-T08, ADR-0056 — UV 0): 프리미티브 1개(머티리얼 `landmark`) — POSITION u16(노드 양자화)·NORMAL i8·TEXCOORD_0 f32(미터: 벽 = 수평 거리·건물 바닥부터 높이, 수평면 = x·z, 화면 = 시드×1000 + m)·`_LMAT` u8(랜드마크 머티리얼 16종 — 15 = FRP, render `materials/landmark.ts`). 텍스처 없음 | render | L0 |
| `props.inst` | bin+gzip | 반복 `{u16 typeId, u16 pad, u32 count, f32[count*5] (x,y,z,yawRad,scale)}` — typeId = `PROP_TYPE`(1–15 소품, 16–18 가상 간판 돌출·입간판·옥상 — M05-T06: y = 벽면·지붕 높이, 옥상 scale = 폭 / 10 m, 19–21 파사드 부착물 실외기·배관 커버·선홈통 — M12-T10: 위치 = 벽면 위 점·yaw = 벽 바깥, 실외기 scale = 크기 배율(몸체 `AC_UNIT_SIZE`), 관 scale = 위로 길이 m, 렌더 = 부착물 필드·옛 클라이언트는 무시, 추가만), **신호 3·4의 5번째 칸 = 현시 코드**(M06-T05부터 `((교차로 ID 14비트 × 64 + 연동 오프셋 칸) × 16) + 계획 × 4 + 그룹` — ADR-0062·0065, 배율 1 고정), 셀 로컬, yaw = 로컬 +Z(정면)를 `atan2(fx, fz)`로 | render (충돌 있는 소품은 파이프라인이 `collision.bin`에 프리미티브로 굽는다, ADR-0051) | L0 |
| `trees.inst` | bin+gzip | `{u32 count}` + 레코드 `{u8 species, u8 seed, u16 pad, f32 x,y,z, f32 height, f32 crownR}` — species = `TREE_SPECIES`(1–6, 0 금지), seed → yaw·색 변형. L1 셀 = 자식 L0 16개의 나무(관목 제외, L1 원점 기준, M12-T07) | render (줄기 충돌은 `collision.bin`의 원기둥, ADR-0052) | L0–L1(L1은 미구현) |
| `collision.bin` | bin+gzip | §6 JCOL 포맷 | physics | L0 |
| `nav.bin` | bin+gzip | M06-T03(ADR-0063): `u32 'NAVT', u16 version=1, u16 tileCount` + 반복 `{i16 tx, i16 tz, u32 len, u8[len] Detour 타일(dtCreateNavMeshData, **WF 좌표**, 타일 = floor(WF/64)), 0 채움 4바이트 정렬}` + `u32 crossCount` + 반복 `{u32 id, f32 a[3], f32 b[3], f32 halfWidth, u32 보행 신호 코드 \| 0xFFFFFFFF}`(36 B, WF). 폴리곤 area 1 보도·2 생활도로·3 횡단·4 보행로, flags bit0 걷기·bit1 횡단 | sim | L0 |
| `lanes.bin` | bin+gzip | 차선 그래프 §7 | sim | L0 |
| `lights.bin` | bin+gzip | `{u32 count}` + `{u8 kind, u8 schedule, u16 kelvin, f32 x,y,z, i8x2 dirOct, u16 lumen, f32 range}` | render | L0 (L1은 발광 마스크) |
| `audio.json` | json+gzip | `{zones:[{kind, polygonLocal:[[x,z]…], y0, y1}], emitters:[{kind, pos}]}` | audio | L0 |
| `meta.json` | json+gzip | `{buildings:[{gmlId, usage, height, storeys, name?}], pois:[…], placeNames:[…], signals:[…]}` | ui, sim | L0 |
| `hlod.mesh` | glb | 병합·단순화 메시 (건물+지형), `_FACADE` 유지. **자식 셀 16개 영역 분할 = 정점 속성 `_CHILD`(u8, 0..15)** (자식 인덱스 = (iz%4)*4 + (ix%4), 음수는 양의 나머지) — 머티리얼별 프리미티브 1개: 지형(`terrain_ground`: POSITION·NORMAL·`_SURF`·`_CHILD`, 자식 패치마다 네 변 스커트) → 건물(`facade_default`: POSITION·NORMAL·TEXCOORD_0·`_FACADE`·`_CHILD`). 렌더는 셀당 draw 2개 + 자식별 표시·페이드 uniform(ADR-0024). 모든 프리미티브가 한 노드 변환(u16 균일 양자화) 공유. HLOD `_FACADE.flags` = `점등 단계(0–15) \| 창 시드 << 4` | render | L1–L3 |

- `glb`: glTF 2.0 바이너리, `EXT_meshopt_compression` + `KHR_mesh_quantization`. 텍스처는 포함하지 않고 `extras.materialId`로 shared 머티리얼 참조.
  **런타임 디코더(streaming 워커)가 받는 부분집합**(ADR-0022): 메시 1개를 가리키는 노드 1개(이동 + **균일** 스케일, 회전·행렬 없음),
  프리미티브 `mode` = TRIANGLES, 속성 `componentType` i8/u8/i16/u16/u32/f32, meshopt `ATTRIBUTES/TRIANGLES/INDICES`(+ 필터), 압축 안 된 뷰는 BIN chunk.
  HLOD 자식 그룹은 정점 속성 `_CHILD`(구 `extras.child`도 디코드는 한다). 이 밖의 glb는 `unsupported` 오류 → 파이프라인 writer(`tools/pipeline/src/lib/gltf.ts`)를 바꿀 때 함께 확인.
- `gzip`: 런타임은 `DecompressionStream('gzip')`로 디코드(워커).
- 소비자가 모르는 섹션 타입은 무시(전방 호환).

## 5. `cells.idx`
`magic "TKCI"`, `u32 count`, 레코드 16 B × count, 정렬(level, iz, ix):
`{u8 level, u8 pad, i16 ix, i16 iz, u16 flags, u32 byteLength, u32 hash32}`
- flags bit0 = 수작업 오버라이드 포함, bit1 = 역/철도 포함.
- `byteLength` = .tkc 파일 바이트 수, `hash32` = .tkc 파일 전체의 XXH64(seed 0) **하위 32비트**(`tkcHash32`).
- reader: 파일 길이는 정확히 `8 + 16·count`(부족 `truncated`, 초과 `range`), 레코드는 엄격 오름차순(위반·중복 `corrupt`).
- 클라이언트는 부팅 시 1회 로드(MVP 약 400 레코드 ≈ 6 KB) → 존재하지 않는 셀 요청 방지, 크기 기반 대역폭 예측.

## 6. JCOL (collision.bin) 포맷
```
u32 magic 'JCOL', u16 version=1, u16 shapeCount
repeat shapeCount:
  u8 kind (0=triMesh,1=box,2=capsule,3=cylinder,4=convexHull)
  u8 layer (physics ObjectLayer, 08-physics.md §3)
  u8 material (0 concrete,1 asphalt,2 metal,3 glass,4 wood,5 grass,6 soil,7 tile)
  u8 flags (bit0 = oneSided stairs ramp proxy — 데이터: 교량 계단 triMesh(위를 향한 면, 계단 + 평평한 착지판, M05-T08 ADR-0056), bit1 = climbable, bit2 = escalator — layer SENSOR 박스, 로컬 +Z = 진행 방향, ADR-0044)
  f32 pos[3], f32 quat[4]          (셀 로컬)
  kind 0/4: u32 vCount, u32 iCount, f32[vCount*3], u32[iCount]  (4는 iCount=0)
  kind 1: f32 halfExtents[3]; 2: f32 halfHeight, radius; 3: f32 halfHeight, radius
```
- 건물 삼각 메시는 셀당 1개로 병합(삼각형별 머티리얼 ID는 `u8[triCount]` 부가 배열로 확장 예정 → v2).
- 보도 윗면(M05-T01): layer 1 TERRAIN·material 7 tile triMesh 청크(건물 청크 뒤) — 높이장(보도 안쪽 = 기준면 D)보다 0.15 m 위, 착지점 탐색·걷기가 이 면을 쓴다.
- 셰이프 헤더 32 B(모든 배열 4바이트 정렬). reader 거부: 미지 kind·kind 4의 iCount ≠ 0·iCount %3 ≠ 0·인덱스 ≥ vCount·비유한 실수(`corrupt`), 길이 부족(`truncated`, 배열 할당 전 검사). 끝 여분 바이트 무시.

## 7. lanes.bin
v2(M06-T05, ADR-0065 — v1은 생산자 없이 폐기):
```
u32 'LANE', u16 version=2, u16 pad
u32 nodeCount; nodes: {u32 key, f32 x,y,z}                 // key = 글로벌 노드 해시(교차로 안 노드·셀 경계 포털 — 셀 간 같은 키 = 같은 노드)
u32 laneCount; lanes: {u32 id, u32 fromNode, u32 toNode, u8 kind(0 road,1 connector,2 bus), u8 turn(0 straight,1 left,2 right),
                       u8 speedKmh, u8 laneIdx(0 = 연석 쪽), u32 signal(정지선 신호 코드 | 0xFFFFFFFF), u32 ptOffset, u16 ptCount, u16 widthCm}
u32 pointCount; f32[pointCount*3]                           // 셀 로컬(M06-T06부터 점 간격 ≤ 4 m — y = 지면 표본)
```
- 레코드 크기: node 16 B, lane 28 B. `fromNode/toNode` = 이 청크 **nodes 배열 인덱스**(ADR-0017). `ptOffset/ptCount` = 점(xyz 3 float) 단위 범위.
- 신호 코드 = `((교차로 ID 14비트 × 64 + 연동 오프셋 칸) × 16) + 계획 × 4 + 그룹`(ADR-0065 — props.inst 신호 기둥·nav.bin 횡단과 같은 코드).
- reader 거부: 노드 인덱스 ≥ nodeCount, 점 범위 초과, 비유한 좌표(`corrupt`), 길이 부족(`truncated`), 버전 ≠ 2(`version`).

## 9. global/rail.bin
v1(M07-T01, ADR-0070) — 셀이 아니라 빌드 전역 파일(`world.json files.rail`), gzip:
```
u32 'RAIL', u16 version=1, u16 pad, u32 jsonBytes, 메타 JSON(UTF-8, 공백으로 4바이트 정렬)
u32 pointCount; f32[pointCount*3] 표본 WF xyz(레일 윗면 중심선); f32[pointCount] 제한속도 m/s; u8[pointCount] 플래그(1 터널·2 교량·4 승강장 옆)
```
- 메타 = `{ lines: [{id, name{ja,en}, color, kind, rideable, maxSpeedKmh, gaugeM, formation{cars, carLengthM}}], tracks: [{id, line, heading, ptOffset, ptCount, lengthM, stepM, stops: [{station, s, side 'L'|'R', platformLengthM}]}], stations: [{id, name, posWF, mvpEdge}] }`.
- 선로 표본 k의 s = k × stepM(0.5 m, 마지막 = lengthM). 점 순서 = 진행 방향(좌측통행 — 같은 노선 두 선로 중 북행 = 서쪽). 정차 s = 편성 중심이 오는 승강장 가운데, side = 문 쪽(진행 방향 기준).
- reader 거부: 매직·버전, 잘림, 메타 JSON 오류(`header`), 선로 표본 범위·정차 s ∉ [0, 길이]·미지 노선/역·비유한 값(`corrupt`).
- M07-T04(ADR-0073, 추가 필드 — v1 유지): 메타 `platforms: [{id(OSM), ringXZ(닫힌 고리 WF xz), topY(레일 윗면 + 1.1)}]`, 정차 `platform`(번호), 노선 `thirdRail?`. 옛 파일 = `platforms: []`.

### 9.1 global/timetables (M07-T02, ADR-0071)
`<lineId>.json`(스키마 `schemas/timetable.schema.json`, 타입 tile-format `TimetableFile`) + `index.json`(`{schema 1, lines[{line, file, source, approximate, trips}]}`).
- `{schema 1, line, source 'synthetic'|'gtfs', approximate, routes[{id, name{ja,en}, color}], calendars[{id, days['weekday'|'saturday'|'holiday'], trips[]}]}`.
- trip = `{id, route, track, dir, cars, carLengthM, from, to, enterS, exitS, stops[{station, s, arrS, depS}]}` — s = 편성 중심 선로 위치(m), 시각 = 운행일 0시 기준 초(04:00 경계, 24:00 넘김).
- 운동 = core `tripLegs(선로 제한속도, step, from, to, stops.s)` 곡선: 구간 0은 enterS, 구간 i는 정차 i−1 depS에서 출발(도착 뒤 depS까지 정차). from < 첫 정차 = 진입 속도로 들어옴, = 시발.

## 8. 버전 정책
- 포맷 비호환 변경 → `formatVersion` 증가 + ADR + 런타임은 단일 버전만 지원(구 빌드 즉시 폐기).
- 섹션 추가는 호환 변경 (formatVersion 유지).
- `@sanpo/tile-format`에 인코더/디코더 round-trip 테스트 필수 (`14-testing-perf.md §1`).
