import { describe, expect, it } from 'vitest';

import {
  UPSTREAM_STATUS_HEADER,
  corsSafeStatus,
  upstreamStatusHeaders,
} from '@/utils/upstream';

describe('corsSafeStatus', () => {
  it('remaps the two statuses Cloudflare hijacks', () => {
    expect(corsSafeStatus(502)).toBe(503);
    expect(corsSafeStatus(504)).toBe(503);
  });

  it('leaves every other status alone', () => {
    for (const status of [200, 206, 301, 400, 403, 404, 418, 429, 500, 503]) {
      expect(corsSafeStatus(status)).toBe(status);
    }
  });

  it('preserves the true status in a header when it remaps', () => {
    expect(upstreamStatusHeaders(502)).toEqual({
      [UPSTREAM_STATUS_HEADER]: '502',
    });
    expect(
      upstreamStatusHeaders(504, { 'Content-Type': 'text/plain' }),
    ).toEqual({
      'Content-Type': 'text/plain',
      [UPSTREAM_STATUS_HEADER]: '504',
    });
  });

  it('adds no header when nothing was remapped', () => {
    expect(upstreamStatusHeaders(404)).toEqual({});
    expect(upstreamStatusHeaders(200, { 'X-A': 'b' })).toEqual({ 'X-A': 'b' });
  });

  it('never returns a status Cloudflare would hijack', () => {
    for (let status = 100; status < 600; status += 1) {
      expect([502, 504]).not.toContain(corsSafeStatus(status));
    }
  });
});
