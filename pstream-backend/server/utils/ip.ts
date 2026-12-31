import type { H3Event, EventHandlerRequest } from 'h3';

export function getIp(event: H3Event<EventHandlerRequest>): string {
  const cfIp = getHeader(event, 'CF-Connecting-IP')?.trim();
  if (cfIp) return cfIp;
  return getRequestIP(event, { xForwardedFor: true }) ?? 'unknown';
}

export function getClientNetwork(ip: string | null | undefined): string {
  if (!ip) return '';
  const clean = ip.trim().toLowerCase();
  const v4 = clean.match(/^(?:::ffff:)?(\d{1,3}\.\d{1,3}\.\d{1,3})\.\d{1,3}$/);
  if (v4) return v4[1];
  if (!clean.includes(':')) return clean;
  const [head, tail = ''] = clean.split('::');
  const headParts = head ? head.split(':') : [];
  const tailParts = tail ? tail.split(':') : [];
  const missing = clean.includes('::') ? Math.max(0, 8 - headParts.length - tailParts.length) : 0;
  const groups = [...headParts, ...Array(missing).fill('0'), ...tailParts];
  return groups
    .slice(0, 3)
    .map(g => (g ? g.replace(/^0+(?=.)/, '') : '0'))
    .join(':');
}

export function isOwnIpTool(tool: string | null | undefined): boolean {
  return tool === 'extension' || tool === 'desktop' || tool === 'android';
}
