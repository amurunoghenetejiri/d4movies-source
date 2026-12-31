import { afterEach, describe, expect, it } from 'vitest';
import {
  getProxyHeaders,
  inferFetchSite,
  getAfterResponseHeaders,
  getBlacklistedHeaders,
} from '@/utils/headers';

describe('getProxyHeaders', () => {
  it('isolates viewer and gateway headers while preserving provider fields', () => {
    const headers = new Headers({
      Origin: 'https://viewer.example',
      Referer: 'https://viewer.example/watch',
      Authorization: 'private',
      Cookie: 'session=private',
      'X-Request-ID': 'private',
      'X-Original-URI': '/private',
      'X-X-Real-Ip': '192.0.2.1',
      'X-Token': 'private',
      'X-Forwarded-Host': 'viewer.example',
      'X-CSRF-Token': 'source',
      'X-Referer': 'https://source.example/',
      Range: 'bytes=0-99',
    });
    const out = getProxyHeaders(headers);
    expect(out.get('referer')).toBe('https://source.example/');
    expect(out.get('x-csrf-token')).toBe('source');
    expect(out.get('range')).toBe('bytes=0-99');
    expect(JSON.stringify([...out])).not.toMatch(/private|viewer|192\.0\.2\.1/);
  });

  it('always sets a default User-Agent', () => {
    const out = getProxyHeaders(new Headers());
    expect(out.get('User-Agent')).toContain('Mozilla');
  });

  it('maps X-Cookie → Cookie', () => {
    const out = getProxyHeaders(new Headers({ 'X-Cookie': 'session=abc' }));
    expect(out.get('Cookie')).toBe('session=abc');
  });

  it('maps X-Referer → Referer', () => {
    const out = getProxyHeaders(
      new Headers({ 'X-Referer': 'https://example.com' }),
    );
    expect(out.get('Referer')).toBe('https://example.com');
  });

  it('maps X-Origin → Origin', () => {
    const out = getProxyHeaders(
      new Headers({ 'X-Origin': 'https://example.com' }),
    );
    expect(out.get('Origin')).toBe('https://example.com');
  });

  it('maps X-User-Agent → User-Agent (overrides default)', () => {
    const out = getProxyHeaders(
      new Headers({ 'X-User-Agent': 'CustomBot/1.0' }),
    );
    expect(out.get('User-Agent')).toBe('CustomBot/1.0');
  });

  it('does not forward X-prefixed source headers directly', () => {
    const out = getProxyHeaders(new Headers({ 'X-Cookie': 'x' }));
    expect(out.has('X-Cookie')).toBe(false);
  });
});

describe('getAfterResponseHeaders', () => {
  const saved = process.env.ALLOWED_ORIGINS;
  afterEach(() => {
    if (saved === undefined) delete process.env.ALLOWED_ORIGINS;
    else process.env.ALLOWED_ORIGINS = saved;
  });

  it('echoes back an allowed request origin', () => {
    process.env.ALLOWED_ORIGINS = 'site.example';
    const out = getAfterResponseHeaders(
      new Headers(),
      'https://example.com/final',
      'https://site.example',
    );
    expect(out['Access-Control-Allow-Origin']).toBe('https://site.example');
    expect(out['Access-Control-Expose-Headers']).toBe('*');
    expect(out['Vary']).toBe('Origin');
  });

  it('falls back to the first configured allowed host for a non-allowed origin', () => {
    process.env.ALLOWED_ORIGINS = 'site.example';
    const out = getAfterResponseHeaders(
      new Headers(),
      'https://example.com/final',
      'https://evil.example.com',
    );
    expect(out['Access-Control-Allow-Origin']).toBe('https://site.example');
  });

  it('adds X-Final-Destination', () => {
    const out = getAfterResponseHeaders(
      new Headers(),
      'https://cdn.example.com/video.mp4',
    );
    expect(out['X-Final-Destination']).toBe(
      'https://cdn.example.com/video.mp4',
    );
  });

  it('strips the query string from X-Final-Destination (signed-URL auth leak)', () => {
    const out = getAfterResponseHeaders(
      new Headers(),
      'https://cdn.example.com/video.mp4?token=secret&expires=123',
    );
    expect(out['X-Final-Destination']).toBe(
      'https://cdn.example.com/video.mp4',
    );
  });

  it('maps Set-Cookie → X-Set-Cookie', () => {
    const out = getAfterResponseHeaders(
      new Headers({ 'Set-Cookie': 'id=1' }),
      'https://x.com',
    );
    expect(out['X-Set-Cookie']).toBe('id=1');
  });

  it('does not include Set-Cookie directly in output', () => {
    const out = getAfterResponseHeaders(
      new Headers({ 'Set-Cookie': 'id=1' }),
      'https://x.com',
    );
    expect('Set-Cookie' in out).toBe(false);
  });
});

describe('getBlacklistedHeaders', () => {
  it('returns an array of strings', () => {
    const list = getBlacklistedHeaders();
    expect(Array.isArray(list)).toBe(true);
    expect(list.length).toBeGreaterThan(0);
  });

  it('includes cloudflare-specific headers', () => {
    const list = getBlacklistedHeaders();
    expect(list).toContain('cf-connecting-ip');
    expect(list).toContain('cf-ray');
    expect(list).toContain('cdn-loop');
  });

  it('includes X-prefixed proxy-header names so they are stripped from upstream', () => {
    const list = getBlacklistedHeaders();
    expect(list).toContain('X-Cookie');
    expect(list).toContain('X-Referer');
    expect(list).toContain('X-Origin');
    expect(list).toContain('X-User-Agent');
  });
});

describe('inferFetchSite', () => {
  it('matches what a browser would send', () => {
    expect(
      inferFetchSite('https://stellar.rip/api/x', 'https://stellar.rip'),
    ).toBe('same-origin');
    expect(
      inferFetchSite('https://api.stellar.gdn/x', 'https://stellar.gdn/'),
    ).toBe('same-site');
    expect(
      inferFetchSite('https://cdn.other.net/x', 'https://stellar.gdn/'),
    ).toBe('cross-site');
    expect(
      inferFetchSite('https://a.example.co.uk/x', 'https://b.example.co.uk/'),
    ).toBe('same-site');
    expect(inferFetchSite('https://x.example/', null)).toBe('cross-site');
  });

  it('is sent upstream, and a scraper can pin it', () => {
    const inferred = getProxyHeaders(
      new Headers({ 'X-Origin': 'https://stellar.rip' }),
      'https://stellar.rip/api/request-token',
    );
    expect(inferred.get('sec-fetch-site')).toBe('same-origin');
    const pinned = getProxyHeaders(
      new Headers({
        'X-Origin': 'https://stellar.rip',
        'X-Sec-Fetch-Site': 'none',
      }),
      'https://stellar.rip/',
    );
    expect(pinned.get('sec-fetch-site')).toBe('none');
  });
});
