const KEY = '5f3c9a1e7b2d4f60a8c1e9b37d5f2a46';
const DAY = 86_400;

export function encodingKey(): string {
  return KEY;
}

export function keyAdvert(): { ok: string; oe: number } {
  return { ok: encodingKey(), oe: Math.floor(Date.now() / 1000) + DAY };
}

function decode(hex: string, key: string): string | null {
  const iv = parseInt(hex.slice(0, 2), 16);
  const bytes = new Uint8Array(hex.length / 2 - 1);
  for (let i = 0; i < bytes.length; i++) {
    const enc = parseInt(hex.slice(2 + i * 2, 4 + i * 2), 16);
    bytes[i] = enc ^ key.charCodeAt((i + iv) % key.length) ^ iv;
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

function encoded(value: string): boolean {
  return value.length >= 4 && value.length % 2 === 0 && /^[0-9a-f]+$/i.test(value);
}

export function readDestination(value: string | null | undefined): string {
  const raw = (value ?? '').trim();
  if (!raw || /^(https?|data):/i.test(raw) || !encoded(raw)) return raw;
  const url = decode(raw, encodingKey());
  return url && /^(https?|data):/i.test(url) ? url : raw;
}

export function readKey(value: string | null | undefined): string | undefined {
  const raw = (value ?? '').trim();
  if (!raw) return undefined;
  if (!encoded(raw)) return raw;
  const key = decode(raw, encodingKey());
  return key && /^[\x20-\x7e]+$/.test(key) ? key : raw;
}
