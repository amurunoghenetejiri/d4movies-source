import { describe, expect, it } from 'vitest';

import {
  isDeclaredMedia,
  peekBytes,
  sniffMediaType,
  startsAtZero,
} from '@/utils/mediaSniff';

function ts(packets = 3): Uint8Array {
  const out = new Uint8Array(188 * packets);
  for (let i = 0; i < packets; i += 1) out[i * 188] = 0x47;
  return out;
}

describe('isDeclaredMedia', () => {
  it('trusts media types and playlist types', () => {
    for (const type of [
      'video/mp2t',
      'video/mp4; codecs="avc1"',
      'audio/aac',
      'application/mp4',
      'application/vnd.apple.mpegurl',
    ]) {
      expect(isDeclaredMedia(type)).toBe(true);
    }
  });
  it('does not trust the types CDNs disguise segments with', () => {
    for (const type of [
      'text/html; charset=UTF-8',
      'image/jpeg',
      'image/png',
      'text/plain',
      'application/octet-stream',
      '',
      null,
      undefined,
    ]) {
      expect(isDeclaredMedia(type)).toBe(false);
    }
  });
});

describe('sniffMediaType', () => {
  it('recognises MPEG-TS by two sync bytes', () => {
    expect(sniffMediaType(ts())).toBe('video/mp2t');
  });

  it('does not take a lone 0x47 ("G") for a TS packet', () => {
    const notTs = new Uint8Array(400);
    notTs[0] = 0x47;
    expect(sniffMediaType(notTs)).toBeNull();
    expect(
      sniffMediaType(new TextEncoder().encode('Gone away, nothing here')),
    ).toBeNull();
  });

  it('needs the second sync byte, so a short body starting with "G" is not TS', () => {
    expect(sniffMediaType(ts(1))).toBeNull();
    expect(sniffMediaType(ts(1).subarray(0, 100))).toBeNull();
    expect(sniffMediaType(ts(2))).toBe('video/mp2t');
  });

  it('recognises fragmented/ISO BMFF boxes', () => {
    const box = (type: string) => {
      const b = new Uint8Array(16);
      b.set(new TextEncoder().encode(type), 4);
      return b;
    };
    for (const type of ['ftyp', 'styp', 'moof', 'moov', 'sidx'])
      expect(sniffMediaType(box(type))).toBe('video/mp4');
  });

  it('recognises packed AAC audio', () => {
    expect(
      sniffMediaType(new Uint8Array([0x49, 0x44, 0x33, 0x04, 0, 0, 0, 0])),
    ).toBe('audio/aac');
    expect(
      sniffMediaType(new Uint8Array([0xff, 0xf1, 0x50, 0x80, 0, 0, 0, 0])),
    ).toBe('audio/aac');
  });

  it('refuses HTML and images (a block page must stay a block page)', () => {
    expect(
      sniffMediaType(new TextEncoder().encode('<!DOCTYPE html><html>')),
    ).toBeNull();
    expect(
      sniffMediaType(
        new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46]),
      ),
    ).toBeNull();
    expect(
      sniffMediaType(
        new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      ),
    ).toBeNull();
  });

  it('says nothing on too little data', () => {
    expect(sniffMediaType(new Uint8Array([0x47]))).toBeNull();
  });
});

describe('startsAtZero', () => {
  it('is true for a whole response and for a range from byte 0', () => {
    expect(startsAtZero(200, null)).toBe(true);
    expect(startsAtZero(206, 'bytes 0-524287/1048576')).toBe(true);
  });
  it('is false for a range from the middle or one without a Content-Range', () => {
    expect(startsAtZero(206, 'bytes 524288-1048575/1048576')).toBe(false);
    expect(startsAtZero(206, null)).toBe(false);
  });
});

describe('peekBytes', () => {
  function streamOf(...parts: Uint8Array[]) {
    return new ReadableStream<Uint8Array>({
      start(controller) {
        for (const p of parts) controller.enqueue(p);
        controller.close();
      },
    });
  }
  async function drain(body: ReadableStream<Uint8Array> | null) {
    const buf = await new Response(body).arrayBuffer();
    return new Uint8Array(buf);
  }

  it('returns the head and still yields every byte', async () => {
    const all = ts(4);
    const { head, body } = await peekBytes(
      streamOf(all.subarray(0, 100), all.subarray(100, 300), all.subarray(300)),
      200,
    );
    expect(head.length).toBe(200);
    expect(Array.from(head)).toEqual(Array.from(all.subarray(0, 200)));
    expect(Array.from(await drain(body))).toEqual(Array.from(all));
  });

  it('handles a body shorter than the peek', async () => {
    const small = new Uint8Array([1, 2, 3]);
    const { head, body } = await peekBytes(streamOf(small), 64);
    expect(Array.from(head)).toEqual([1, 2, 3]);
    expect(Array.from(await drain(body))).toEqual([1, 2, 3]);
  });

  it('handles a null body', async () => {
    const { head, body } = await peekBytes(null, 64);
    expect(head.length).toBe(0);
    expect(body).toBeNull();
  });

  it('propagates cancel to the upstream reader', async () => {
    let cancelled = false;
    const source = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(new Uint8Array(1024));
      },
      cancel() {
        cancelled = true;
      },
    });
    const { body } = await peekBytes(source, 64);
    await body!.cancel('client gone');
    expect(cancelled).toBe(true);
  });
});
