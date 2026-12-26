# 02 — Tech Stack (버전 고정표)

> 기준일 2026-09-27에 npm 레지스트리에서 확인한 버전. `package.json`에는 **정확한 버전(^ 없이)** 으로 고정하고,
> 업그레이드는 태스크 단위로 한 패키지씩 수행 + 골든뷰/성능 테스트 통과 후 이 표를 갱신한다.

## 1. 런타임 (브라우저)
| 영역 | 선택 | 버전 | 라이선스 | 근거 |
|---|---|---|---|---|
| 렌더러 | **three.js `WebGPURenderer`** + TSL | 0.186.1 (+ `patches/` — 역-Z GTAO ADR-0040, 병렬 선컴파일 ADR-0086, 균일 배열 변경 시만 업로드 ADR-0119, BatchedMesh 페이지 노드 빌드 공유 ADR-0122 Amendment 2, 합친 그리기·이전 행렬·그림자 alphaTest·스테이징 갱신 ADR-0124, 유니폼 묶음당 쓰기 1회·조명 키·`attributeArray()` 원소 수 ADR-0126, MRT 패스 컨텍스트 공유·그림자 파이프라인 비동기 ADR-0129) | MIT | WebGPU 기본 + WebGL2 자동 폴백, TSL 노드 셰이더가 양쪽 백엔드 공통. r186 기준 `SunLight`(CSM), `ClusteredLightsNode`, `SSGINode`, `SSRNode`, `GTAONode`, `TRAANode`, `TAAUNode`, `BloomNode`, `Lut3DNode`, `LightProbeGrid` 등 사실적 렌더링 부품이 addon으로 존재 |
| 대기/하늘 | `@takram/three-atmosphere` (`/webgpu` export) | 0.19.1 (+ `patches/` three r186 호환, ADR-0028) | MIT | Bruneton 정밀 대기 산란, 하늘·태양·공중원근·조도. WebGPU 엔트리 제공 |
| 지리 유틸 | `@takram/three-geospatial` (`/webgpu`) | 0.9.1 (+ `patches/`) | MIT | 대기 모듈 의존 |
| 물리 | **Jolt Physics** `jolt-physics` (wasm, multithread 빌드) | 1.1.2 | MIT | 차량(WheeledVehicle/Motorcycle 컨트롤러: 엔진·변속기·차동·타이어 마찰곡선), CharacterVirtual(계단·경사·이동발판), 대규모 정적 메시 성능. AAA 채택 실적 |
| 내비/군중 | `@recast-navigation/core` (sim 워커 WASM) | 0.44.0 | MIT | Detour 타일 NavMesh + DetourCrowd(ADR-0063 — three 연동 패키지는 안 씀) |
| 메시 가속 | `three-mesh-bvh` | 0.9.15 | MIT | 레이캐스트(카메라 충돌, 픽킹) |
| 압축 디코드 | `meshoptimizer` (디코더) / three `KTX2Loader` (Basis) | 1.3.0 / three 내장 | MIT / Apache-2.0 | glTF `EXT_meshopt_compression`, `KHR_texture_basisu` |
| 태양·달 위치 | `suncalc` | 2.1.4 | BSD-2 | 검증된 천문 계산(2.1은 일출·월출 시각 계산과 달 위상 정의만 바뀜 — 위치·조도 값은 2.0.2와 비트 동일) |
| 절차적 나무 | `@dgreenheck/ez-tree` | 1.1.0 | MIT | 파이프라인에서 수종별 나무 메시 생성(런타임 의존 아님) |
| UI | `preact` + `@preact/signals` | 11.2.0 / 2.11.4 (preact ≥ 11.1은 signals ≥ 2.11.4 필요 — 함께 올린다) | MIT | 작은 번들, 시그널로 HUD 갱신 최소화 |
| 로컬 저장 | `idb-keyval` | 6.3.0 | Apache-2.0 | IndexedDB 간단 래퍼(세이브 — apps/game `shell/save.ts`, 설정은 localStorage ADR-0091) |
| 워커 RPC | `comlink` | 4.4.2 | Apache-2.0 | 타입 안전 워커 명령 채널 (대용량은 SAB 직접) |
| GPU 티어 | `@pmndrs/detect-gpu` | 6.0.33 | MIT | 초기 품질 티어 추정(render, M03-T08) — 벤치마크 JSON은 apps/game이 `/detect-gpu/`로 자체 호스팅(기본 unpkg는 CSP·외부 의존) |
| 디버그 | `stats-gl`, `lil-gui` | 4.2.3 / 0.21.0 | MIT | `?debug=1`에서만 동적 import |

