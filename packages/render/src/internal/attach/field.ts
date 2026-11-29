// 파사드 부착물 필드(M12-T10): 셀 props.inst 중 부착물(19 실외기·20 배관 커버·21 선홈통) → 종류별 풀 1개(Mesh + InstancedBufferGeometry, 셰이더 배치 —
// 간판 필드와 같은 방식, 소품 풀(전 종류 합친 기하)에 넣지 않는다). 카메라에서 종류별 거리 안 인스턴스를 가까운 순으로 용량까지(15 m 이동·셀 변경·원점 재설정 때).
// 색 변형 = WF 위치 해시(결정론). 선컴파일(precompileLate) 뒤에 보인다(setReady). see ADR-0113
import type { CellKey, Vec3d } from '@sanpo/core';
import { PROP_TYPE, type PropBatch } from '@sanpo/tile-format';
import {
  type BufferGeometry,
  Group,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  type Material,
  Mesh,
} from 'three/webgpu';
import { signHash } from '../signs/field.ts';
import { acUnitModel, drainModel, ductModel } from './models.ts';

interface AttachType {
  id: number;
  cap: number;
  /** 보이는 거리(m, xz). */
  far: number;
  shadow: boolean;
  /** 팔레트 행 시작(material ATTACH_PALETTE) + 위치 해시로 고르는 변형 번호 표. */
  palette: number;
  variants: readonly number[];
  make: () => BufferGeometry;
}

export const ATTACH_TYPES: readonly AttachType[] = [
  {
    id: PROP_TYPE.acUnit,
    cap: 4096,
    far: 150,
    shadow: true,
    palette: 0,
    variants: [0, 0, 0, 1, 1, 2, 2, 3],
    make: acUnitModel,
  },
  {
    id: PROP_TYPE.pipeDuct,
    cap: 4096,
    far: 110,
    shadow: false,
    palette: 4,
    variants: [0, 0, 1, 1, 2, 3],
    make: ductModel,
  },
  {
    id: PROP_TYPE.drainPipe,
    cap: 2048,
    far: 180,
    shadow: false,
    palette: 8,
    variants: [0, 0, 1, 2, 3],
    make: drainModel,
  },
];
const BY_ID: ReadonlyMap<number, AttachType> = new Map(ATTACH_TYPES.map((t) => [t.id, t]));
const REFILL_M = 15;

export interface AttachStats {
  instances: number;
  visible: number;
  pools: number;
  ready: boolean;
}

export interface AttachField {
  readonly root: Group;
  readonly material: Material;
  addCell(key: CellKey, originWF: Readonly<Vec3d>, props: readonly PropBatch[] | undefined): void;
  removeCell(key: CellKey): void;
  /** 반환 = 풀을 다시 썼는가. */
  update(camWF: Readonly<Vec3d>, renderOriginWF: Readonly<Vec3d>, force: boolean): boolean;
  /** 선컴파일용: 풀마다 인스턴스 1개 → 복원 함수. */
  primeForCompile(): () => void;
  /** 머티리얼 컴파일이 끝났다(그 전엔 그리지 않는다 — 첫 그리기 동기 컴파일 방지). */
  setReady(): void;
  stats(): AttachStats;
  dispose(): void;
}

/** 인스턴스 → (배율 x·y·z, 팔레트 번호). 실외기 = 파이프라인 크기 배율(균일), 관 = y 길이. */
export function attachVariant(
  type: number,
  x: number,
  y: number,
  z: number,
  scale: number,
): [number, number, number, number] {
  const t = BY_ID.get(type);
  if (!t) return [1, 1, 1, 0];
  const v = t.variants[signHash(x, y, z) % t.variants.length] as number;
  return type === PROP_TYPE.acUnit ? [scale, scale, scale, t.palette + v] : [1, scale, 1, t.palette + v];
}

interface Pool {
  type: AttachType;
  mesh: Mesh;
  geo: InstancedBufferGeometry;
  ipos: InstancedBufferAttribute;
  iatt: InstancedBufferAttribute;
}

