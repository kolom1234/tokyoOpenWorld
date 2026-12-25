// 배치 페이지 속성 형식(ADR-0122): 셀 원본 형식 → 페이지·GPU 형식 규칙, 형식 키, 구간 복사 도우미. batch-page.ts가 쓴다.
import type { BufferAttribute, BufferGeometry } from 'three/webgpu';
import type { RangeUpload } from './batch-upload.ts';

export type Typed = Float32Array | Uint32Array | Uint16Array | Uint8Array | Int8Array | Int32Array | Int16Array;
export interface TypedCtor {
  new (n: number): Typed;
  new (buffer: ArrayBufferLike, byteOffset: number, length: number): Typed;
  readonly BYTES_PER_ELEMENT: number;
}

/**
 * 페이지 성분 수: 3성분 8·16비트(법선 Int8×3·전선 `_off`)는 4로 늘려 둔다 — three r186 WebGPU는 4바이트 맞춤이 안 되는 속성을 올릴 때 늘리는데,
 * **갱신할 때마다 배열 전체를 정점 단위로 다시 늘린다**(셀 하나 넣을 때 페이지 전체 복사 — 순간이동 측정 updateAttribute 2.8 ms/프레임). 셰이더는 .xyz만 읽는다.
 */
export function pagedItemSize(a: BufferAttribute): number {
  return a.itemSize === 3 && (a.array as Typed).BYTES_PER_ELEMENT < 4 ? 4 : a.itemSize;
}

/**
 * GPU 쪽 배열 형식 — three r186 createAttribute와 같은 규칙: 정규화 안 된 8·16비트 정수는 32비트로 바꿔 올린다(sint32·uint32 정점 형식).
 * WebGPU 페이지는 처음부터 이 형식으로 만든다(직접 만든 GPU 버퍼·선컴파일 페이지가 three가 바꾼 형식과 같게).
 */
export function gpuArrayType(a: BufferAttribute): TypedCtor {
  const C = a.array.constructor as TypedCtor;
  if (a.normalized) return C;
  if (C === (Int16Array as unknown) || C === (Int8Array as unknown)) return Int32Array as unknown as TypedCtor;
  if (C === (Uint16Array as unknown) || C === (Uint8Array as unknown)) return Uint32Array as unknown as TypedCtor;
  return C;
}

/** GPU 버퍼를 직접 만들 수 있는 형식(모든 속성 정점 보폭이 4의 배수 — three가 늘리지 않고, 구간 복사가 4바이트에 맞는다). */
export function gpuOwnable(template: BufferGeometry): boolean {
  return Object.values(template.attributes).every((attr) => {
    const a = attr as BufferAttribute;
    return (pagedItemSize(a) * gpuArrayType(a).BYTES_PER_ELEMENT) % 4 === 0;
  });
}

/** 페이지 형식 키(이름·배열 타입·페이지 성분 수·정규화 + 색인 유무) — 같으면 한 페이지에 넣는다(정점 버퍼 형식이 파이프라인에 고정). */
export function layoutKey(g: BufferGeometry): string {
  const attrs = Object.entries(g.attributes)
    .map(([name, a]) => {
      const b = a as BufferAttribute;
      return `${name}:${b.array.constructor.name}:${pagedItemSize(b)}:${b.normalized ? 1 : 0}`;
    })
    .sort();
  return `${attrs.join(',')}|${g.index ? 'i' : '-'}`;
}

export function rangeOf(attr: BufferAttribute, start: number, count: number): RangeUpload {
  const bpe = (attr.array as Typed).BYTES_PER_ELEMENT;
  return { attr, byteOffset: start * bpe, byteLength: count * bpe };
}

/** 3성분 → 4성분(넷째 = 0) 복사. */
export function padInto(dst: Typed, offset: number, src: Typed, count: number): void {
  for (let i = 0; i < count; i++) {
    const s = i * 3;
    const d = offset + i * 4;
    dst[d] = src[s] as number;
    dst[d + 1] = src[s + 1] as number;
    dst[d + 2] = src[s + 2] as number;
    dst[d + 3] = 0;
  }
}
