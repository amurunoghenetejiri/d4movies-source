import { acquireFetchSlot } from '@/utils/concurrency';
import { isDeclaredMedia, peekBytes, sniffMediaType, startsAtZero } from '@/utils/mediaSniff';
import { getCorsOriginHeader } from '@/utils/origins';
import { isSafeProxyTarget } from '@/utils/ssrf';
import {
  corsSafeStatus,
  makeUpstreamSignal,
  upstreamStatusHeaders,
} from '@/utils/upstream';
import { readDestination } from '@/utils/destination';

const PLAYBACK_TIMEOUT_MS =
  Number(process.env.PROXY_PLAYBACK_TIMEOUT_MS) || 20000;

const SNIFF_BYTES = 189;

const RETRYABLE_STATUSES = new Set([500, 502, 503, 504, 520, 521, 522, 523, 524]);

export default defineEventHandler(async (event) => {
  const allowOrigin = getCorsOriginHeader(event.headers.get('origin'));

  const CORS_HEADERS: Record<string, string> = {
    'Access-Control-Allow-Origin': allowOrigin,
    'Access-Control-Allow-Headers': '*',
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
  if (allowOrigin !== '*') {
    CORS_HEADERS['Access-Control-Allow-Credentials'] = 'true';
  }

  if (event.method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: CORS_HEADERS,
    });
  }

  if (process.env.DISABLE_STREAMING === 'true') {
    throw createError({
      statusCode: 404,
      statusMessage: 'Fragment proxying is disabled',
    });
  }

  const query = getQuery(event) as Record<string, string>;
  const url = readDestination(query.url);
  const headersParam = query.hdr;

  if (!url) {
    throw createError({
      statusCode: 400,
      statusMessage: 'URL parameter is required',
    });
  }

  if (!isSafeProxyTarget(url)) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid URL' });
  }

  let customHeaders: Record<string, string> = {};
  if (headersParam) {
    try {
      customHeaders = JSON.parse(headersParam);
    } catch {
      customHeaders = {};
    }
  }

  const fetchHeaders: Record<string, string> = {
    'User-Agent':
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:93.0) Gecko/20100101 Firefox/93.0',
    ...customHeaders,
  };

  for (const name of ['range', 'if-range']) {
    const value = event.headers.get(name);
    if (value) fetchHeaders[name === 'range' ? 'Range' : 'If-Range'] = value;
  }

  const releaseFetchSlot = await acquireFetchSlot();
  const upstreamSignal = makeUpstreamSignal(event, PLAYBACK_TIMEOUT_MS);
  try {
    let upstream: Response | null = null;
    try {
      for (let attempt = 0; ; attempt += 1) {
        try {
          upstream = await fetch(url, {
            method: 'GET',
            headers: fetchHeaders,
            signal: upstreamSignal.signal,
          });
        } catch (error) {
          if (attempt >= 1 || upstreamSignal.signal.aborted) throw error;
          await new Promise((r) => setTimeout(r, 250));
          continue;
        }
        if (attempt >= 1 || !RETRYABLE_STATUSES.has(upstream.status)) break;
        await upstream.body?.cancel().catch(() => {});
        await new Promise((r) => setTimeout(r, 250));
      }
    } finally {
      upstreamSignal.headersReceived();
    }

    releaseFetchSlot();

    if (!upstream.ok) {
      console.error(
        `Fragment proxy upstream error: ${upstream.status} ${upstream.statusText} for ${url}`,
      );
      return new Response(
        `Upstream error: ${upstream.status} ${upstream.statusText}`,
        {
          status: corsSafeStatus(upstream.status),
          headers: upstreamStatusHeaders(upstream.status, {
            ...CORS_HEADERS,
            'Content-Type': 'text/plain',
          }),
        },
      );
    }

    const declaredType = upstream.headers.get('content-type');
    let contentType = declaredType || 'video/mp2t';
    let body = upstream.body;
    if (
      !isDeclaredMedia(declaredType) &&
      startsAtZero(upstream.status, upstream.headers.get('content-range'))
    ) {
      const peeked = await peekBytes(upstream.body, SNIFF_BYTES);
      body = peeked.body;
      contentType = sniffMediaType(peeked.head) ?? contentType;
    }

    const headers: Record<string, string> = {
      'Content-Type': contentType,
      ...CORS_HEADERS,
      'Access-Control-Expose-Headers': 'Content-Length, Content-Range, Accept-Ranges',
      'Cache-Control': 'public, max-age=3600',
    };
    for (const name of ['content-range', 'accept-ranges']) {
      const value = upstream.headers.get(name);
      if (value) headers[name] = value;
    }
    const length = upstream.headers.get('content-length');
    if (length && !upstream.headers.get('content-encoding')) headers['content-length'] = length;
    return new Response(body, {
      status: upstream.status === 206 ? 206 : 200,
      headers,
    });
  } catch (error: unknown) {
    releaseFetchSlot();
    upstreamSignal.cleanup();
    if (upstreamSignal.timedOut()) {
      console.warn(`Fragment upstream headers timeout: ${url}`);
    } else if (!upstreamSignal.clientDisconnected()) {
      console.error('Error proxying fragment:', error);
    }
    return new Response(
      (error instanceof Error ? error.message : null) ||
        'Error proxying fragment',
      {
        status: 500,
        headers: { ...CORS_HEADERS, 'Content-Type': 'text/plain' },
      },
    );
  }
});
