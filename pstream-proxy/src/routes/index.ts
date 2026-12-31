import { getBodyBuffer } from '@/utils/body';
import { acquireFetchSlot } from '@/utils/concurrency';
import { getProxyHeaders, getAfterResponseHeaders } from '@/utils/headers';
import { getCorsOriginHeader } from '@/utils/origins';
import { isSafeProxyTarget } from '@/utils/ssrf';
import {
  corsSafeStatus,
  makeUpstreamSignal,
  upstreamStatusHeaders,
} from '@/utils/upstream';
import { keyAdvert, readDestination } from '@/utils/destination';

const PROBE_HEADERS_TIMEOUT_MS = 6_000;
const DEFAULT_HEADERS_TIMEOUT_MS = 15_000;

export default defineEventHandler(async (event) => {
  const query = getQuery<Record<string, string>>(event);
  const destination = readDestination(query.url);

  const allowOrigin = getCorsOriginHeader(event.headers.get('origin'));
  const corsHeaders: Record<string, string> = {
    'Access-Control-Allow-Origin': allowOrigin,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': '*',
    'Access-Control-Expose-Headers': '*',
    'Access-Control-Max-Age': '7200',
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

  if (!destination) {
    if (event.method !== 'GET') {
      return Response.json(
        { error: 'Method Not Allowed' },
        { status: 405, headers: corsHeaders },
      );
    }
    return Response.json(
      { gate: false, ...keyAdvert() },
      { headers: corsHeaders },
    );
  }

  if (!isSafeProxyTarget(destination)) {
    return Response.json(
      { error: 'Invalid destination' },
      { status: 400, headers: corsHeaders },
    );
  }

  const body = await getBodyBuffer(event);

  const headersTimeoutMs = event.headers.get('range')
    ? PROBE_HEADERS_TIMEOUT_MS
    : DEFAULT_HEADERS_TIMEOUT_MS;

  const releaseFetchSlot = await acquireFetchSlot();
  const upstreamSignal = makeUpstreamSignal(event, headersTimeoutMs);
  try {
    let upstream: Response;
    try {
      upstream = await fetch(destination, {
        method: event.method,
        redirect: 'follow',
        headers: getProxyHeaders(event.headers, destination),
        signal: upstreamSignal.signal,
        ...(body !== undefined && { body }),
      });
    } finally {
      upstreamSignal.headersReceived();
    }

    const responseHeaders = new Headers(upstream.headers);
    responseHeaders.delete('set-cookie');
    responseHeaders.delete('content-encoding');
    responseHeaders.delete('transfer-encoding');
    responseHeaders.delete('content-length');
    for (const [name, value] of Object.entries(
      getAfterResponseHeaders(
        upstream.headers,
        upstream.url,
        event.headers.get('origin'),
      ),
    )) {
      responseHeaders.set(name, value);
    }

    for (const [name, value] of Object.entries(
      upstreamStatusHeaders(upstream.status),
    )) {
      responseHeaders.set(name, value);
    }

    return new Response(
      upstream.body,
      {
        status: corsSafeStatus(upstream.status),
        statusText: upstream.statusText,
        headers: responseHeaders,
      },
    );
  } catch (e) {
    if (upstreamSignal.timedOut()) {
      console.warn(
        `Upstream headers timeout after ${headersTimeoutMs}ms: ${destination}`,
      );
    } else if (!upstreamSignal.clientDisconnected()) {
      console.error('Error fetching', e);
    }
    return Response.json(
      { error: e instanceof Error ? e.message : 'Failed to fetch destination' },
      {
        status: corsSafeStatus(502),
        headers: upstreamStatusHeaders(502, corsHeaders),
      },
    );
  } finally {
    upstreamSignal.cleanup();
    releaseFetchSlot();
  }
});
