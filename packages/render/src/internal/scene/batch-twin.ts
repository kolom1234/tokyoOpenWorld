// 배치 페이지 쌍둥이(렌더 CPU 3차 2단계, ADR-0122 Amendment 1): 주 페이지와 정점·색인 버퍼·기하 정보·행렬 텍스처·인스턴스 데이터를 함께 쓰고
// 머티리얼만 다른 두 번째 렌더 객체 — 파사드 깊이 선패스(같은 보이기), HLOD 디더 변형(보이기 맞바꿈).
// 인스턴스 보이기와 컬링 결과(indirect 텍스처·multiDraw 배열)는 따로 둔다: 같은 패스에서 한 indirect 텍스처를 두 객체가 다른 내용으로 올리면
// 나중 업로드가 앞 draw를 덮는다(queue.writeTexture는 그 패스 submit보다 먼저 실행된다). three r186 내부 필드에 기댄다.
import { BatchedMesh, type BufferGeometry, type DataTexture, type Material } from 'three/webgpu';
import type { InstanceDataHost } from '../materials/instance-data.ts';

interface InstanceInfo {
  visible: boolean;
  active: boolean;
  geometryIndex: number;
}

interface Internals {
  geometry: BufferGeometry;
  _geometryInfo: unknown[];
  _instanceInfo: InstanceInfo[];
  _matricesTexture: DataTexture;
  _indirectTexture: DataTexture;
  _geometryInitialized: boolean;
  _visibilityChanged: boolean;
}

export class BatchTwin extends BatchedMesh implements InstanceDataHost {
  readonly instanceData: DataTexture | null;

  constructor(primary: BatchedMesh, material: Material, instanceData: DataTexture | null) {
    super(primary.maxInstanceCount, 1, 1, material);
    const self = this as unknown as Internals;
    const src = primary as unknown as Internals;
    this.geometry.dispose();
    self.geometry = src.geometry;
    self._matricesTexture.dispose();
    self._matricesTexture = src._matricesTexture;
    self._geometryInfo = src._geometryInfo;
    // getBoundingSphereAt은 geometryId < _geometryCount만 본다 → 주 페이지 값을 따라간다.
    Object.defineProperty(this, '_geometryCount', {
      get: () => (src as unknown as { _geometryCount: number })._geometryCount,
    });
    self._geometryInitialized = true;
    this.instanceData = instanceData;
    this.frustumCulled = false;
    this.perObjectFrustumCulled = true;
    this.sortObjects = true;
    this.matrixAutoUpdate = false;
  }

  /** 주 페이지 인스턴스 `id`(기하 `geometryIndex`)를 같은 번호로 연다. */
  openInstance(id: number, geometryIndex: number, visible: boolean): void {
    const info = (this as unknown as Internals)._instanceInfo;
    while (info.length <= id) info.push({ visible: false, active: false, geometryIndex: -1 });
    info[id] = { visible, active: true, geometryIndex };
    this.changed();
  }

  closeInstance(id: number): void {
    const e = (this as unknown as Internals)._instanceInfo[id];
    if (!e) return;
    e.active = false;
    e.visible = false;
    this.changed();
  }

  show(id: number, visible: boolean): void {
    const e = (this as unknown as Internals)._instanceInfo[id];
    if (!e || e.visible === visible) return;
    e.visible = visible;
    this.changed();
  }

  /** 보이는 인스턴스가 없으면 객체째 숨긴다 — 빈 렌더 객체도 패스마다 ≈ 8 µs(HLOD 디더 쌍둥이는 대부분 비어 있다). */
  private changed(): void {
    const info = (this as unknown as Internals)._instanceInfo;
    (this as unknown as Internals)._visibilityChanged = true;
    this.visible = info.some((e) => e.active && e.visible);
  }

  isShown(id: number): boolean {
    const e = (this as unknown as Internals)._instanceInfo[id];
    return e?.active === true && e.visible;
  }

  /** 자기 indirect 텍스처만 — 정점·색인·행렬·인스턴스 데이터는 주 페이지 것. */
  override dispose(): this {
    (this as unknown as Internals)._indirectTexture.dispose();
    return this;
  }
}
