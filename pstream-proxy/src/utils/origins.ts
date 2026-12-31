import { env } from './env';

function allowedHosts(): string[] {
  return (env('ALLOWED_ORIGINS') ?? '')
    .split(',')
    .map((entry) =>
      entry
        .trim()
        .replace(/^[a-z][a-z0-9+.-]*:\/\//i, '')
        .split(/[/?#]/)[0]
        .replace(/:\d+$/, '')
        .replace(/^(\*\.|\.)/, '')
        .toLowerCase(),
    )
    .filter(Boolean);
}

function hostnameOf(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    return new URL(value).hostname;
  } catch {
    return null;
  }
}

export function getCorsOriginHeader(origin: string | null | undefined): string {
  const allowed = allowedHosts();
  if (allowed.length === 0) return '*';
  const hostname = hostnameOf(origin);
  if (hostname && allowed.some((h) => hostname === h || hostname.endsWith(`.${h}`))) return origin as string;
  return `https://${allowed[0]}`;
}
