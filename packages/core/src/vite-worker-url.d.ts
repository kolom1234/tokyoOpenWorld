// Vite `?worker&url` 가져오기(ADR-0120): 워커 번들의 URL 문자열(빌드 = `/assets/<name>.worker-<hash>.js`, dev = 변환 모듈 URL).
// 워커 생성과 부팅 선로딩(apps/game worker-prefetch)이 같은 URL을 쓰게 한다. tsconfig `types: []`라 vite/client 대신 이것만 선언한다.
declare module '*?worker&url' {
  const url: string;
  export default url;
}
