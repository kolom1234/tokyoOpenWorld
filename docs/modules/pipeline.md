# tools/pipeline (데이터 빌드 CLI)
Layer: — | Depends: core, geo, tile-format, @gltf-transform/*, meshoptimizer, earcut, ajv, saxes, proj4, recast-navigation, @dgreenheck/ez-tree, @aws-sdk/client-s3 + 외부 바이너리(nusamai, GDAL, osmium, toktx) | 실행: Docker 이미지

## Purpose
원천 공간데이터 → 정규화 → 파생 → TKC 셀/HLOD/전역 파일 → 검증 → R2 퍼블리시. 재현 가능·증분·셀 병렬.
상세: `docs/04-data-pipeline.md`, 포맷: `docs/05-tile-format.md`.

## CLI
`pnpm pipeline <fetch|normalize|derive|build|hlod|rail|materials|characters|validate|publish|gc|fixture|all> --area <id> [--cells …] [--jobs N] [--force] [--env dev|prod]`
철도(M07, ADR-0070 — `cli-rail.ts`): `fetch --source ksj-n02|odpt-tokyometro [--update-lock]`(N02 zip → sha256 → GeoJSON, ODPT 키 = 환경 변수 `ODPT_CONSUMER_KEY` — 값은 기록 안 함, 없으면 "키 대기" 경고), `normalize --layer rail`(osmium → data/normalized/rail/osm-rail.ndjson.gz), `build`가 global/rail.bin + 시간표 + 셀 선로 메시를 함께, `rail --build-id`(전역만 다시), `timetables --build-id <id> [--gtfs <line>=<dir|zip>]`(rail.bin으로 시간표만 — ADR-0071, 간격·운행일 위반 = 실패), 수락 `checks/rail-photo.ts <buildId> [yamanote]`(컨테이너).

## Files
```
src/cli.ts                      명령 파서(구현: normalize --area --cells --layer plateau|terrain|all --source --reader --plateau-layer bldg|tran|brid|frn; build --area --cells --build-id; validate --build-id)
src/context.ts                  경로·설정·로거·캐시 키
src/readers/plateau/{index,types,codes,geometry,citygml-sax,citygml-sax-state,citygml-assemble,nusamai}.ts  (ADR-0007)
src/readers/dem.ts              GSI FGD DEM xml(zip 멤버 스트림) → Float32 타일 + EPSG:6668 VRT (M01-T03)
src/readers/{osm,rail,boundary,wikidata}.ts
src/stages/fetch.ts normalize-*.ts   (normalize-plateau.ts, normalize-terrain.ts 구현)
src/checks/terrain-gsi.ts       수락 검증: dem_1m vs GSI 표고 API(네트워크, CI 제외)
src/spike/{plateau-spike,spike-metrics}.ts   M01-T02 A/B 비교 스파이크(재현용 보존)
src/stages/derive/{roads,sidewalks,curbs,terrain-shape,markings/*,props/*,lanes,navmesh,rail/*,audio-zones,lights,collision(건물 충돌: 용접 → simplify 0.3 m → ≤ 2500 삼각형 청크 JCOL, M04-T02 ADR-0042), facade-params,pois}.ts
src/stages/build/dem-window.ts   dem_1m.tif 창 읽기(gdal_translate -srcwin, 영역 밖 여유 샘플은 가장자리 복제) + 셀별 259² 창 (M01-T05)
src/stages/build/heightfield.ts  terrain.height(공통 기준 −100 m·0.01 m) (M01-T05)
src/stages/build/terrain-rtin.ts RTIN 정확 오차 단순화 + 경계 강제 (M01-T05, ADR-0018)
src/stages/build/terrain-mesh.ts terrain.mesh(float32 POSITION, int8 NORMAL, _SURF, _SKY — 하늘 가시도 = sky-cell·sky-visibility 1 m DSM 지평선, M12-T05) (M01-T05; `_SURF` 경계 RTIN 세분 — 차도 1 m·그 밖 4 m, M03-T06)
src/stages/build/surface-class.ts `_SURF` 분류 격자: 셀+8이웃 정규화 도로(roads/<cellId>.ndjson.gz) → 257² 스캔라인 래스터(M03-T06, ADR-0031)
src/stages/build/buildings-mesh.ts buildings.mesh(u16 POSITION·균일 scale, _BLDG, _FACADE, UV0, TEXCOORD_1) + meta.buildings (M01-T05, M03-T04). 지붕 사진(M12-T11, ADR-0114): `roofs --prep`(cli-roofs — derive/roof-map 래스터·보정·채움 → toktx) → build/roof-photos가 `roofs.map` 섹션(cell-extras)·`_FACADE.flags` bit2
src/stages/build/facade-params.ts  용도·높이·층 → `_FACADE`(class·tint·상점·커튼월·창 시드, L0·HLOD 공용, ADR-0030) 실측(M12-T06): facade-tint `loadFacadeMeasures`가 등록되면 PLATEAU 텍스처 벽 색 → Lab 최근접 tintIdx(재질 레이어 평균 × 팔레트 예측, core facade-table)·유리 비율 → 커튼월(`cli-facades.ts` `facades --prep`). 측정 없는 건물 = `hashFacadeTint`(실측 전용 레이어면 같은 그룹 다음 tint, M12-T09). hlod/l1-trees: L1 trees.inst(M12-T07).
src/stages/build/wall-planes.ts    벽 평면 군집(방향 1°·15 cm → u 원점·폭 공유)·벽과 동일 평면 부속물 판정
src/stages/build/manifest.ts     buildId·world.json (M01-T05)
src/stages/build/assemble.ts     셀 TKC 조립 + 영역 빌드(cells.idx·world.json) (M01-T05)
src/stages/timetables/{compile,synthetic,gtfs-read,gtfs,index}.ts  시간표(M07-T02, ADR-0071) → global/timetables (+ validate-timetables.ts); build/rail-buildings.ts 선로 위 건물 충돌 제외(M07-T04, ADR-0073) + build/rail-walls.ts 선로·승강장 구간 벽 잘라내기(L0·L1, ADR-0075) + build/rail-platform-align.ts 섬식 승강장 공유 선로 레일 높이 맞춤(M07-T06, ADR-0081) + 정차 승강장 우선 `stations[].preferPlatforms`(derive/rail/platforms.ts `trackStops(…, prefer)`, ADR-0082) + validate-stations.ts `validate`의 `stations`(access.json 도착점 ↔ 탑승 정차 승강장 고리·여유 1.2 m·높이, ADR-0082); stages/audio/{library,fetch,ffmpeg,analyze,loop,steps,run}.ts `audio`(M09-T04, ADR-0079) + derive/audio-zones.ts 셀 audio.json
src/stages/hlod/far-buildings.ts  FarBuilding(중심점·OBB·y0·높이·면적·용도) + 줄 형식 + nightFlags (M02-T04, ADR-0024)
src/stages/hlod/tokyo23-lod1{,.worker}.ts  23구 zip `unzip -p` 스트림 → 워커 스레드 → L2 버킷(data/derived/far-buildings)
src/stages/hlod/dem-far.ts        標高タイル dem_png z14 받기(manifest) → WF 8 m 원경 격자, farDemHeight
src/stages/hlod/child-split.ts    childKeys, 자식 지형 패치(RTIN + 스커트), MeshStream, encodeHlod(머티리얼별 프리미티브 + `_CHILD`)
src/stages/hlod/boxes.ts          OBB 박스·블록 매스 기하 / l1.ts(용접 + meshopt simplify) / l2.ts(buildFarLevel) / l3.ts / run.ts(예산 재시도·cells.idx 병합)
src/stages/validate-hlod.ts       HLOD 예산·자식 그룹 검사
src/lib/{geom2d,png}.ts           볼록 껍질·최소 면적 사각형 / 최소 PNG 디코더
src/lib/{zip,mesh-lookup}.ts      최소 ZIP 읽기(저장·deflate) / 삼각형 메시 xz 높이 조회(1 m 버킷)
src/stages/derive/{grid,roads,terrain-shape,edge-burn,curbs,sidewalks,footprints}.ts   M05-T01(ADR-0049): 1 m 창 도구(원반 오프셋 최근접·마스크 평균·쌍선형) / 도로 래스터(차도·보행·없음)·벡터 색인 / 지형 성형(차도 경사·보행 띠·비도로 섞기·건물 평탄화·RTIN 허용 오차) / 바깥 가장자리 새기기 / 연석·치마 변 분류(0.15·0.5·1.0 m 탐침) / 보도 윗면(earcut + 4 m 조각) / 건물 지면 발자국
src/stages/build/roads-mesh.ts   roads.mesh(보도 윗면 + 연석 + 치마, u16 위치) + 보도 윗면 콜라이더, 바깥 가장자리 지형 맞춤
src/stages/validate-roads.ts     `validate`의 `road gaps`(교차로 50곳 < 2 cm, 연석 아래 틈) — CLI가 오류로 올린다
src/stages/validate-props.ts     `validate`의 `props on road`(ADR-0068): L0 지상 소품이 PLATEAU 차도 폴리곤 위(건물 발자국 제외, 보도 없는 길가 ≤ 1 m 허용)·보도 위 길가 기둥이 연석 < 0.3 m면 오류 — `derive/props/curb.ts`(settleSite·behindCurb)와 같은 판정
src/stages/map/                 `map --build-id`(M10-T03, ADR-0093): collect(정규화 건물 바닥 링·OSM 도로·공원·물·빌드 rail.bin 철도·역·places 지명 점) → tiles(경위도 → 메르카토르 z13–16, 자르기·단순화·정수화 → MVT) → index(global/map.pmtiles + map-report.json) + `odbl.ts`(M11-T05 ADR-0097 — global/odbl/: OSM 정규화 피처 전부 GeoJSONSeq·보정·README, publish 대상)
src/stages/areas/               `normalize --layer areas`(M10-T02, ADR-0092): shapefile(shp·dbf Shift_JIS) → names(町丁 분리·한자 숫자·이체자 ケ/ヶ·KEN_ALL 읽기) → kana(로마자·한글) → normalize(places.json) → assign(셀 meta placeNames, meta sources += estat-small-area·japanpost-kenall) · stages/poi/ = `poi-wikidata`(Wikidata 라벨·별칭·P625 → content/poi/wikidata.json)·`poi-review`(위키백과 본문과 최장 공통 부분 문자열·n-gram·홍보 문구 → content/poi/review.json) — M10-T04 ADR-0094
src/stages/normalize-osm.ts      `normalize --layer osm`(M05-T02, ADR-0050): lock osm-kanto(sha256 스트림) → osmium extract·tags-filter·export GeoJSONSeq → WF → data/normalized/osm/<cell>.ndjson.gz(OsmRecord {id, geom, rings(xz), tags, source})
src/stages/derive/markings/{common,crosswalk,lanes,stopline,text,index}.ts   노면 표시: 1 m 칸 데칼 띠(지형 + 2 cm, 셀 소유) / 일본식 횡단보도 / 차선(좌측통행·폭 행진) / 정지선(신호·stop) / 「止まれ」 획 폰트 / 조립·통계
src/stages/build/decals-mesh.ts  decals.mesh(road_marking, u16 위치, `_PAINT`)
src/checks/{markings-photo,photo-tiles}.ts   GSI z18 사진 대조(검증 전용): 끝 측면 맞춤 지표, osm|osm-raw|plateau, PHOTO_DEBUG·PHOTO_DUMP·PROFILE_PRINT(ADR-0058 — z18 참값 오차 중앙값 0.8 m)
src/readers/plateau/frn-markings.ts   frn LOD3 道路標示(1xxx) saxes 리더 → MarkingRecord {id, function, polygonsWF}(M06 사전 2)
src/stages/derive/markings/{plateau,corrections}.ts   PLATEAU 横断歩道·停止線 우선(줄무늬/영역, 경계 변 방향, OSM 덮임 대체) · OSM 횡단 보정(content/markings)
src/stages/derive/props/{context,signals,signal-sites,poles,points,vending,linear,wires,index}.ts   거리 소품(M05-T03, ADR-0051): 카탈로그·배치 문맥(셀 소유·표면 높이·예산) / 신호(교차로 건너편 왼쪽·보행 양끝, 현시 코드 = 5번째 칸 — signal-sites: 1020 묶음 교차로 ID·OSM 차도 방향 봉우리 2개 그룹·signal-plans.json 사이트 계획, M06-T02, ADR-0062) / 전신주(선 id 시드 정거장)·전선 경간 / OSM 점 / 자판기(가상 브랜드, 길가 벽) / 가드 파이프·맨홀 / 전선 리본(중심선 + `_OFF`) / 조립(우선순위·예산 5k)
src/stages/build/props-cell.ts   셀 소품: 표면 높이(보도 윗면·지형)·교차부·건물 발자국 → buildProps → props.inst(gzip)·콜라이더·전선
src/stages/build/area-reader.ts  영역 빌드 입력(셀별 ndjson.gz, 8-이웃 캐시)
src/stages/build/overrides/{spec,geom,shell,parts,figures,index}.ts   랜드마크 오버라이드(M05-T05, ADR-0053): content/overrides/<id>/meta.json 읽기(LMAT) / 메시 스트림·도형 / PLATEAU 셸 재머티리얼(cuts 띠 자르기) / 부품(상자·원기둥·압출·난간·참도 띠·벽 화면) / 도리이·개 동상 / 셀 조립·renderSkip·수락 검사(수평 ≤ 0.5 m·높이 ≤ 1 m)·overrides.mesh
src/stages/build/overrides/rooftops.ts   옥상 설비·외부 비상계단(M05-T07, ADR-0055): 가장 큰 평지붕에 塔屋·물탱크·실외기 무리·난간·안테나(gmlId 시드, LOD2 옥상 부속물 있으면 생략), 8–22 m 건물 짧은 변 바깥 지그재그 철골 계단 — overrides.mesh(UV 0)
src/stages/derive/stairs.ts      교량 계단(M05-T08, ADR-0056): PLATEAU 상판(decksOf·deckHeightAt) + OSM 지상 계단 중 상판에 닿는 것(높이 차 0.5–10 m·경사 ≤ 45°) → StairSpec(아래 → 위, 상판 가장자리에서 자름 cutAtDeck, 착지판 landingOf), walkwaysOf(셀 계단 + 이웃 포함 걷어내기 통로)
src/stages/build/overrides/{bridges,carve}.ts   교량 면(overrides 스트림 UV 0 + 정밀 지면 충돌) / 계단 메시(챌면 ≤ 0.20 m·옆 판·손스침·착지판) + 램프 프록시 triMesh(flags bit0) + 옆 벽 박스 / 계단 통로 안 교량 면 버림·위 끝 문을 가로지르는 면 자르기
src/stages/build/cell-stats.ts   셀 빌드 통계(CellBuildStats, 로그 — overrides.details)
src/stages/signage/{raster,brand-generator,atlas,run}.ts   `pnpm pipeline signage`(M05-T06, ADR-0054): 글리프 윤곽 래스터라이저 / 가상 브랜드 생성·실존 대조(content/signage) / 타일 배치·색 합성 아틀라스 / Noto Sans JP(lock) → apps/game/src/assets/signage/{atlas.png, signage.json}
src/stages/derive/props/{signs,attach}.ts   간판 배치(돌출 상자 열·입간판·옥상 광고탑, 상업 용도 길가 변) — props.inst PROP_TYPE 16–18 / attach = 파사드 부착물(M12-T10, ADR-0113): 주택(3–13 m) 실외기 1–3(지면 받침·2층 브래킷)·배관 커버·선홈통, 잡거 빌딩(상업·업무 6–25 m) 2층 이상 실외기 열(뒤·옆 55 %, 길가 20 % — 돌출 간판 1.4 m 피함)·세로 배관 커버 — props.inst 19–21, 높이 = core facadeFloors(창 아래), 비상계단 변(`overrides/rooftops.ts fireEscapeSite`)·벽 앞 막힘 제외, 지면 실외기 = 사유지 + 충돌 상자, 별도 셀 예산(catalog `budget.maxAttachmentsPerCell` 4,000), 나무 피함 대상 아님(props-cell)
src/stages/derive/vegetation.ts · derive/trees/{species,place,street,fill,index}.ts   녹지 `_SURF` 잔디 / 나무 배치(OSM 점·열, 규칙 가로수, 녹지 격자, 수종, 줄기 콜라이더, 셀 4k) — M05-T04 ADR-0052
src/stages/trees/{generate,leaf-atlas,impostor,run}.ts · src/cli-assets.ts   `pnpm pipeline trees`(ez-tree 수종 → GLB, 자체 잎 아틀라스, CPU 반팔면체 임포스터 → apps/game/src/assets/trees) / 에셋 CLI(materials·avatar·trees)
src/stages/characters/{source,fbx,tga,rig,mesh,pose,atlas,prepare,player,crowd,run}.ts  `characters`(ADR-0057, 컨테이너 — toktx): content/characters/catalog.json → Rocketbox(커밋 고정 URL, sha256 lock `rocketbox`) FBX(three FBXLoader)·TGA → 리그 23뼈(얼굴→머리, 편 손 굽기)·LOD(meshopt)·클립(제자리·자연 속력·6 s 반복 자르기)·아틀라스(사분면, 마스크 축소 + 번짐) → apps/game/src/assets/characters/(avatar-rb.glb·.ktx2 + 군중 팩 crowd.{json,bin,ktx2} — crowd.ts·crowd-encode.ts: 정점 스트림·LOD 인덱스 meshopt, 팔레트 half 뼈-우선 meshopt, 12층 KTX2, M06-T01)
src/stages/materials/{library,fetch,encode,run,interiors,interior-rooms}.ts  `materials`(M03-T01, ADR-0027; 실내 큐브맵 8방 × 6면 광선 추적 → interiors.ktx2 M03-T05, ADR-0034): content/materials/library.json(같은 그룹 연속 — parse가 검사, M12-T09 49층·`layerSeed`·레이어 `measuredOnly` → manifest) → ambientCG zip(sha256 lock, `--update-lock`) → ImageMagick(리사이즈·ORM 패킹) → toktx KTX2 배열 3장 + manifest → 캐시 data/derived/materials/<hash> → `--build-id` 설치(shared/materials)
src/stages/validate-materials.ts  manifest 스키마(schemas/materials.schema.json)·파일 크기·KTX2 헤더·그룹 일관성·그룹 연속(없으면 건너뜀)
interiors.ts  trees/*  characters/*  signage/*  timetables/*  map-tiles.ts   (미구현)
src/stages/validate.ts validate-seams.ts   스키마(ajv)·해시·예산·이웃 경계 검사 → report.{json,md} (M01-T05)
src/stages/fixture.ts fixture-plateau.ts   tests/fixtures 생성: world-mini(buildArea 2×2 → validate → 복사 + ATTRIBUTION), plateau-mini(CityGML 원문 발췌·DEM 창·스냅샷), `plateauMiniSnapshot` (M01-T07, ADR-0019)
src/stages/publish/{publish,uploaders,targets}.ts   publish·gc(ADR-0026): 파일 수집(tkc·index·world.json·shared/materials, M03-T06)·검증 → 업로드(s3 SigV4 / api REST, 동시성 16·재시도) → manifest → HEAD 검증 → KV(CURRENT/BUILDS/BUILD_FILES); 대상 = apps/worker/wrangler.jsonc
src/lib/sigv4.ts                AWS SigV4(헤더 서명, 테스트 벡터 일치)
src/lib/{gltf,triangulate,mesh-ops,polygon,spline,raster,hash,parallel,ndjson-gz}.ts   (gltf·triangulate·polygon·ndjson-gz·raster 구현)
scripts/golden-geo.py
scripts/repro-build.sh          같은 컨테이너에서 build 2회 → sha256 비교 → validate
Dockerfile                      Node 24.21.0 + GDAL 3.13.3 + nusamai 0.1.19 + KTX-Software 4.4.2 (sha256 고정) + ImageMagick
docker/run.sh                   컨테이너 실행(저장소 → /work, node_modules는 이름 있는 볼륨; `--install` 최초 1회)
```

## PlateauReader (ADR-0007: citygml-sax 채택)
```ts
interface PlateauReader { readonly name: 'nusamai' | 'citygml-sax'; read(file: string, opts: { sourceId: string }): AsyncIterable<NormalizedFeature> }
type NormalizedFeature = BuildingRecord | RoadRecord;   // 필드: docs/04-data-pipeline.md §4.2 표, 정의: readers/plateau/types.ts
createPlateauReader(impl = 'citygml-sax'); parseCityGmlString(xml, sourceId)   // 후자는 테스트·픽스처용
createCityGmlSaxReader().readChunks(asyncIterableOfStrings, { sourceId })       // 스트림 입력(unzip -p)
normalizePlateau({ sources: [{ sourceId, rawRoot }…], cells, outDir, reader, log, layers? })  // → data/normalized/{buildings,roads,bridges,markings}/<cellId>.ndjson.gz (layers 기본 bldg·tran·brid·frn — frn은 道路標示만)
                                                                                // 소스들을 한 버킷으로, 같은 메시 파일명은 앞 소스만(都 pref 판 = 메시 단위)
```
- 원천 배치: `data/raw/<sourceId>/<zip>` + `data/raw/<sourceId>/extracted/{udx,codelists,…}`.
- 실행: `tools/pipeline/docker/run.sh node tools/pipeline/src/cli.ts normalize --layer plateau --source plateau-shibuya --cells L0_-1_0,…`

## Terrain (M01-T03)
```ts
normalizeTerrain({ rawDir, outDir, boundsWF, log })   // → data/normalized/terrain/dem_1m.tif (+ writeTerrainMeta → dem_1m.json)
gridOfBounds(b): PrjGrid                              // 픽셀 (col,row) 중심 = (eMin+col, nMax−row) m, 경계 양끝 정점 포함
```
- 순서: DEM1A(bilinear) → 결측만 DEM5A(cubic) → 잔여 결측 `gdal raster fill-nodata`(200 px, 넘으면 실패). 범위 = `--cells` 합집합 또는 area 전체.
- 원천 zip은 풀지 않고 필요한 3차 메시 멤버만 `unzip -p`. 작업 파일은 `data/normalized/terrain/work/`(실행마다 재생성).
- 실행: `docker/run.sh node tools/pipeline/src/cli.ts normalize --layer terrain` → `node tools/pipeline/src/checks/terrain-gsi.ts`

## Build / Validate (M01-T05, ADR-0018)
```ts
buildArea({ area, cells, buildId, normalizedDir, outDir, plateauSources, log, dem?, props?, overrides? }): Promise<CellBuildStats[]>  // → data/build/<buildId>/{world.json,cells.idx,L0/<ix>/<iz>.tkc}; props = readCatalog(repoRoot)(CLI build·world-mini, plateau-mini 스냅샷은 없음), overrides = readOverrides(repoRoot)(CLI build만, cells.idx flags bit0)
buildCell({ key, buildId, window, buildings, metaFallbackSources }): Promise<{ tkc, stats }>
rtinTriangulate(h, n /*2^k+1*/, maxError): Uint32Array;  buildTerrainGeometry(w) / encodeTerrainMesh(g);  buildBuildings(records, originWF, renderSkip?)  // renderSkip = 렌더에서만 뺄 gmlId(충돌·meta 유지)
overrideCell(set, records, originWF, groundAt): Promise<{ glb, aabbLocal, tris, renderSkip, collider, landmarks, checks }>  // 허용 초과 시 throw
encodeGlb(mesh) / decodeGlb(bytes)   // lib/gltf.ts, meshopt + KHR_mesh_quantization
makeBuildId(repoRoot, date?)  // YYYYMMDD-<git7>-<lock8>, SOURCE_DATE_EPOCH 존중
validateBuild(dir, schemasDir, lockIds): Promise<ValidateReport>;  writeReport(dir, r)  // report.json + report.md(셀 표)
```
- 실행: `docker/run.sh node tools/pipeline/src/cli.ts build --cells …` → `… validate` / 픽스처: `… fixture [--only world-mini|plateau-mini]` / 재현성: `docker/run.sh sh tools/pipeline/scripts/repro-build.sh --cells …`
- 섹션: terrain.mesh·terrain.height(sources gsi-dem), buildings.mesh(건물 source), meta.json(건물 source, 없으면 영역 PLATEAU 소스). 셀 AABB = 지형 ∪ 건물(mm 바깥 반올림).

## HLOD (M02-T04, ADR-0024)
```ts
extractTokyo23({ zipPath, sourceId, extent, derivedDir, log, workers? });  fetchDemTiles(rawDir, extent, log) → manifestSha;  resampleFarDem(rawDir, extent) → FarDem
runHlod({ area, buildId, normalizedDir, derivedDir, outDir, levels, log, overrides? }) → HlodCellStats[]   // L1(영역 부모)·L2/L3(hlodExtentWF) TKC + cells.idx 병합
buildL1(key, { l0Buildings, dem1m, farDem, far, overrides? }, ratio);   // overrides = 랜드마크를 L0와 같은 셸·부품으로(대체 건물 대신, ADR-0068)
  buildFarLevel(key, far, dem, params)  // → ChildGeometry[16] → encodeHlod
