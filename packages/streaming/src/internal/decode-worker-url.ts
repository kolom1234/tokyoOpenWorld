// 디코드 워커 번들 URL(ADR-0120). 풀이 이 URL로 워커를 띄우고, apps/game은 부팅 첫머리에 같은 URL을 높은 우선순위로 선로딩한다.
import url from './decode.worker.ts?worker&url';

export const DECODE_WORKER_URL: string = url;
