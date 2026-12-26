// 야간 광원 클러스터 조명(ADR-0124): three ClusteredLighting에 광원을 장면 그래프 대신 풀(night-lights.ts)에서 직접 준다.
// 장면에 PointLight 1024개를 달아 두면 패스마다 three가 전부 훑고(그리기 목록·행렬 갱신·광원 목록), 낮에도 정렬·텍스처 업로드·컴퓨트가 돌았다.
// 켜진 광원이 없으면 클러스터를 한 번만 비우고 그 뒤 갱신을 건너뛴다. 셰이더 그래프는 광원 수와 무관(고정 용량)이라 재컴파일이 없다.
import { ClusteredLighting } from 'three/examples/jsm/lighting/ClusteredLighting.js';
import ClusteredLightsNode from 'three/examples/jsm/tsl/lighting/ClusteredLightsNode.js';
import type { Camera, Light, NodeFrame, WebGPURenderer } from 'three/webgpu';

/** 켜진 광원 목록(같은 배열을 제자리에서 바꾼다 — 재배정 때). */
export type LitLights = readonly Light[];

/** r186 ClusteredLightsNode 내부(d.ts에 없음) — three를 올리면 다시 확인. */
interface NodeInternals {
  clusteredLights: Light[];
  _compute: object | null;
  _cameraNear: { value: number };
  _cameraFar: { value: number };
  updateProgram(renderer: unknown): void;
  updateLightsTexture(camera: Camera): void;
}

type Proto = { updateLightsTexture(this: unknown, c: Camera): void; updateBefore(this: unknown, f: NodeFrame): void };
const base = ClusteredLightsNode.prototype as unknown as Proto;

export class PoolLightsNode extends ClusteredLightsNode {
  private readonly lit: LitLights;
  /**
   * 광원 0개로 클러스터를 비운 컴퓨트(격자 크기가 바뀌면 새 객체 → 다시 비운다). 이름이 `_`로 시작해야 한다 — three는 노드의 다른 필드를 모두
   * 자식으로 보고 캐시 키에 넣는다. 컴퓨트 노드가 여기 들어갔다 나올 때마다(해 뜰 녘·해 질 녘) 렌더 객체 전부를 다시 만들어 수 초 멈췄다(ADR-0126).
   */
  private _clearedFor: object | null = null;

  constructor(maxLights: number, lit: LitLights) {
    super(maxLights);
    this.lit = lit;
  }

  /** 장면 광원 대신 풀의 켜진 광원으로 채운다(장면 쪽 목록은 태양·반구뿐). */
  updateLightsTexture(camera: Camera): void {
    const self = this as unknown as NodeInternals;
    const own = self.clusteredLights;
    self.clusteredLights = this.lit as Light[];
    base.updateLightsTexture.call(this, camera);
    self.clusteredLights = own;
  }

  override updateBefore(frame: NodeFrame): undefined {
    const self = this as unknown as NodeInternals;
    self.updateProgram(frame.renderer);
    if (this.lit.length === 0 && this._clearedFor !== null && this._clearedFor === self._compute) {
      // 클러스터가 전부 비어 있다 → 조각 셰이더는 첫 칸에서 끝난다. 깊이 조각 번호 계산용 near·far만 맞춘다.
      const cam = frame.camera as unknown as { near: number; far: number };
      self._cameraNear.value = cam.near;
      self._cameraFar.value = cam.far;
      return;
    }
    base.updateBefore.call(this, frame);
    this._clearedFor = this.lit.length === 0 ? self._compute : null;
  }
}

class PoolLighting extends ClusteredLighting {
  private readonly lit: LitLights;

  constructor(maxLights: number, lit: LitLights) {
    super(maxLights);
    this.lit = lit;
  }

  override createNode(lights: Light[] = []): ClusteredLightsNode {
    const n = new PoolLightsNode(this.maxLights, this.lit);
    n.setLights(lights);
    return n;
  }
}

/** 렌더러 조명 체계를 풀 광원 클러스터 조명으로(첫 렌더 전 — 조명 노드는 장면마다 한 번 만들어진다). */
export function usePoolLighting(renderer: WebGPURenderer, maxLights: number, lit: LitLights): void {
  renderer.lighting = new PoolLighting(maxLights, lit) as unknown as WebGPURenderer['lighting'];
}
