// 프레임 시스템: renderPrep(70: 캔버스 크기·원점 재설정·카메라·HLOD 페이드) / render(80). see docs/01-architecture.md §5, docs/07-rendering.md §1–3
import type { GameSystem } from '@sanpo/core';
import { type PerspectiveCamera, Quaternion, Vector2, Vector3, type WebGPURenderer } from 'three/webgpu';
import { NIGHT_LIGHTS_ACTIVE, type RenderContext } from './context.ts';
import { nightU } from './lighting/night.ts';
import { setLandcoverOrigin } from './materials/landcover.ts';
import { cloudAlphaCpu, updateWeatherSky } from './post/weather-sky.ts';
import { type AsyncShadows, createAsyncShadows } from './renderer/async-shadows.ts';

/** 01-architecture §5 phase 표. */
export const RENDER_PREP_PHASE = 70;
export const RENDER_PHASE = 80;

const scratchSize = new Vector2();

/** CSS 크기·DPR이 바뀐 경우에만 드로잉 버퍼 크기 갱신. */
function syncSize(
  renderer: WebGPURenderer,
  camera: PerspectiveCamera,
  canvas: HTMLCanvasElement,
  maxDpr: number,
  scale = 1,
) {
  const w = Math.max(1, canvas.clientWidth);
  const h = Math.max(1, canvas.clientHeight);
  const dpr = Math.min(globalThis.devicePixelRatio ?? 1, maxDpr) * scale;
  if (renderer.getPixelRatio() !== dpr) renderer.setPixelRatio(dpr);
  const size = renderer.getSize(scratchSize);
  if (size.x !== w || size.y !== h) {
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }
}

/** 그림자 캐시용 카메라 변화 감지(렌더 좌표 위치·방향·투영). 1 mm·≈ 0.01° 미만은 정지로 본다. */
function createMotionProbe(camera: PerspectiveCamera): () => boolean {
  const pos = new Vector3(Number.NaN, 0, 0);
  const quat = new Quaternion();
  let proj = '';
  return () => {
    const p = `${camera.fov}|${camera.aspect}|${camera.near}`;
    const moved =
      camera.position.distanceToSquared(pos) > 1e-6 || 1 - Math.abs(camera.quaternion.dot(quat)) > 1e-8 || p !== proj;
    pos.copy(camera.position);
    quat.copy(camera.quaternion);
    proj = p;
    return moved;
  };
}

const scratchCam = { x: 0, y: 0, z: 0 };

/** 소품·나무 LOD·간판 채우기(카메라 WF = 렌더 원점 + 카메라 렌더 좌표). 반환 = 풀을 다시 채웠는지. */
function syncProps(ctx: RenderContext, rebased: boolean): boolean {
  const { camera, renderOriginWF: o } = ctx.view;
  scratchCam.x = o.x + camera.position.x;
  scratchCam.y = o.y + camera.position.y;
  scratchCam.z = o.z + camera.position.z;
  const props = ctx.props.update(scratchCam, o, rebased);
  if (ctx.signalLamp) ctx.props.updateSignals(ctx.signalLamp);
  const signs = ctx.signs.update(scratchCam, o, rebased);
  const attach = ctx.attach.update(scratchCam, o, rebased);
  const crowd = ctx.crowd.update(camera, o);
  // 둘 다 매 프레임 갱신(|| 단락 평가로 열차 풀이 멈추지 않게 — M07-T04에서 발견).
  const cars = ctx.vehicles.update(camera, o);
  const trains = ctx.trains.update(camera, o);
  ctx.players.update(o);
  const vehicles = cars || trains || ctx.players.count > 0;
  ctx.farCrowd.update(camera, o, performance.now() / 1000);
  ctx.roofs.update(scratchCam); // 지붕 사진 지도 층 배정·설치(M12-T11) — 그림자·인스턴스와 무관
  // 수관 아래 지면 그늘(ADR-0118): 나무 에셋이 붙은 뒤에만(그 전엔 나무 없이 땅만 어두워진다).
  if (ctx.treeUniforms) ctx.canopy.update(scratchCam.x, scratchCam.z, ctx.treeUniforms.radii);
  return ctx.trees.update(scratchCam, o, rebased) || props || signs || attach || crowd || vehicles;
}

