// 씬 그래프 골격: scene → worldRoot(원점 고정) → 레이어 루트, skyRoot(카메라 상대). see docs/07-rendering.md §2
import type { MeshSlot } from '@sanpo/tile-format';
import { Color, Group, Scene } from 'three/webgpu';

/** 대기 하늘(`scene.backgroundNode`, M03-T02)이 없을 때의 배경색(sRGB). */
const SKY_BACKGROUND = 0x9ec5ec;

export type LayerRoot = 'terrain' | 'road' | 'building' | 'override' | 'prop' | 'vegetation' | 'dynamic' | 'light';

/** 07 §3 머티리얼 순서 앞(renderOrder −1): 같은 지오메트리를 깊이만 먼저 → 파사드·지면은 보이는 픽셀만 셰이딩(ADR-0039). */
export const PREPASS_RENDER_ORDER = -1;

/**
 * 불투명 그리기 순서(renderOrder, ADR-0125): 가리는 것 먼저 → 넓게 가려지는 것(지면 → 원경) 나중 — 이른 깊이 기각으로 안 보이는 픽셀은 셰이딩하지 않는다.
 * 전에는 모두 0이라 three의 z 정렬에 맡겼는데, 인스턴스 풀·배치 페이지는 z가 모두 같아(원점) 순서가 시점마다 제멋대로였다(원경 지면이 건물보다 먼저 등).
 * 0 = 나머지 전부(사람·차량·열차·소품·간판·역 시설 — 작고 앞에 있다).
 */
export const DRAW_ORDER = {
  landmark: 1,
  facade: 2,
  vegetation: 3,
  ground: 4,
  marking: 5,
  wire: 6,
  hlodFacade: 7,
  hlodGround: 8,
} as const;

/** 셀 메시(슬롯 × 머티리얼) → 그리기 순서. 배치 페이지·개별 메시가 같이 쓴다. */
export function drawOrderOf(slot: MeshSlot, materialId: string): number {
  if (slot === 'hlod') return materialId === 'facade_default' ? DRAW_ORDER.hlodFacade : DRAW_ORDER.hlodGround;
  if (slot === 'buildings') return DRAW_ORDER.facade;
  if (slot === 'overrides') return DRAW_ORDER.landmark;
  if (slot === 'decals') return materialId === 'power_wire' ? DRAW_ORDER.wire : DRAW_ORDER.marking;
  return DRAW_ORDER.ground;
}

/** 메시 슬롯 → 소속 레이어 루트. */
export const SLOT_ROOT: Readonly<Record<MeshSlot, LayerRoot>> = {
  terrain: 'terrain',
  roads: 'road',
  decals: 'road',
  buildings: 'building',
  overrides: 'override',
  hlod: 'building',
};

export interface SceneGraph {
  readonly scene: Scene;
  readonly worldRoot: Group;
  readonly roots: Readonly<Record<LayerRoot, Group>>;
  readonly skyRoot: Group;
}

export function createSceneGraph(): SceneGraph {
  const scene = new Scene();
  scene.name = 'scene';
  scene.background = new Color(SKY_BACKGROUND);
  const worldRoot = new Group();
  worldRoot.name = 'worldRoot';
  const names: LayerRoot[] = ['terrain', 'road', 'building', 'override', 'prop', 'vegetation', 'dynamic', 'light'];
  const roots = {} as Record<LayerRoot, Group>;
  for (const n of names) {
    const g = new Group();
    g.name = `${n}Root`;
    roots[n] = g;
    worldRoot.add(g);
  }
  const skyRoot = new Group();
  skyRoot.name = 'skyRoot';
  scene.add(worldRoot, skyRoot);
  return { scene, worldRoot, roots, skyRoot };
}