function makePool(t: AttachType, material: Material): Pool {
  const base = t.make();
  const geo = new InstancedBufferGeometry();
  for (const name of ['position', 'normal', 'color']) geo.setAttribute(name, base.getAttribute(name));
  if (base.index) geo.setIndex(base.index);
  const ipos = new InstancedBufferAttribute(new Float32Array(t.cap * 4), 4);
  const iatt = new InstancedBufferAttribute(new Float32Array(t.cap * 4), 4);
  geo.setAttribute('_ipos', ipos);
  geo.setAttribute('_iatt', iatt);
  geo.instanceCount = 0;
  const mesh = new Mesh(geo, material);
  mesh.name = `attach/${t.id}`;
  mesh.frustumCulled = false;
  mesh.matrixAutoUpdate = false;
  mesh.castShadow = t.shadow;
  mesh.receiveShadow = true;
  mesh.visible = false;
  return { type: t, mesh, geo, ipos, iatt };
}

/** 셀 하나·종류 하나의 레코드(WF x, y, z, yaw, scale) + xz 범위(셀 단위 거리 컬링). */
interface Rec {
  r: Float64Array;
  x0: number;
  x1: number;
  z0: number;
  z1: number;
}
type Cells = Map<CellKey, Map<number, Rec>>;

/** 재사용 후보 버퍼(채우기마다 할당하지 않는다). */
const cand = { d: [] as number[], r: [] as Float64Array[], i: [] as number[], order: [] as number[] };

/**
 * 풀 1개 채우기: 범위가 거리 안에 걸친 셀만 → 거리 안 후보 → (넘치면) 가까운 순 → 용량까지(렌더 원점 상대). 반환 = 쓴 수.
 * 셀 컬링이 없으면 적재된 전 셀 레코드(수만)를 매번 훑는다 — 첫 프레임 renderPrep +6–8 ms(M12-T10 골든에서 측정).
 */
function fillAttachPool(p: Pool, cells: Cells, cam: Readonly<Vec3d>, o: Readonly<Vec3d>, ready: boolean): number {
  const far2 = p.type.far * p.type.far;
  cand.d.length = 0;
  cand.r.length = 0;
  cand.i.length = 0;
  for (const byType of cells.values()) {
    const rec = byType.get(p.type.id);
    if (!rec) continue;
    const dx = Math.max(rec.x0 - cam.x, 0, cam.x - rec.x1);
    const dz = Math.max(rec.z0 - cam.z, 0, cam.z - rec.z1);
    if (dx * dx + dz * dz >= far2) continue;
    const r = rec.r;
    for (let i = 0; i < r.length; i += 5) {
      const d2 = ((r[i] as number) - cam.x) ** 2 + ((r[i + 2] as number) - cam.z) ** 2;
      if (d2 >= far2) continue;
      cand.d.push(d2);
      cand.r.push(r);
      cand.i.push(i);
    }
  }
  const total = cand.d.length;
  const order = cand.order;
  order.length = total;
  for (let k = 0; k < total; k++) order[k] = k;
  if (total > p.type.cap) order.sort((a, b) => (cand.d[a] as number) - (cand.d[b] as number));
  const n = Math.min(total, p.type.cap);
  const ip = p.ipos.array as Float32Array;
  const ia = p.iatt.array as Float32Array;
  for (let k = 0; k < n; k++) {
    const c = order[k] as number;
    const r = cand.r[c] as Float64Array;
    const i = cand.i[c] as number;
    const [x, y, z] = [r[i] as number, r[i + 1] as number, r[i + 2] as number];
    ip[k * 4] = x - o.x;
    ip[k * 4 + 1] = y - o.y;
    ip[k * 4 + 2] = z - o.z;
    ip[k * 4 + 3] = r[i + 3] as number;
    ia.set(attachVariant(p.type.id, x, y, z, r[i + 4] as number), k * 4);
  }
  cand.r.length = 0;
  p.geo.instanceCount = n;
  p.mesh.visible = ready && n > 0;
  for (const a of [p.ipos, p.iatt]) {
    a.clearUpdateRanges();
    if (n > 0) a.addUpdateRange(0, n * 4);
    a.needsUpdate = true;
  }
  return n;
}

