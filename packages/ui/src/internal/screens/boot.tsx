// 부팅·로딩 화면: 로고, 단계(기능 → 월드 → 셰이더 → 출발 지역), 진행 막대, 팁(8 s마다), WebGPU·격리 상태, 오류, 점검(킬 스위치 — ADR-0104).
import { useEffect, useState } from 'preact/hooks';
import type { LoadingModel } from '../../api.ts';
import { t, tm } from '../i18n/t.ts';

const TIPS = 6;
const TIP_MS = 8000;

/**
 * 메뉴 모양(방사 그라데이션·둥근 테두리·포커스 고리)을 로딩 중에 거의 투명하게 한 번 그린다(ADR-0128). Chrome은 처음 보는 모양마다 GPU
 * 프로세스에서 셰이더를 컴파일하고 그동안 게임 그리기도 멈춘다 — 처음 온 사람은 첫 Esc에서 0.6–0.8 s 멈췄다.
 */
export function StyleWarmup() {
  return (
    <div class="style-warmup menu" aria-hidden="true">
      <span class="btn" />
      <span class="btn focused" />
    </div>
  );
}

export function BootScreen(p: { loading: LoadingModel }) {
  const l = p.loading;
  const [tip, setTip] = useState(1);
  useEffect(() => {
    const id = setInterval(() => setTip((n) => (n % TIPS) + 1), TIP_MS);
    return () => clearInterval(id);
  }, []);
  const err = l.stage === 'error';
  const maintenance = l.stage === 'maintenance';
  return (
    <div class="screen boot" data-screen="boot">
      <StyleWarmup />
      <div class="boot-center">
        <h1 class="logo">
          TOKYO SANPO<span>{t('app.name')}</span>
        </h1>
        <div class="boot-stage" data-stage={l.stage}>
          {t(`boot.stage.${l.stage}`)}
          {l.detail ? <span class="boot-detail"> · {tm(l.detail)}</span> : null}
        </div>
        {err || maintenance ? null : (
          <div class="progress">
            <div class="progress-fill" style={{ width: `${Math.round(Math.min(1, l.progress) * 100)}%` }} />
          </div>
        )}
        {maintenance ? (
          <div class="boot-maintenance">
            <p>{t('boot.maintenanceHint')}</p>
          </div>
        ) : err ? (
          <div class="boot-error">
            <p>{t('boot.errorHint')}</p>
            <pre>{l.error}</pre>
          </div>
        ) : (
          <p class="tip">{t(`boot.tip.${tip}`)}</p>
        )}
      </div>
      <div class="boot-caps">
        {l.webgpu === null ? null : <span>{t(l.webgpu ? 'boot.gpu.webgpu' : 'boot.gpu.webgl')}</span>}
        {l.isolated === false ? <span class="warn">{t('boot.isolated.off')}</span> : null}
      </div>
    </div>
  );
}
