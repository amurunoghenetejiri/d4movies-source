import { describe, expect, it } from 'vitest';

import { isPrivateAddress, isSafeProxyTarget } from '@/utils/ssrf';

describe('isSafeProxyTarget', () => {
  it('allows ordinary public https/http URLs', () => {
    expect(isSafeProxyTarget('https://image.tmdb.org/poster.jpg')).toBe(true);
    expect(isSafeProxyTarget('http://vault-1.uwucdn.top/seg.ts')).toBe(true);
  });

  it('rejects non-http(s) protocols', () => {
    expect(isSafeProxyTarget('file:///etc/passwd')).toBe(false);
    expect(isSafeProxyTarget('ftp://example.com/x')).toBe(false);
  });

  it('rejects unparsable URLs', () => {
    expect(isSafeProxyTarget('not a url')).toBe(false);
    expect(isSafeProxyTarget('')).toBe(false);
  });

  it('rejects localhost and loopback', () => {
    expect(isSafeProxyTarget('http://localhost:8080/admin')).toBe(false);
    expect(isSafeProxyTarget('http://127.0.0.1/internal')).toBe(false);
    expect(isSafeProxyTarget('http://127.55.0.1/internal')).toBe(false);
    expect(isSafeProxyTarget('http://[::1]/internal')).toBe(false);
  });

  it('rejects private IPv4 ranges', () => {
    expect(isSafeProxyTarget('http://10.0.0.5/')).toBe(false);
    expect(isSafeProxyTarget('http://172.16.0.5/')).toBe(false);
    expect(isSafeProxyTarget('http://172.31.255.255/')).toBe(false);
    expect(isSafeProxyTarget('http://192.168.1.1/')).toBe(false);
  });

  it('allows public IPv4 addresses that look adjacent to private ranges', () => {
    expect(isSafeProxyTarget('http://172.32.0.1/')).toBe(true);
    expect(isSafeProxyTarget('http://172.15.0.1/')).toBe(true);
    expect(isSafeProxyTarget('http://193.168.1.1/')).toBe(true);
  });

  it('rejects link-local and cloud metadata addresses', () => {
    expect(isSafeProxyTarget('http://169.254.169.254/latest/meta-data')).toBe(
      false,
    );
  });

  it('rejects IPv6 unique-local and link-local addresses', () => {
    expect(isSafeProxyTarget('http://[fd00::1]/')).toBe(false);
    expect(isSafeProxyTarget('http://[fe80::1]/')).toBe(false);
  });

  it('rejects Docker service names and internal suffixes', () => {
    expect(isSafeProxyTarget('http://frontend/shared/providers.cjs')).toBe(
      false,
    );
    expect(isSafeProxyTarget('http://backend:3000/metrics')).toBe(false);
    expect(isSafeProxyTarget('http://postgres:5432/')).toBe(false);
    expect(isSafeProxyTarget('http://printer.local/')).toBe(false);
    expect(isSafeProxyTarget('http://metadata.google.internal/')).toBe(false);
  });

  it('rejects IPv4-mapped IPv6 and reserved ranges', () => {
    expect(isSafeProxyTarget('http://[::ffff:127.0.0.1]/')).toBe(false);
    expect(isSafeProxyTarget('http://[::ffff:7f00:1]/')).toBe(false);
    expect(isSafeProxyTarget('http://0.0.0.0/')).toBe(false);
    expect(isSafeProxyTarget('http://[fd00::1]/')).toBe(false);
  });
});

describe('isPrivateAddress', () => {
  it('classifies resolved addresses', () => {
    expect(isPrivateAddress('172.18.0.4')).toBe(true);
    expect(isPrivateAddress('::ffff:10.0.0.1')).toBe(true);
    expect(isPrivateAddress('fe80::1')).toBe(true);
    expect(isPrivateAddress('104.16.1.1')).toBe(false);
    expect(isPrivateAddress('2606:4700::1')).toBe(false);
    expect(isPrivateAddress('172.32.0.1')).toBe(false);
  });
});