/** 셀 props 배치 → 부착물 종류만, WF(x, y, z, yaw, scale) + xz 범위. 옛 빌드 = 없음. */
function attachRecords(originWF: Readonly<Vec3d>, props: readonly PropBatch[] | undefined): Map<number, Rec> {
  const byType = new Map<number, Rec>();
  for (const b of props ?? []) {
    if (!BY_ID.has(b.typeId)) continue;
    const t = b.transforms;
    const r = new Float64Array(t.length);
    const rec: Rec = { r, x0: Infinity, x1: -Infinity, z0: Infinity, z1: -Infinity };
    for (let i = 0; i < t.length; i += 5) {
      const x = (t[i] as number) + originWF.x;
      const z = (t[i + 2] as number) + originWF.z;
      r[i] = x;
      r[i + 1] = (t[i + 1] as number) + originWF.y;
      r[i + 2] = z;
      r[i + 3] = t[i + 3] as number;
      r[i + 4] = t[i + 4] as number;
      rec.x0 = Math.min(rec.x0, x);
      rec.x1 = Math.max(rec.x1, x);
      rec.z0 = Math.min(rec.z0, z);
      rec.z1 = Math.max(rec.z1, z);
    }
    byType.set(b.typeId, rec);
  }
  return byType;
}

/** 선컴파일: 풀마다 인스턴스 1개·보임 → 복원 함수. */
function primePools(pools: readonly Pool[]): () => void {
  const saved = pools.map((p) => [p.geo.instanceCount, p.mesh.visible] as const);
  for (const p of pools) {
    p.geo.instanceCount = 1;
    p.mesh.visible = true;
  }
  return () => {
    pools.forEach((p, i) => {
      [p.geo.instanceCount, p.mesh.visible] = saved[i] as readonly [number, boolean];
    });
  };
}

export function createAttachField(material: Material): AttachField {
  const root = new Group();
  root.name = 'attach';
  root.matrixAutoUpdate = false;
  const pools = ATTACH_TYPES.map((t) => makePool(t, material));
  for (const p of pools) root.add(p.mesh);
  const cells: Cells = new Map();
  let ready = false;
  let dirty = true;
  let last: Vec3d | null = null;
  let lastOrigin: Vec3d | null = null;
  let visible = 0;
  return {
    root,
    material,
    addCell(key, originWF, props) {
      const byType = attachRecords(originWF, props);
      if (byType.size > 0 || cells.has(key)) dirty = true;
      if (byType.size > 0) cells.set(key, byType);
      else cells.delete(key);
    },
    removeCell(key) {
      if (cells.delete(key)) dirty = true;
    },
    update(cam, origin, force) {
      const moved = !last || Math.hypot(cam.x - last.x, cam.z - last.z) > REFILL_M;
      const rebased =
        !lastOrigin || lastOrigin.x !== origin.x || lastOrigin.y !== origin.y || lastOrigin.z !== origin.z;
      if (!(force || dirty || moved || rebased)) return false;
      visible = pools.reduce((n, p) => n + fillAttachPool(p, cells, cam, origin, ready), 0);
      last = { ...cam };
      lastOrigin = { ...origin };
      dirty = false;
      return true;
    },
    primeForCompile() {
      const restore = primePools(pools);
      return () => {
        restore();
        dirty = true;
      };
    },
    setReady() {
      ready = true;
      dirty = true;
    },
    stats: () => ({
      instances: [...cells.values()].reduce((n, m) => n + [...m.values()].reduce((a, q) => a + q.r.length / 5, 0), 0),
      visible,
      pools: pools.filter((p) => p.mesh.visible).length,
      ready,
    }),
    dispose() {
      for (const p of pools) {
        p.geo.dispose();
        p.mesh.removeFromParent();
      }
      cells.clear();
    },
  };
}
