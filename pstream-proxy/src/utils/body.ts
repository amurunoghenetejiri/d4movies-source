import type { H3Event } from 'h3';

export function hasBody(event: H3Event) {
  const method = event.method.toUpperCase();
  return ['PUT', 'POST', 'PATCH', 'DELETE'].includes(method);
}

export async function getBodyBuffer(
  event: H3Event,
): Promise<Uint8Array<ArrayBuffer> | undefined> {
  if (!hasBody(event)) return undefined;
  const raw = await readRawBody(event, false);
  return raw ? new Uint8Array(raw) : undefined;
}
