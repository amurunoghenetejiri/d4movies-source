import { getCorsOriginHeader } from '@/utils/origins';

const MAX_PROBE_BYTES = 512 * 1024;
const STARTED = Date.now();

export default defineEventHandler((event) => {
  const origin = event.headers.get('origin');
  const allowOrigin = getCorsOriginHeader(origin);
  const corsHeaders: Record<string, string> = {
    'Access-Control-Allow-Origin': allowOrigin,
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Allow-Headers': '*',
    Vary: 'Origin',
  };
  if (allowOrigin !== '*') {
    corsHeaders['Access-Control-Allow-Credentials'] = 'true';
  }

  if (event.method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: corsHeaders,
    });
  }

  const query = getQuery(event);
  const requested = Number(query.bps);
  if (!Number.isFinite(requested) || requested <= 0) {
    return Response.json(
      {
        status: 'ok',
        uptime: Math.round((Date.now() - STARTED) / 1000),
      },
      { headers: corsHeaders },
    );
  }

  const size = Math.min(Math.floor(requested), MAX_PROBE_BYTES);
  const payload = new Uint8Array(size);
  for (let i = 0; i < size; i += 1) payload[i] = (Math.random() * 256) | 0;

  return new Response(payload, {
    headers: {
      ...corsHeaders,
      'Content-Type': 'application/octet-stream',
      'Cache-Control': 'no-store, no-cache, must-revalidate',
    },
  });
});
