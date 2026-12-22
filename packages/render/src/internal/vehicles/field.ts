// 차량 필드(M06-T06, ADR-0066): sim 교통 SAB(stride 8: x,y,z·yaw·속력·바퀴 회전·variant·flags) → 프레임마다 외삽(30 Hz 틱 사이 — 속력·바퀴) →
// 차종(variant 하위 3비트)·LOD(거리 35/110/520 m)·시야 원뿔 → (차종 × LOD) 풀 21개(scene/instance-pools.ts, 머티리얼 1개 — WebGPU는 렌더 객체 2개로 합침 ADR-0124).
// 색 = variant 색 5비트·씨앗 → 도장·액센트(models.vehicleColors). 그림자 = LOD 0–1(110 m — 큰 물체라 군중보다 멀리). `_imove` = 지난 프레임 변위(모션 벡터 — TAA).
import { type SharedInstanceBuffer, VEHICLE_TYPES, type Vec3d } from '@sanpo/core';
import { type BufferAttribute, Group, type Material, type PerspectiveCamera, Vector3 } from 'three/webgpu';
import { createInstancePools, type InstancePool, type InstancePools } from '../scene/instance-pools.ts';
import { buildVehicleGeometry, VEHICLE_LOD_M, type VehicleLod, vehicleColors } from './models.ts';

/** LOD별 풀 용량(차종마다). 넘치면 버리고 stats.dropped. */
export const VEHICLE_POOL_CAPACITY = [24, 48, 96] as const;
const STRIDE = 8;
/** 외삽 상한(s) — 워커가 멈추면 제자리. */
const MAX_AGE_S = 0.12;
/** sim 바퀴 반지름(traffic-sim WHEEL_R) — 외삽 회전 수. */
const SIM_WHEEL_R = 0.33;
const SHADOW_LODS = 2;

export interface VehicleFieldStats {
  instances: number;
  visible: number;
  pools: number;
  dropped: number;
  casters: number;
  lods: number[];
  ready: boolean;
}

export interface VehicleField {
  readonly root: Group;
  /** 절차 모델 풀 생성(머티리얼 1개). 두 번째부터 무시. */
  attach(material: Material): void;
  bind(src: SharedInstanceBuffer): void;
  /** 카메라(렌더 좌표)·렌더 원점 → 풀 채우기. 반환 = 그림자 드리우는 인스턴스가 있는지. */
  update(camera: PerspectiveCamera, renderOriginWF: Readonly<Vec3d>): boolean;
  primeForCompile(): () => void;
  stats(): VehicleFieldStats;
  dispose(): void;
}

const LODS = [0, 1, 2] as const;

/** 풀 = 차종 × LOD(행 = 차종). 인스턴스 속성: 위치·yaw, (바퀴, 플래그, 색 2), 지난 프레임 변위(모션 벡터). */
function createPools(material: Material, merged: boolean): InstancePools {
  return createInstancePools({
    name: 'vehicles',
    specs: VEHICLE_TYPES.flatMap((t, type) =>
      LODS.map((lod) => {
        const g = buildVehicleGeometry(type, lod);
        return {
          name: `vehicle/${t.name}/lod${lod}`,
          attributes: g.attributes as Record<string, BufferAttribute>,
          index: g.index as BufferAttribute,
          cap: VEHICLE_POOL_CAPACITY[lod],
          castShadow: lod < SHADOW_LODS,
        };
      }),
    ),
    instanced: ['_ipos', '_ivar', '_imove'],
    material,
    merged,
  });
}

function write(p: InstancePool, at: readonly number[], vars: readonly number[], move: readonly number[]): void {
  const o = p.n * 4;
  p.data[0]?.set(at, o);
  p.data[1]?.set(vars, o);
  p.data[2]?.set(move, o);
  p.n++;
}

interface FillCtx {
  draw: InstancePools;
  st: VehicleFieldStats;
  fwd: Vector3;
  /** 지난 채우기 시각(ms) — 프레임 변위. */
  lastMs: number;
}

