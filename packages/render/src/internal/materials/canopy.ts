// 수관 아래 지면 그늘(2026-12-08, ADR-0118): 나무 수관 덮임 비율(8 m 격자, 카메라 주변 4 km 창) → L0·HLOD 지면 알베도 × mix(1, CANOPY_FLOOR, 덮임).
// 그림자는 상세 LOD 나무만 드리운다(ADR-0052 — 간략·임포스터까지 4단 그림자는 숲에서 수 ms) → 멀리 숲은 밝은 잔디 위 점처럼 보였다(요요기 상공).
// 덮임 = 수관 원 넓이(반지름 = 수종 임포스터 반경 × 높이 × CROWN_FILL) ÷ 칸 넓이를 이웃 4칸에 쌍선형으로 나눠 더하고 1에서 자른다.
// 숲 바닥은 해·하늘을 잎이 가려 어둡다(직사 + 간접 둘 다 → 알베도로). 상세 LOD 근처는 실제 그림자와 겹치지만 덮임 바로 아래만이라 과하지 않다.
import { float, mix, positionWorld, step, texture, uniform, vec2 } from 'three/tsl';
import {
  DataTexture,
  LinearFilter,
  LinearMipmapLinearFilter,
  NoColorSpace,
  RedFormat,
  type Node as TslNode,
  Vector4,
} from 'three/webgpu';
import { landcoverOriginU } from './landcover.ts';

/** 격자 간격(m)·한 변 칸 수 → 창 4096 m. */
export const CANOPY_STEP_M = 8;
export const CANOPY_SIZE = 512;
/** 완전히 덮인 숲 바닥이 받는 비율(알베도 배율). */
export const CANOPY_FLOOR = 0.5;
/** 수관 원 반지름 = 임포스터 반경(나무 전체를 덮는 카드 반폭) × 높이 × 이 값. */
export const CROWN_FILL = 0.7;
/** 창 중심 격자(m) — 카메라가 중심에서 이만큼 벗어나면 다시 잡는다. */
const RECENTER_M = 1024;

const bytes = new Uint8Array(CANOPY_SIZE * CANOPY_SIZE);
const tex = new DataTexture(bytes, CANOPY_SIZE, CANOPY_SIZE, RedFormat);
tex.magFilter = LinearFilter;
// 밉맵: 상공·원경 지면은 텍스처 한 화소에 수십 칸이 들어간다 — 밉 없으면 표본이 흩어져(캐시 실패·반짝임) 비행 GPU +1 ms(A/B).
tex.minFilter = LinearMipmapLinearFilter;
tex.generateMipmaps = true;
tex.colorSpace = NoColorSpace;
tex.needsUpdate = true;
const texNode = texture(tex);
/** (x0, z0, 1/창 폭 m, 켜짐 0·1). */
const rectU = uniform(new Vector4(0, 0, 1 / (CANOPY_SIZE * CANOPY_STEP_M), 0));

/** 지면 알베도 배율 노드(창 밖·꺼짐 = 1). */
export function canopyShade(): TslNode<'float'> {
  const wf = positionWorld.add(landcoverOriginU);
  const uv = vec2(wf.x.sub(rectU.x), wf.z.sub(rectU.y)).mul(rectU.z);
  const inside = step(0, uv.x).mul(step(0, uv.y)).mul(step(uv.x, 1)).mul(step(uv.y, 1));
  const cover = texNode.sample(uv).r.mul(inside).mul(rectU.w);
  return mix(float(1), float(CANOPY_FLOOR), cover);
}

/** 수관 하나(WF xz, 반지름 m). */
export interface Crown {
  x: number;
  z: number;
  r: number;
}

/** 수관 원 넓이 ÷ 칸 넓이를 중심 기준 쌍선형으로 4칸에 나눠 더한다. 가장자리 한 줄에 닿으면 버린다(창 밖 번짐 방지). */
function splatCrown(out: Float32Array, size: number, stepM: number, x0: number, z0: number, c: Crown): void {
  const fx = (c.x - x0) / stepM - 0.5;
  const fz = (c.z - z0) / stepM - 0.5;
  const ix = Math.floor(fx);
  const iz = Math.floor(fz);
  if (ix < 1 || iz < 1 || ix >= size - 2 || iz >= size - 2) return;
  const tx = fx - ix;
  const tz = fz - iz;
  const a = (Math.PI * c.r * c.r) / (stepM * stepM);
  const k = iz * size + ix;
  out[k] = (out[k] as number) + a * (1 - tx) * (1 - tz);
  out[k + 1] = (out[k + 1] as number) + a * tx * (1 - tz);
  out[k + size] = (out[k + size] as number) + a * (1 - tx) * tz;
  out[k + size + 1] = (out[k + size + 1] as number) + a * tx * tz;
}

/** 덮임 격자 채우기(순수 함수 — 단위 테스트). 칸 i의 중심 = x0 + (i + 0.5) · step. */
export function splatCanopy(
  out: Float32Array,
  size: number,
  stepM: number,
  x0: number,
  z0: number,
  crowns: Iterable<Crown>,
): void {
  out.fill(0);
  for (const c of crowns) splatCrown(out, size, stepM, x0, z0, c);
}