```
- 실행: `docker/run.sh node tools/pipeline/src/cli.ts hlod-prep [--step buildings|dem] [--workers 14]` → `build` → `hlod --build-id <id>` → `validate`. 원경 지면 분류(M12-T04, ADR-0109): `docker/run.sh pnpm pipeline landcover --prep`(osmium — `stages/hlod/landcover.ts`: 분류·칠하기 순서 녹지 → 물 → 선로 → 도로·해면·16 m 비율 PNG) → `pnpm pipeline landcover --build-id <id>`(`cli-landcover.ts` — shared/landcover + world.json + ODbL README 고지, Node만).
- 예산: L1 3e6 B, L2/L3 2e6 B(10진). 초과 시 L1 비율 × 0.6ⁿ, L2/L3 박스 × 0.6ⁿ·매스 격자 × 2(≤ 4회).

## Publish (M02-T06, ADR-0026)
- `node tools/pipeline/src/cli.ts publish --build-id <id> --env dev|prod [--set-current] [--verify-url https://<worker>/world] [--uploader s3|api]` — 호스트에서(CLOUDFLARE_API_TOKEN, 선택 R2_ACCESS_KEY_ID/SECRET). `current --env dev|prod [--build-id <id>]`(M11-T06, `cli-release.ts`·`stages/publish/current.ts`) — 활성 빌드 포인터 보기/바꾸기(롤백 = 직전 buildId, 퍼블리시된 빌드만 — `BUILDS:v<fv>` 목록, publish 직후 목록 읽기가 옛 값이면 `BUILD_FILES:<id>`(경로 ≥ 1, 경고 로그, ADR-0026 Amendment 1), 재업로드 없음). staging 리허설 반영 4–13 s.
- `… publish --verify-only --verify-url …`(Worker HEAD 전수 검증, `Accept-Encoding: identity`), `… gc --env dev [--apply]`.

## Invariants
- 모든 단계 결정론(정렬·시드). 같은 입력 → 같은 바이트.
- 셀 경계 규칙(04 §6) 준수. 건물 분할 금지.
- 산출 섹션마다 `sources[]` 기록, lock에 없는 소스 사용 시 실패.
- 원천/산출 파일은 git에 넣지 않음(예외: tests/fixtures ≤ 5 MB).
- 외부 바이너리 버전은 Dockerfile에서 고정, 실행 전 `--version` 검사.

## Tests
픽스처 셀 빌드 스냅샷 해시, 경계 이음새 검사, 폴리곤·스플라인 유틸 단위 테스트.
현재: `test/hlod.test.ts`(자식 분할 합집합·예산·박스 외향·매스 피복·simplify 25%·PNG/dem_png·OBB), `test/build-terrain.test.ts`(RTIN 오차 상한·면적·경계 정점, 이웃 셀 높이장 u16·메시 경계 정점 완전 일치, 결정론), `test/fixtures.test.ts`(커밋된 world-mini validate·4 이음새·ATTRIBUTION 스키마, plateau-mini normalize→build 2회 동일 + `expected.json` 스냅샷), `test/build-cell.test.ts`(건물 속성·양자화 오차·외향 법선, 영역 빌드 → validate 무오류·lock 위반 검출, 2회 빌드 바이트 동일), `test/dem.test.ts`(FGD DEM 파싱·startPoint·결측 종류, 격자 정렬, 1A/5A 병합), `test/citygml-sax.test.ts`(합성 CityGML: 면 종류·속성·UV·LOD 선택·도로 기능·교량 brid 테마면), `test/stairs.test.ts`(상판·계단 명세 — 상판에 닿는 것만·45°·자름·착지판·소유, 챌면 ≤ 0.20·램프 프록시 위를 향함·옆 벽, 통로 면 버림·위 끝 난간 자르기), `test/polygon.test.ts`(클리핑 이음새·보간, gzip 헤더 고정). `test/props-derive.test.ts`(전주 한쪽·간격·셀 무관 정거장·전선 5가닥, 신호 보행·차량 좌측, 가드 파이프 횡단 틈, 맨홀 차도, 예산 절단, 자판기 길가·정면, props.inst 왕복). `test/signal-sites.test.ts`(1020 조각 묶음 ID 안정·그룹·코드 비트, 비스듬한 교차로 두 방향, 단일로 4 m 격자). `test/overrides.test.ts`(띠 자르기, 셸 오차 0·renderSkip(충돌·meta 유지), 벽 화면 0.305 m, 높이 허용 초과 실패, 부품 셀 소유·충돌, 도리이·동상 치수, content 명세 순서·중복 거부).

## Status
M01-T02: PLATEAU 리더(SAX) + normalize(건물·도로) + 컨테이너. M01-T03: DEM → dem_1m.tif. M01-T05: build(지형·건물·meta) + validate(스키마·해시·예산·이음새). M01-T07: fixture.
M02-T04: hlod-prep(23구 원경 건물·標高タイル) + hlod(L1–L3) + validate HLOD 검사, normalize 다중 소스. 미구현: fetch, derive, 도로/충돌/인스턴스 섹션, publish, 증분 캐시(`data/build/.cache`), 정확도 샘플·report.html, HLOD 항공사진 지면색.

## Gotchas
- 호스트 pnpm node_modules(Windows 정션)는 리눅스 컨테이너에서 깨짐 → `docker/run.sh`가 볼륨으로 가림. 컨테이너 pnpm은 `--store-dir` 고정(안 하면 저장소 루트에 `.pnpm-store/` 생성).
- nusamai 기본 출력 CRS는 EPSG:4979(타원체고) → A안 비교 시 `--epsg 6697` 필수. ogr2ogr GeoJSON 좌표는 기본 소수 7자리(≈1 cm).
- GSI DEM 2025판은 `srsName="fguuid:jgd2024.bl"`. 수평은 JGD2011과 같아 EPSG:6668로 취급, 표고는 2025 개정 기준(PLATEAU JGD2011 도로면 대비 중앙값 +0.05 m — 무시 가능).
- 호스트에서 `data/build/**`·`data/normalized/**` Read·조회는 deny → 결과 확인은 컨테이너 명령(gdalinfo·`validate`의 report.md) 출력으로.
- `buildPlateauMini`는 `readDemWindowFiles`/`writeDemWindowFiles`(dem-window.ts)로 GDAL 없는 DEM 창을 쓴다. 스냅샷의 gzip 섹션 해시는 해제 바이트 기준.
- 바인드 마운트 I/O가 느려 첫 실행(cold)이 2배 가까이 느리다(스파이크 20.9 s vs warm 11.1 s). 컨테이너 날짜는 UTC → KST 오전 9시 전 buildId 날짜는 전날.
