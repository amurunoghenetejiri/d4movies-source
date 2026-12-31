import { describe, expect, it } from 'vitest';
import { encodingKey, keyAdvert, readDestination, readKey } from './destination';

function encode(text: string, key: string, iv = 0x5a): string {
  const bytes = new TextEncoder().encode(text);
  let hex = iv.toString(16).padStart(2, '0');
  bytes.forEach((b, i) => {
    hex += (b ^ key.charCodeAt((i + iv) % key.length) ^ iv).toString(16).padStart(2, '0');
  });
  return hex;
}

describe('destinations', () => {
  it('reads plain URLs as they are', () => {
    expect(readDestination('https://postman-echo.com/get')).toBe('https://postman-echo.com/get');
  });

  it('decodes a destination encoded with the advertised key', () => {
    const url = 'https://postman-echo.com/get?a=1&b=2';
    expect(readDestination(encode(url, keyAdvert().ok))).toBe(url);
  });

  it('leaves what it cannot decode alone', () => {
    expect(readDestination('deadbeef')).toBe('deadbeef');
    expect(readDestination(encode('https://x.example', 'ffffffffffffffffffffffffffffffff'))).not.toMatch(/^https:\/\/x/);
  });

  it('decodes cache keys too', () => {
    expect(readKey(encode('tmdb-550-movie', encodingKey()))).toBe('tmdb-550-movie');
    expect(readKey('tmdb-550-movie')).toBe('tmdb-550-movie');
  });
});