/** 나무 조각(블록 × 수종): 원점 WF + 블록 상대 `_ipos`(x, y, z, yaw)·`_iext`(높이, 씨앗, 수종, 0). */
export interface CanopySlice {
  ox: number;
  oz: number;
  n: number;
  ipos: Float32Array;
  iext: Float32Array;
}

/** 수관 목록 공급자(나무 필드) — version은 셀이 들고 날 때 바뀐다. */
export interface CanopySource {
  readonly version: number;
  canopySlices(): Iterable<CanopySlice>;
}

export interface CanopyLayer {
  /**
   * 카메라 WF·수종 임포스터 반경 → 필요하면 프레임마다 budgetMs씩 나눠 다시 칠한다. 반환 = 이번 호출에 새 덮임을 올렸는지.
   * now(ms) = 최소 간격 판정용 시각(테스트가 넘긴다).
   */
  update(camX: number, camZ: number, radii: readonly number[], budgetMs?: number, now?: number): boolean;
}

/** 한 호출 시간 예산(ms) — 메인 스레드 단일 작업 4 ms 규칙(CLAUDE.md §5-8) 안에서 다른 시스템 몫을 남긴다. */
const BUDGET_MS = 1.0;
/**
 * 다시 칠하기 최소 간격(ms). 비행 중에는 나무 셀이 계속 들고 난다 — 바뀔 때마다 처음부터 다시 하면 끝나지 못하고 매 프레임 예산을 쓴다
 * (비행 p95 악화, A/B). 시작한 일은 끝내고, 끝난 뒤 이 간격이 지나야 다음 일을 시작한다(창 이동은 예외 — 칠한 덮임이 엉뚱한 곳).
 */
const MIN_INTERVAL_MS = 1000;
const PACK_ROWS = 64;

interface Job {
  it: Iterator<CanopySlice>;
  version: number;
  x0: number;
  z0: number;
  row: number;
}

export function createCanopyLayer(src: CanopySource): CanopyLayer {
  const acc = new Float32Array(CANOPY_SIZE * CANOPY_SIZE);
  const packed = new Uint8ClampedArray(bytes.buffer);
  const half = (CANOPY_SIZE * CANOPY_STEP_M) / 2;
  const crown: Crown = { x: 0, z: 0, r: 0 };
  let version = -1;
  let cx = Number.NaN;
  let cz = Number.NaN;
  let job: Job | null = null;
  let doneAt = Number.NEGATIVE_INFINITY;
  const start = (camX: number, camZ: number): Job => {
    if (!(Math.abs(camX - cx) < RECENTER_M && Math.abs(camZ - cz) < RECENTER_M)) {
      cx = Math.round(camX / RECENTER_M) * RECENTER_M;
      cz = Math.round(camZ / RECENTER_M) * RECENTER_M;
    }
    acc.fill(0);
    return { it: src.canopySlices()[Symbol.iterator](), version: src.version, x0: cx - half, z0: cz - half, row: -1 };
  };
  return {
    update(camX, camZ, radii, budgetMs = BUDGET_MS, now = performance.now()) {
      const far = !(Math.abs(camX - cx) < RECENTER_M && Math.abs(camZ - cz) < RECENTER_M);
      if (!job) {
        if (!far && (src.version === version || now - doneAt < MIN_INTERVAL_MS)) return false;
        job = start(camX, camZ);
      } else if (far) job = start(camX, camZ);
      const t0 = performance.now();
      while (job.row < 0) {
        const r = job.it.next();
        if (r.done) {
          job.row = 0;
          break;
        }
        const s = r.value;
        for (let i = 0; i < s.n; i++) {
          crown.x = s.ox + (s.ipos[i * 4] as number);
          crown.z = s.oz + (s.ipos[i * 4 + 2] as number);
          crown.r = (radii[s.iext[i * 4 + 2] as number] ?? 0.6) * (s.iext[i * 4] as number) * CROWN_FILL;
          splatCrown(acc, CANOPY_SIZE, CANOPY_STEP_M, job.x0, job.z0, crown);
        }
        if (performance.now() - t0 > budgetMs) return false;
      }
      while (job.row < CANOPY_SIZE) {
        const end = Math.min(CANOPY_SIZE, job.row + PACK_ROWS) * CANOPY_SIZE;
        for (let i = job.row * CANOPY_SIZE; i < end; i++) packed[i] = (acc[i] as number) * 255;
        job.row += PACK_ROWS;
        if (job.row < CANOPY_SIZE && performance.now() - t0 > budgetMs) return false;
      }
      version = job.version;
      doneAt = now;
      tex.needsUpdate = true;
      rectU.value.set(job.x0, job.z0, 1 / (CANOPY_SIZE * CANOPY_STEP_M), 1);
      job = null;
      return true;
    },
  };
}
