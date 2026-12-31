import { getCorsOriginHeader } from '@/utils/origins';
import { deleteEntry, getEntry, isValidRunOutput, setEntry } from '@/utils/streamCache';
import { readKey } from '@/utils/destination';

export default defineEventHandler(async (event) => {
  const corsHeaders: Record<string, string> = {
    'Cache-Control': 'private, no-store',
    'Access-Control-Allow-Origin': getCorsOriginHeader(event.headers.get('origin')),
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
    return Response.json({ error: 'Missing key' }, { status: 400, headers: corsHeaders });
  }

  if (event.method === 'GET') {
    const value = getEntry(key);
    return Response.json(
      value ? { found: true, output: value, validated: false } : { found: false, output: null },
      { headers: corsHeaders },
    );
  }

  if (event.method === 'POST') {
    const body = await readBody(event).catch(() => null);
    if (!isValidRunOutput(body)) {
      return Response.json({ error: 'Invalid stream payload' }, { status: 400, headers: corsHeaders });
    }
    setEntry(key, body);
    return Response.json({ ok: true, stored: true }, { headers: corsHeaders });
  }

  if (event.method === 'DELETE') {
    const only = getQuery(event).source;
    const current = getEntry(key) as { source?: string } | null;
    if (!only || current?.source === only) deleteEntry(key);
    return Response.json({ ok: true }, { headers: corsHeaders });
  }

  throw createError({ statusCode: 405, statusMessage: 'Method Not Allowed' });
});
