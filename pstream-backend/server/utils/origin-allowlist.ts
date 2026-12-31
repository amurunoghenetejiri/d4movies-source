function toHostname(value: string): string {
  const trimmed = value.trim().toLowerCase();
  if (!trimmed) return '';
  try {
    return new URL(trimmed.includes('://') ? trimmed : `https://${trimmed}`).hostname;
  } catch {
    return trimmed;
  }
}

function configuredHosts(): string[] {
  return (process.env.ALLOWED_ORIGINS ?? '').split(',').map(toHostname).filter(Boolean);
}

function isFirstPartyNonBrowser(origin: string | undefined): boolean {
  if (!origin) return true;
  return /^(chrome|moz|safari-web)-extension:\/\//.test(origin.toLowerCase());
}

export function isOriginAllowed(origin: string | undefined): boolean {
  const allowed = configuredHosts();
  if (allowed.length === 0) return true;
  if (isFirstPartyNonBrowser(origin)) return true;
  const host = toHostname(origin ?? '');
  return allowed.some(a => host === a || host.endsWith(`.${a}`));
}