## 2. 빌드·품질 도구
| 영역 | 선택 | 버전 |
|---|---|---|
| 런타임 | Node.js 24 LTS (`.nvmrc`=24, `engines` ≥22.12 허용 — ADR-0011) | 24.x (하한 22.12) |
| 패키지 매니저 | pnpm (workspaces) | 10.34.5 (`packageManager` 필드 고정) |
| 언어 | TypeScript | 6.0.3 (`typescript-eslint` 호환 범위 < 6.1. TS 7 전환은 별도 ADR — TS 7은 JS 컴파일러 API(`scripts/lib/size-rules.ts`·codemap이 사용)가 없어 Dependabot major 무시) |
| 번들러 | Vite | 8.4.0 (보안 권고 대응 2026-10-31 — ≥ 8.3.3, ADR-0103) |
| CF 배포 | `wrangler` (선택: `@cloudflare/vite-plugin` 1.60.2 — 도입 시 ADR) | 4.169.1 (miniflare 5.20261127.1-beta·workerd 1.20261127.1 → sharp 0.35.5·undici 7.30.2, ADR-0103; ws 8.21.0 고정 → `pnpm-workspace.yaml` overrides 8.23.1, GHSA-37g9-w4hg-h9qr — miniflare가 올리면 제거) |
| 린트/포맷 | Biome | 2.6.9 (2.6부터 Markdown·YAML도 검사 — Markdown 포매터는 끔(문서는 손 서식·줄 예산), YAML은 작은따옴표) |
| 의존 규칙 | dependency-cruiser | 18.9.0 |
| 단위 테스트 | Vitest | 5.1.2 (`@vitest/mocker` 5.1.2) |
| PMTiles 호환 검사 | `pmtiles`(공식 JS 리더) — tile-format 테스트 전용 devDependency, 런타임은 자체 리더(ADR-0093) | 4.5.0 (BSD-3-Clause) |
| JSON Schema 검증 | `ajv` (draft 2020-12, `ajv/dist/2020`) — 테스트·파이프라인 validate 전용, 런타임 번들 금지 (ADR-0017) | 8.20.0 (MIT) |
| E2E/골든뷰 | Playwright | 1.65.1 (Chromium 159) |
| 타입 | `@types/three` | 0.186.0 |
| 타입(Node 툴·스크립트) | `@types/node` — 하한 Node 22 API로 고정(ADR-0011·0014) | 22.20.7 (Dependabot major 무시) |
| CI 액션 | `actions/checkout` v7.0.1·`actions/setup-node` v7.1.0, `pnpm/action-setup` v6.1.1, `actions/upload-artifact` v7.0.2, `actions/github-script` v9.0.0 | **전체 커밋 SHA 고정**(주석에 태그) + `.github/dependabot.yml` 주간·7일 cooldown(ADR-0103, composite `.github/actions/*` 포함) |

