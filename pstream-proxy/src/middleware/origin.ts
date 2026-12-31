import { getCorsOriginHeader } from '@/utils/origins';

export default defineEventHandler((event) => {
  const origin = event.headers.get('origin');
  if (!origin) return;
  const allowed = getCorsOriginHeader(origin);
  if (allowed !== '*' && allowed !== origin)
    return new Response(null, { status: 403, headers: { Vary: 'Origin', 'Cache-Control': 'no-store' } });
});
