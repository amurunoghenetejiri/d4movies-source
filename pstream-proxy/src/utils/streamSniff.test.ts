import { describe, expect, it } from 'vitest';

import { peekBody } from '../routes/stream';

function streamOf(chunks: string[]): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const c of chunks) controller.enqueue(enc.encode(c));
      controller.close();
    },
  });
}

describe('peekBody', () => {
  it('reads only the prefix and still yields every byte', async () => {
    let pulled = 0;
    const enc = new TextEncoder();
    const source = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1;
        if (pulled > 1000) return controller.close();
        controller.enqueue(enc.encode('x'.repeat(100)));
      },
    });
    const { prefix, body } = await peekBody(source, 64);
    expect(prefix.startsWith('x')).toBe(true);
    expect(pulled).toBeLessThan(5);
    const all = await new Response(body).text();
    expect(all.length).toBe(100 * 1000);
  });

  it('spots a playlist split across chunks', async () => {
    const { prefix, body } = await peekBody(streamOf(['#EXT', 'M3U\n#EXT-X-VERSION:3\n', 'a'.repeat(80)]), 64);
    expect(prefix.startsWith('#EXTM3U')).toBe(true);
    expect(await new Response(body).text()).toBe(`#EXTM3U\n#EXT-X-VERSION:3\n${'a'.repeat(80)}`);
  });

  it('handles a body shorter than the peek', async () => {
    const { prefix, body } = await peekBody(streamOf(['#EXTM3U']), 64);
    expect(prefix).toBe('#EXTM3U');
    expect(await new Response(body).text()).toBe('#EXTM3U');
  });
});