## 3. 데이터 파이프라인 도구 (`tools/pipeline`)
| 도구 | 용도 | 라이선스 |
|---|---|---|
| Node (컨테이너) | `node:24.21.0-bookworm-slim`에서 복사, pnpm 10.34.5(corepack) | MIT |
| `saxes` 6.0.0 | **PLATEAU CityGML 리더(채택, ADR-0007)** — 스트리밍 SAX | ISC |
| **PLATEAU GIS Converter (nusamai) CLI** v0.1.19 | 비교·회귀용 A안 리더(ADR-0007), HLOD 원천 변환 후보 | MIT |
| GDAL/OGR 3.13.3 (이미지 `ghcr.io/osgeo/gdal:ubuntu-small-3.13.3` 기반; `gdalwarp`, `ogr2ogr`) | DEM 재투영·모자이크, 벡터 변환 | MIT |
| osmium-tool | OSM PBF 추출/필터 (`osmium extract`, `tags-filter`, `export`) | GPL-3.0 (도구 실행만, 링크 안 함) |
| `@gltf-transform/core` 4.5.1 · `extensions` 4.5.1 | glb 작성·읽기, `EXT_meshopt_compression`·`KHR_mesh_quantization` (functions는 sharp 네이티브 의존으로 미사용, ADR-0018) | MIT |
| `meshoptimizer` 1.3.0 (encode, reorder, simplify) | 압축·정점 캐시 재정렬, LOD 단순화(지형은 RTIN, ADR-0018) | MIT |
| `earcut` 3.2.4 (3.1부터 자체 타입 포함 — `@types/earcut`은 빈 stub(deprecated)이라 뺌) | 건물 면 폴리곤 삼각분할 | ISC |
| `ajv` 8.20.0 | validate 단계 JSON Schema 검사 | MIT |
| KTX-Software `toktx` 4.4.2 (+ ImageMagick 7, 채널 패킹) | KTX2(ETC1S/UASTC) 인코딩 — 파이프라인 이미지(ADR-0027) | Apache-2.0 / ImageMagick |
| `proj4` 2.23.0 (JS) / pyproj (검증용) | 좌표 변환 (EPSG 정의 고정 문자열 사용) | MIT |
| `@recast-navigation/core` + `generators` (Node) | 셀별 내비메시 타일 굽기(저수준 Recast 함수, ADR-0063) | MIT |
| `@aws-sdk/client-s3` 3.x | R2(S3 호환 API) 업로드 | Apache-2.0 |
| Blender 4.x (수작업) | 랜드마크 오버라이드 모델링 | GPL (도구만) |

파이프라인은 `tools/pipeline/Dockerfile`에 위 바이너리를 고정 버전으로 설치하여 재현성 확보.

## 4. 인프라
| 영역 | 선택 |
|---|---|
| 호스팅 | Cloudflare Workers (Static Assets로 게임 번들) |
| 월드 데이터 | Cloudflare R2 (egress 무료), Worker 바인딩 + Cache API |
| 설정/포인터 | Workers KV (`CURRENT_BUILD:v<formatVersion>` = 활성 buildId) |
| CI/CD | GitHub Actions (`wrangler deploy`) |

## 5. 채택하지 않은 대안 (재논의 시 ADR 참조)
| 대안 | 기각 사유 |
|---|---|
| Babylon.js | 품질·WebGPU는 우수하나 대기(Bruneton) 생태계와 3D 지리 도구가 three 쪽이 풍부. ADR-0001 |
| Unreal/Unity 네이티브 | 요구사항이 브라우저 + Cloudflare 배포. ADR-0001 |
| Rapier | 사용 편의성 우수하나 차량 파워트레인·타이어 모델이 Jolt보다 단순. 물리 API는 `PhysicsWorld` 인터페이스 뒤에 숨겨 교체 가능하게 둠. ADR-0003 |
| Google Photorealistic 3D Tiles | 약관상 사전 캐싱·오프라인·지오데이터 추출 금지, 지도 시각화 목적 한정 → 게임 월드 자산으로 부적합. ADR-0002 |
| OGC 3D Tiles + 3DTilesRendererJS | 표준 HLOD 스트리밍은 매력적이나 물리 콜라이더·내비·교통 레인 등 게임 레이어를 같은 셀에 묶기 어렵고, 셀 단위 결정론적 관리가 복잡. 자체 TKC 그리드 채택. ADR-0004 |
| ECS 프레임워크(bitecs 등) | AI 유지보수 관점에서 "서비스 + 고정 순서 시스템 + SoA 배열"이 더 읽기 쉬움. 군중/교통은 SoA TypedArray로 충분 |
