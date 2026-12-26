// 군중 필드(M06-T01): sim SAB 인스턴스(stride 8) → 프레임마다 외삽(30 Hz 틱 사이 — 속력·주기율) → 베이스(variant 가중 선택)·LOD(거리)·시야 원뿔 →
// (베이스 × LOD) 풀 48개(scene/instance-pools.ts, 머티리얼 1개 — WebGPU는 렌더 객체 2개로 합침 ADR-0124). 그림자는 LOD0만(근거리 — 캐시 무효화 비용 제한). see ADR-0057, docs/10-simulation.md §1
import type { SharedInstanceBuffer, Vec3d } from '@sanpo/core';
import { Group, type Material, type PerspectiveCamera, Vector3 } from 'three/webgpu';
import { createInstancePools, type InstancePool, type InstancePools } from '../scene/instance-pools.ts';
import type { CrowdAssets, CrowdBase } from './assets.ts';
import { createUmbrellas, type Umbrellas, umbrellaShare } from './umbrella.ts';

/** LOD별 풀 용량(베이스마다). 넘치면 버리고 stats.dropped. */
export const CROWD_POOL_CAPACITY = [48, 128, 320, 640] as const;
const STRIDE = 8;
/** 외삽 상한(s) — 워커가 멈추면 제자리. */
const MAX_AGE_S = 0.12;

export interface CrowdFieldStats {
  instances: number;
  visible: number;
  pools: number;
  dropped: number;
  casters: number;
  /** LOD별 그린 수. */
  lods: number[];
  ready: boolean;
}

export interface CrowdField {
  readonly root: Group;
  attach(assets: CrowdAssets, material: Material): void;
  bind(src: SharedInstanceBuffer): void;
  /** 비(mm/h) → 우산 비율(M09-T01). */
  setRain(rainMmH: number): void;
  /** 카메라(렌더 좌표)·렌더 원점 → 풀 채우기. 반환 = 그림자 드리우는 인스턴스가 있는지(그림자 캐시 무효화). */
  update(camera: PerspectiveCamera, renderOriginWF: Readonly<Vec3d>): boolean;
  primeForCompile(): () => void;
  stats(): CrowdFieldStats;
  dispose(): void;
}

/** 풀 = 베이스 × LOD(행 = 베이스). 그림자는 LOD0만. */
function createPools(bases: readonly CrowdBase[], material: Material, merged: boolean): InstancePools {
  return createInstancePools({
    name: 'crowd',
    specs: bases.flatMap((b) =>
      b.lods.map((l, lod) => ({
        name: `crowd/${b.id}/lod${lod}`,
        attributes: b.attributes,
        index: l.index,
        cap: CROWD_POOL_CAPACITY[lod] ?? 64,
        castShadow: lod === 0,
      })),
    ),
    instanced: ['_ipos', '_ianim', '_ivar'],
    material,
    merged,
  });
}

/** variant(u16) → 베이스(가중치 누적). */
function basePicker(bases: readonly CrowdBase[]): (variant: number) => number {
  const total = bases.reduce((s, b) => s + b.weight, 0) || 1;
  const cum: number[] = [];
  let acc = 0;
  for (const b of bases) {
    acc += b.weight / total;
    cum.push(acc);
  }
  return (variant) => {
    const u = (variant % 65536) / 65536;
    const i = cum.findIndex((c) => u < c);
    return i < 0 ? bases.length - 1 : i;
  };
}

/** 인스턴스 1개 기록: 위치·모델 yaw(+π — 모델 정면 +Z), (행, 프레임 수, 프레임 위치, 키 배율), (층, 밝기). */
function writeInstance(
  p: InstancePool,
  x: number,
  y: number,
  z: number,
  yaw: number,
  anim: readonly number[],
  vars: readonly number[],
): void {
  const o = p.n * 4;
  p.data[0]?.set([x, y, z, yaw + Math.PI], o);
  p.data[1]?.set(anim, o);
  p.data[2]?.set(vars, o);
  p.n++;
}

/** 시야 판정에서 사람을 감싸는 공 반경(m). */
const BODY_R_M = 1.4;

interface FillCtx {
  assets: CrowdAssets;
  draw: InstancePools;
  /** 베이스마다 LOD 풀(draw.pools를 나눈 것). */
  pools: InstancePool[][];
  pick: (v: number) => number;
  st: CrowdFieldStats;
  fwd: Vector3;
  /** 지난 채우기 시각(ms) — 프레임 변위(모션 벡터). */
  lastMs: number;
  umbrellas: Umbrellas;
}

