import { getCorsOriginHeader } from '@/utils/origins';
import { getQualities, rememberQuality } from '@/utils/streamCache';
import { readKey } from '@/utils/destination';

export default defineEventHandler(async (event) => {
  const corsHeaders: Record<string, string> = {
    'Cache-Control': 'private, no-store',
    'Access-Control-Allow-Origin': getCorsOriginHeader(
      event.headers.get('origin'),
    ),
    Vary: 'Origin',
  };

  if (
    event.method === 'OPTIONS' &&
    event.headers.get('origin') &&
    event.headers.get('access-control-request-method')
  ) {
    return new Response(null, {
      status: 204,
      headers: {
        ...corsHeaders,
        'Access-Control-Allow-Methods': '*',
        'Access-Control-Allow-Headers': '*',
        'Access-Control-Max-Age': '86400',
      },
    });
  }

  const key = readKey(getQuery(event).key as string | undefined);
  if (!key) {
    return Response.json(
      { error: 'Missing key' },
      { status: 400, headers: corsHeaders },
    );
  }

  if (event.method === 'GET') {
    return Response.json(
      { qualities: getQualities(key) },
      { headers: corsHeaders },
    );
  }

  if (event.method === 'POST') {
    const body = (await readBody(event).catch(() => null)) as {
      source?: unknown;
      quality?: unknown;
    } | null;
    if (
      !body ||
      typeof body.source !== 'string' ||
      typeof body.quality !== 'string'
    ) {
      return Response.json(
        { error: 'Invalid payload' },
        { status: 400, headers: corsHeaders },
      );
    }
    rememberQuality(key, body.source, body.quality);
    return Response.json({ ok: true }, { headers: corsHeaders });
  }

  throw createError({ statusCode: 405, statusMessage: 'Method Not Allowed' });
});
