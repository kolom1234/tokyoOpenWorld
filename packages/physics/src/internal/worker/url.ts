// physics 워커 번들 URL(ADR-0120). service가 이 URL로 워커를 띄우고, apps/game은 부팅 첫머리에 같은 URL을 높은 우선순위로 선로딩한다.
import url from './physics.worker.ts?worker&url';

export const PHYSICS_WORKER_URL: string = url;
