// 파사드 부착물 절차 모델(M12-T10, ADR-0113): 원점 = 벽면 위 바닥 중심, 로컬 +Z = 벽 바깥(파이프라인 yaw 규약), 정점색(선형) × 인스턴스 팔레트.
// 실외기 = 몸체(벽에서 0.08–0.36 m) + 팬 그릴 원판 + 옆판 + 받침 브래킷 2개, 배관 커버·선홈통 = 길이 1 m(인스턴스 y 배율 = 길이). 치수 = 파이프라인 attach.ts.
import { AC_UNIT_SIZE } from '@sanpo/tile-format';
import type { BufferGeometry } from 'three/webgpu';
import { PartBuilder } from '../props/geo.ts';

/** 실외기 치수(m) = tile-format AC_UNIT_SIZE(파이프라인 배치와 공유) + 벽 쪽 틈(배관 자리). */
export const AC_SIZE = { ...AC_UNIT_SIZE, back: 0.08 } as const;
const BRACKET = 0x5a5d60;

export function acUnitModel(): BufferGeometry {
  const { w, h, front, back } = AC_SIZE;
  const b = new PartBuilder();
  b.box(0, h / 2, (front + back) / 2, w, h, front - back, 0xdcd8cd);
  // 팬 그릴(앞면 왼쪽 원판)·열교환기 옆판(앞면 오른쪽 띠 — 살짝 어둡게).
  b.cyl(-0.12, h / 2, front, 0.2, 0.2, 0.012, 10, 0x34373a, 'z');
  b.box(0.26, h / 2, front + 0.004, 0.18, h - 0.12, 0.008, 0xbfbbb0);
  for (const x of [-0.28, 0.28]) {
    // 받침 가로대: 벽(z = 0)에서 앞면 2 cm 안쪽까지(파이프라인 벽 앞 여유 = 앞면 기준).
    b.box(x, -0.025, (front - 0.02) / 2, 0.04, 0.05, front - 0.02, BRACKET);
    b.box(x, -0.19, 0.02, 0.04, 0.33, 0.04, BRACKET);
  }
  return b.build();
}

/** 배관 커버(配管化粧カバー): 폭 0.10 × 깊이 0.07, 길이 1 m. */
export function ductModel(): BufferGeometry {
  return new PartBuilder().box(0, 0.5, 0.035, 0.1, 1, 0.07, 0xe8e3d5).build();
}

/** 선홈통(竪樋): 반지름 0.05, 벽에서 0.04 m 띄움, 길이 1 m. */
export function drainModel(): BufferGeometry {
  return new PartBuilder().cyl(0, 0, 0.09, 0.05, 0.05, 1, 8, 0x9a9a96).build();
}