/** SAB 칸 하나 → (외삽 위치, 차종, 바퀴, 색). */
function decode(data: Float32Array, k: number, an: Readonly<Vec3d>, o: Readonly<Vec3d>, age: number, dt: number) {
  const yaw = data[k + 3] as number;
  const speed = data[k + 4] as number;
  const step = speed * dt;
  const v = Math.round(data[k + 6] as number);
  const type = Math.min(v & 7, VEHICLE_TYPES.length - 1);
  const [paint, accent] = vehicleColors(type, (v >> 3) & 31, (v >> 8) & 255);
  return {
    x: (data[k] as number) + an.x - o.x - Math.sin(yaw) * speed * age,
    y: (data[k + 1] as number) + an.y - o.y,
    z: (data[k + 2] as number) + an.z - o.z - Math.cos(yaw) * speed * age,
    yaw,
    type,
    wheel: ((data[k + 5] as number) + (speed * age) / (2 * Math.PI * SIM_WHEEL_R)) % 1,
    flags: Math.round(data[k + 7] as number),
    paint,
    accent,
    move: [-Math.sin(yaw) * step, 0, -Math.cos(yaw) * step, step / (2 * Math.PI * SIM_WHEEL_R)],
  };
}

function fillPools(c: FillCtx, src: SharedInstanceBuffer, camera: PerspectiveCamera, o: Readonly<Vec3d>): void {
  const { st, fwd } = c;
  for (const p of c.draw.pools) p.n = 0;
  const n = src.count();
  const an = src.anchorWF();
  const tick = (src as { tickAbsMs?: () => number }).tickAbsMs?.() ?? 0;
  const age = Math.min(Math.max((performance.timeOrigin + performance.now() - tick) / 1000, 0), MAX_AGE_S);
  const cam = camera.position;
  camera.getWorldDirection(fwd);
  const halfDiag = Math.atan(Math.tan(((camera.fov * Math.PI) / 180) * 0.5) * Math.hypot(1, camera.aspect));
  Object.assign(st, { instances: n, visible: 0, dropped: 0, casters: 0, lods: [0, 0, 0] });
  const now = performance.now();
  const dt = Math.min(Math.max((now - c.lastMs) / 1000, 0), 0.1);
  c.lastMs = now;
  for (let i = 0; i < n; i++) {
    const d0 = decode(src.data, i * STRIDE, an, o, age, dt);
    const dx = d0.x - cam.x;
    const dy = d0.y + 1 - cam.y;
    const dz = d0.z - cam.z;
    const d = Math.hypot(dx, dy, dz);
    const lod = VEHICLE_LOD_M.findIndex((m) => d <= m);
    if (lod < 0) continue;
    const r = (VEHICLE_TYPES[d0.type]?.lengthM ?? 5) / 2 + 1;
    const cone = Math.cos(Math.min(halfDiag + Math.atan(r / Math.max(d, 1e-3)), Math.PI));
    if (d > r && (dx * fwd.x + dy * fwd.y + dz * fwd.z) / d < cone) continue;
    const pool = c.draw.pools[d0.type * LODS.length + lod];
    if (!pool || pool.n >= (VEHICLE_POOL_CAPACITY[lod as VehicleLod] ?? 0)) {
      st.dropped++;
      continue;
    }
    write(pool, [d0.x, d0.y, d0.z, d0.yaw], [d0.wheel, d0.flags, d0.paint, d0.accent], d0.move);
    st.visible++;
    st.lods[lod] = (st.lods[lod] ?? 0) + 1;
    if (lod < SHADOW_LODS) st.casters++;
  }
}

/** merged = 풀들을 렌더 객체 2개로 합쳐 그린다(WebGPU, ADR-0124). */
export function createVehicleField(merged = false): VehicleField {
  const root = new Group();
  root.name = 'vehicles';
  let fill: FillCtx | undefined;
  let src: SharedInstanceBuffer | undefined;
  const st: VehicleFieldStats = {
    instances: 0,
    visible: 0,
    pools: 0,
    dropped: 0,
    casters: 0,
    lods: [0, 0, 0],
    ready: false,
  };
  return {
    root,
    attach(material) {
      if (fill) return;
      const draw = createPools(material, merged);
      root.add(...draw.meshes);
      fill = { draw, st, fwd: new Vector3(), lastMs: performance.now() };
      st.ready = true;
    },
    bind(s) {
      src = s;
    },
    update(camera, o) {
      if (!fill || !src) return false;
      fillPools(fill, src, camera, o);
      st.pools = fill.draw.flush();
      return st.casters > 0;
    },
    primeForCompile() {
      const draw = fill?.draw;
      if (!draw) return () => {};
      for (const p of draw.pools) {
        p.n = 0;
        write(p, [0, -1000, 0, 0], [0, 0, 0xffffff, 0xffffff], [0, 0, 0, 0]);
      }
      draw.flush();
      return () => {
        for (const p of draw.pools) p.n = 0;
        draw.flush();
      };
    },
    stats: () => ({ ...st, lods: [...st.lods] }),
    dispose() {
      fill?.draw.dispose();
      fill = undefined;
    },
  };
}
