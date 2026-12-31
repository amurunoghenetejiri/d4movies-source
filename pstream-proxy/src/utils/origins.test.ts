import { afterEach, describe, expect, it } from 'vitest';

import { getCorsOriginHeader } from './origins';

describe('getCorsOriginHeader', () => {
  afterEach(() => {
    delete process.env.ALLOWED_ORIGINS;
  });

  it('allows every origin when ALLOWED_ORIGINS is unset', () => {
    expect(getCorsOriginHeader('https://anything.example')).toBe('*');
  });

  it('echoes an allowed origin and its subdomains', () => {
    process.env.ALLOWED_ORIGINS = 'https://my-site.com';
    expect(getCorsOriginHeader('https://my-site.com')).toBe('https://my-site.com');
    expect(getCorsOriginHeader('https://app.my-site.com')).toBe('https://app.my-site.com');
  });

  it('answers anything else with the first allowed origin', () => {
    process.env.ALLOWED_ORIGINS = 'my-site.com,other.com';
    expect(getCorsOriginHeader('https://evil.example')).toBe('https://my-site.com');
  });
});