/** 날씨(M09-T01·T02): 빗줄기 층·구름/연무 유니폼·태양 가림 직사광. */
function syncWeather(ctx: RenderContext, dtS: number, rebased: boolean): void {
  const { view } = ctx;
  const pxAngle = (2 * Math.tan((view.camera.fov * Math.PI) / 360)) / Math.max(1, ctx.canvas.height);
  ctx.rain.update({ ...ctx.weather, dtS: dtS, pxAngle });
  const o = view.renderOriginWF;
  setLandcoverOrigin(o);
  ctx.sky.camWF.value.set(o.x + view.camera.position.x, o.y + view.camera.position.y, o.z + view.camera.position.z);
  updateWeatherSky(ctx.sky.u, { ...ctx.weather, sceneLum: ctx.post.exposure()?.lum, dtS: dtS });
  // 분위기 그레이딩(M12-T03): 바뀔 때만 LUT 재굽기(조각).
  const w = ctx.weather;
  ctx.post.setGrade(
    { sunY: w.sun.y, cover: w.cover, rainMmH: w.rainMmH, fog: w.fog, night: w.night },
    performance.now() / 1000,
  );
  // 태양 가림(M09-T02): 태양 방향 구름 덮임(셰이더와 같은 잡음) + 흐림 정도 → 직사광(흐름에 따라 구름 그림자가 지나간다).
  const occl = Math.max(cloudAlphaCpu(ctx.sky.u, ctx.weather.sun, ctx.sky.camWF.value), ctx.weather.cover ** 2);
  ctx.atmosphere.light.color.setScalar(1 - 0.88 * occl);
  // 환경맵 지면(ADR-0115): 넓은 면적 평균 가림(≈ 덮임) — 지나가는 구름 그림자마다 다시 굽지 않게.
  ctx.env.setGroundDirect(1 - 0.88 * Math.min(Math.max(ctx.weather.cover, 0), 1));
  // 야간 광원(M09-T03): 가까운 켜진 광원 → 클러스터 풀, 1.5 km 안 → 발광 스프라이트.
  const cam = ctx.sky.camWF.value;
  ctx.stations.sync(o);
  ctx.nightLights.update({
    camWF: { x: cam.x, y: cam.y, z: cam.z },
    origin: o,
    rebased,
    night: nightU.value,
    gameMs: ctx.weather.gameMs,
    dtS,
    maxActive: NIGHT_LIGHTS_ACTIVE[ctx.quality.tier],
  });
}

/** 수렴 프레임이 다 지나면 같은 작업 안에서 캔버스 스냅숏(toBlob은 호출 시점 그림) — 다음 프레임 크기 복원. */
function finishCapture(ctx: RenderContext): void {
  const c = ctx.capture;
  if (!c || --c.framesLeft > 0) return;
  ctx.capture = null;
  ctx.canvas.toBlob((b) => (b ? c.resolve(b) : c.reject(new Error('screenshot: empty canvas'))), 'image/png');
}

export function createFrameSystems(ctx: RenderContext): {
  prep: GameSystem;
  draw: GameSystem;
  shadows: AsyncShadows;
} {
  const { renderer, view, cells, hlod, counters } = ctx;
  const moved = createMotionProbe(view.camera);
  const shadows = createAsyncShadows(renderer, () => {
    counters.sceneVersion++;
  });
  let sceneVersion = -1;
  const prep: GameSystem = {
    id: 'renderPrep',
    phase: RENDER_PREP_PHASE,
    update(f) {
      syncSize(renderer, view.camera, ctx.canvas, ctx.cfg.maxPixelRatio, ctx.capture?.scale ?? 1);
      let rebased = false;
      view.prepare((origin) => {
        cells.placeAll(origin);
        ctx.atmosphere.setOrigin(origin);
        rebased = true;
      });
      ctx.library.setOrigin(view.renderOriginWF);
      if (syncProps(ctx, rebased)) counters.sceneVersion++;
      ctx.avatar.update(f.dtReal, view.renderOriginWF);
      syncWeather(ctx, f.dtReal, rebased);
      ctx.envUniforms.time.value = (ctx.envUniforms.time.value + f.dtReal) % 3600;
      counters.fading = hlod.update(f.dtReal);
      cells.syncHlodMaterials();
      ctx.batches.sync(); // 배치 인스턴스 데이터(HLOD 페이드·지붕 층 — ADR-0122 Amendment 1)
      const sceneChanged = counters.sceneVersion !== sceneVersion || counters.fading > 0;
      sceneVersion = counters.sceneVersion;
      counters.shadowUpdates =
        ctx.shadows?.schedule({
          moved: moved(),
          sceneChanged,
          rebased,
          cameraY: view.renderOriginWF.y + view.camera.position.y,
        }) ?? 0;
    },
    dispose() {},
  };
  const draw: GameSystem = {
    id: 'render',
    phase: RENDER_PHASE,
    update(f) {
      ctx.frameQueue.frame(() => ctx.compileScope.frame(() => ctx.post.render(f.dtReal)));
      // 캡처 중(고해상도 프레임)은 품질 관리자가 느린 프레임으로 보고 티어를 내리지 않게 건너뛴다.
      if (ctx.capture) finishCapture(ctx);
      else ctx.quality.onFrame(f.dtReal);
      ctx.gpuTimer.afterFrame();
      shadows.afterFrame();
      counters.frames++;
    },
    dispose: () => disposeContext(ctx),
  };
  return { prep, draw, shadows };
}

/** 렌더 컨텍스트 전체 해제(셀 → 필드 → 후처리 → 머티리얼 → 렌더러 순). */
function disposeContext(ctx: RenderContext): void {
  ctx.cells.dispose();
  ctx.props.dispose();
  ctx.trees.dispose();
  ctx.signs.dispose();
  ctx.attach.dispose();
  ctx.roofs.dispose();
  ctx.crowd.dispose();
  ctx.vehicles.dispose();
  ctx.players.dispose();
  ctx.trains.dispose();
  ctx.avatar.dispose();
  ctx.quality.dispose();
  ctx.post.dispose();
  ctx.env.dispose();
  ctx.shadows?.dispose();
  ctx.atmosphere.dispose();
  ctx.materials.dispose();
  ctx.library.dispose();
  ctx.renderer.dispose();
}
