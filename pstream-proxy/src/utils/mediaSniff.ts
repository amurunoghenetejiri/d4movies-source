const TS_PACKET = 188;

export function isDeclaredMedia(
  contentType: string | null | undefined,
): boolean {
  const type = (contentType ?? '').split(';')[0].trim().toLowerCase();
  if (!type) return false;
  if (type.startsWith('video/') || type.startsWith('audio/')) return true;
  return (
    type === 'application/mp4' ||
    type === 'application/dash+xml' ||
    type === 'application/vnd.apple.mpegurl'
  );
}

export function sniffMediaType(head: Uint8Array): string | null {
  if (head.length < 4) return null;
  if (head[0] === 0x47 && head.length > TS_PACKET && head[TS_PACKET] === 0x47)
    return 'video/mp2t';
  const box = String.fromCharCode(head[4], head[5], head[6], head[7]);
  if (
    head.length >= 8 &&
    /^(ftyp|styp|moof|moov|sidx|free|skip|mdat)$/.test(box)
  )
    return 'video/mp4';
  if (head[0] === 0x49 && head[1] === 0x44 && head[2] === 0x33)
    return 'audio/aac';
  if (head[0] === 0xff && (head[1] & 0xf6) === 0xf0) return 'audio/aac';
  return null;
}

export async function peekBytes(
  source: ReadableStream<Uint8Array> | null,
  minBytes: number,
): Promise<{ head: Uint8Array; body: ReadableStream<Uint8Array> | null }> {
  if (!source) return { head: new Uint8Array(0), body: source };
  const reader = source.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  let done = false;
  try {
    while (size < minBytes) {
      const next = await reader.read();
      if (next.done) {
        done = true;
        break;
      }
      chunks.push(next.value);
      size += next.value.byteLength;
    }
  } catch (error) {
    reader.releaseLock();
    throw error;
  }
  const head = new Uint8Array(Math.min(size, minBytes));
  let at = 0;
  for (const chunk of chunks) {
    if (at >= head.length) break;
    head.set(chunk.subarray(0, head.length - at), at);
    at += chunk.byteLength;
  }
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      if (done) controller.close();
    },
    async pull(controller) {
      const next = await reader.read();
      if (next.done) controller.close();
      else controller.enqueue(next.value);
    },
    cancel(reason) {
      return reader.cancel(reason);
    },
  });
  return { head, body };
}

export function startsAtZero(
  status: number,
  contentRange: string | null,
): boolean {
  if (status === 200) return true;
  if (status !== 206 || !contentRange) return false;
  return /^bytes\s+0-/i.test(contentRange.trim());
}
