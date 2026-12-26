// three 패치 확인(ADR-0129): 선컴파일(호출 깊이 0)과 실제 그리기(후처리 안 = 더 깊음)가 MRT 패스에서 같은 렌더 컨텍스트를 써야 미리 만든 셰이더를 다시 만들지 않는다.
// three를 올려 패치가 빠지면 여기서 드러난다.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { type MRTNode, RenderTarget } from 'three/webgpu';
import { describe, expect, it } from 'vitest';

interface Contexts {
  get(target: RenderTarget | null, mrt: MRTNode | null, callDepth?: number): object;
}

/** RenderContexts는 내보내지 않는다 — 초기화 없는 렌더러에서 클래스를 꺼낼 수 없어 소스를 직접 읽는다. */
async function contexts(): Promise<Contexts> {
  const path = 'three/src/renderers/common/RenderContexts.js';
  const { default: RenderContexts } = (await import(path)) as { default: new (r: unknown) => Contexts };
  return new RenderContexts({ getClearDepth: () => 1, getClearStencil: () => 0 });
}

describe('three patch: render contexts', () => {
  it('shares one context per MRT pass at every call depth', async () => {
    const c = await contexts();
    const mrt = { id: 7 } as unknown as MRTNode;
    const pass = new RenderTarget(4, 4, { count: 3 });
    expect(c.get(pass, mrt, 3)).toBe(c.get(pass, mrt));
    expect(c.get(pass, { id: 8 } as unknown as MRTNode)).not.toBe(c.get(pass, mrt));
  });

  it('keeps the call depth for single-output targets (they can nest)', async () => {
    const c = await contexts();
    const mrt = { id: 7 } as unknown as MRTNode;
    const one = new RenderTarget(4, 4);
    expect(c.get(one, mrt, 4)).not.toBe(c.get(one, mrt));
    expect(c.get(one, null, 1)).not.toBe(c.get(one, null));
    expect(c.get(null, null, 1)).not.toBe(c.get(null, null));
  });

  it('is present in the bundled build the game uses', () => {
    const code = readFileSync(createRequire(import.meta.url).resolve('three/webgpu'), 'utf8');
    expect(code).toContain(
      "const renderStateKey = attachmentState + '-' + mrtState + ( ownsMRT ? '' : '-' + callDepth )",
    );
    expect(code).toContain('isShadowPassMaterial === true ? ( this.shadowPromises || null ) : null');
  });
});
