// 활성 빌드 포인터(M11-T06 — 롤백 1분 이내): KV `CURRENT_BUILD:v<fv>`만 바꾼다(파일 재업로드 없음). 대상은 이미 퍼블리시된 빌드만 —
// `BUILDS:v<fv>` 목록에 있거나, 목록 읽기가 아직 옛 값일 때 `BUILD_FILES:<id>`가 있는 빌드(ADR-0026 Amendment 1).
import type { Logger } from '@sanpo/core';
import { BUILDS_KEY, CURRENT_KEY, FILES_KEY } from './publish.ts';
import type { KvClient } from './uploaders.ts';

export interface PointerState {
  current: string | null;
  builds: string[];
}

export async function readPointer(kv: KvClient, formatVersion: number): Promise<PointerState> {
  const builds = JSON.parse((await kv.get(BUILDS_KEY(formatVersion))) ?? '[]') as { buildId: string }[];
  return { current: (await kv.get(CURRENT_KEY(formatVersion))) ?? null, builds: builds.map((b) => b.buildId) };
}

/**
 * `BUILD_FILES:<id>`의 경로 수(없거나 깨졌으면 0). publish는 업로드·검증 뒤 이 키를 쓰고 그다음 목록을 다시 쓰는데,
 * 목록은 publish가 바로 앞에서 읽어 KV 읽기 캐시에 옛 값이 남는다(REST 읽기도 최종 일관 — 2026-11-30 prod에서 약 2분).
 * 이 키는 그 전에 읽은 적이 없어 새 값이 보인다. gc는 파일을 지운 뒤 이 키도 지운다.
 */
async function publishedFileCount(kv: KvClient, buildId: string): Promise<number> {
  const raw = await kv.get(FILES_KEY(buildId));
  if (!raw) return 0;
  try {
    const files: unknown = JSON.parse(raw);
    return Array.isArray(files) ? files.length : 0;
  } catch {
    return 0;
  }
}

/** 포인터를 buildId로(퍼블리시 안 된 빌드는 거부). 반환 = 바꾸기 전 값(되돌리기용). */
export async function setCurrentBuild(
  kv: KvClient,
  formatVersion: number,
  buildId: string,
  log: Logger,
): Promise<string | null> {
  const s = await readPointer(kv, formatVersion);
  if (!s.builds.includes(buildId)) {
    const files = await publishedFileCount(kv, buildId);
    if (files === 0)
      throw new Error(
        `build ${buildId} is not published (known: ${s.builds.join(', ') || 'none'}; no ${FILES_KEY(buildId)})`,
      );
    log.warn(
      `${buildId} not in ${BUILDS_KEY(formatVersion)} yet (stale KV read right after publish) — ${FILES_KEY(buildId)} lists ${files} files, switching`,
    );
  }
  await kv.put(CURRENT_KEY(formatVersion), buildId);
  log.info(`current ${s.current ?? '(none)'} → ${buildId}`);
  return s.current;
}