/** SAB 인스턴스 → 외삽 → LOD·시야 → 풀. */
function fillPools(c: FillCtx, src: SharedInstanceBuffer, camera: PerspectiveCamera, o: Readonly<Vec3d>): void {
  const { st, fwd } = c;
  for (const p of c.draw.pools) p.n = 0;
  const n = src.count();
  const data = src.data;
  const an = src.anchorWF();
  const tick = (src as { tickAbsMs?: () => number }).tickAbsMs?.() ?? 0;
  const age = Math.min(Math.max((performance.timeOrigin + performance.now() - tick) / 1000, 0), MAX_AGE_S);
  const cam = camera.position;
  camera.getWorldDirection(fwd);
  // 시야 원뿔(대각 반각) + 몸 반경 1.4 m: cos(반각 + atan(1.4 / d))를 덧셈 정리로 — 사람마다 삼각함수 3번을 뺀다.
  const tanDiag = Math.tan(((camera.fov * Math.PI) / 180) * 0.5) * Math.hypot(1, camera.aspect);
  const cosDiag = 1 / Math.sqrt(1 + tanDiag * tanDiag);
  const sinBody = tanDiag * cosDiag * BODY_R_M;
  Object.assign(st, { instances: n, visible: 0, dropped: 0, casters: 0, lods: [0, 0, 0, 0] });
  const now = performance.now();
  const dt = Math.min(Math.max((now - c.lastMs) / 1000, 0), 0.1);
  c.lastMs = now;
  for (let i = 0; i < n; i++) {
    const k = i * STRIDE;
    const yaw = data[k + 3] as number;
    const clip = Math.floor(data[k + 4] as number);
    const speed = ((data[k + 4] as number) - clip) * 10;
    const x = (data[k] as number) + an.x - o.x - Math.sin(yaw) * speed * age;
    const y = (data[k + 1] as number) + an.y - o.y;
    const z = (data[k + 2] as number) + an.z - o.z - Math.cos(yaw) * speed * age;
    const dx = x - cam.x;
    const dy = y + 0.9 - cam.y;
    const dz = z - cam.z;
    const d2 = dx * dx + dy * dy + dz * dz;
    const d = Math.sqrt(d2);
    const dot = dx * fwd.x + dy * fwd.y + dz * fwd.z;
    if (d > 2 && dot * Math.sqrt(d2 + BODY_R_M * BODY_R_M) < d * (cosDiag * d - sinBody)) continue;
    const v = data[k + 6] as number;
    const b = c.pick(v);
    const base = c.assets.bases[b] as CrowdBase;
    const lod = base.lods.findIndex((l) => d <= l.maxDistM);
    if (lod < 0) continue;
    const pool = c.pools[b]?.[lod];
    if (!pool || pool.n >= (CROWD_POOL_CAPACITY[lod] ?? 0)) {
      st.dropped++;
      continue;
    }
    const cl = base.clips[clip] ?? base.clips[0] ?? { start: 0, frames: 1 };
    const phase = ((data[k + 5] as number) + (data[k + 7] as number) * age) % 1;
    const scale = 0.95 + 0.1 * (((v >> 8) & 15) / 15);
    writeInstance(
      pool,
      x,
      y,
      z,
      yaw,
      [base.row0 + cl.start, cl.frames, phase * cl.frames, scale],
      [b, 0.92 + 0.16 * (((v >> 4) & 15) / 15), -Math.sin(yaw) * speed * dt, -Math.cos(yaw) * speed * dt],
    );
    c.umbrellas.add(x, y, z, yaw, scale, v, d);
    st.visible++;
    st.lods[lod] = (st.lods[lod] ?? 0) + 1;
    if (lod === 0) st.casters++;
  }
}

/** 선컴파일 priming: 풀마다 보이지 않는 인스턴스 1개 + 우산 1개 → 복원 함수. */
function primeAll({ draw, pools, umbrellas }: FillCtx): () => void {
  for (const [b, row] of pools.entries())
    for (const p of row) {
      p.n = 0;
      writeInstance(p, 0, -1000, 0, 0, [0, 1, 0, 1], [b, 1, 0, 0]);
    }
  draw.flush();
  umbrellas.begin(1);
  umbrellas.add(0, -1000, 0, 0, 1, 0, 0);
  umbrellas.end();
  return () => {
    for (const p of draw.pools) p.n = 0;
    draw.flush();
    umbrellas.begin(0);
    umbrellas.end();
  };
}

const emptyStats = (): CrowdFieldStats => ({
  instances: 0,
  visible: 0,
  pools: 0,
  dropped: 0,
  casters: 0,
  lods: [0, 0, 0, 0],
  ready: false,
});

/** merged = 풀들을 렌더 객체 2개로 합쳐 그린다(WebGPU, ADR-0124). */
export function createCrowdField(merged = false): CrowdField {
  const root = new Group();
  root.name = 'crowd';
  let fill: FillCtx | undefined;
  let src: SharedInstanceBuffer | undefined;
  const umbrellas = createUmbrellas();
  root.add(umbrellas.mesh);
  let share = 0;
  const st = emptyStats();
  return {
    root,
    attach(a, material) {
      const draw = createPools(a.bases, material, merged);
      root.add(...draw.meshes);
      const rows: InstancePool[][] = [];
      for (const b of a.bases) {
        const at = rows.reduce((n, row) => n + row.length, 0);
        rows.push(draw.pools.slice(at, at + b.lods.length));
      }
      fill = {
        assets: a,
        draw,
        pools: rows,
        pick: basePicker(a.bases),
        st,
        fwd: new Vector3(),
        lastMs: performance.now(),
        umbrellas,
      };
      st.ready = true;
    },
    bind(s) {
      src = s;
    },
    setRain(mmH) {
      share = umbrellaShare(mmH);
    },
    update(camera, o) {
      if (!fill || !src) return false;
      umbrellas.begin(share);
      fillPools(fill, src, camera, o);
      umbrellas.end();
      st.pools = fill.draw.flush();
      return st.casters > 0 || umbrellas.count > 0;
    },
    primeForCompile: () => (fill ? primeAll(fill) : () => {}),
    stats: () => ({ ...st, lods: [...st.lods] }),
    dispose() {
      fill?.draw.dispose();
      umbrellas.dispose();
      fill = undefined;
    },
  };
}
