import { createError, defineEventHandler, getQuery } from 'h3';
import { acquireFetchSlot } from '@/utils/concurrency';
import { peekBytes, sniffMediaType, startsAtZero } from '@/utils/mediaSniff';
import { getCorsOriginHeader } from '@/utils/origins';
import { isPlaylistResponse } from '@/utils/playlist';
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

function parseURL(reqUrl: string, baseUrl?: string): string | null {
  try {
    return new URL(reqUrl, baseUrl).href;
  } catch {
    return null;
  }
}

export function rewriteM3U8(
  content: string,
  url: string,
  baseProxyUrl: string,
  headersParam?: string,
): string {
  const lines = content.split('\n');
  const isMaster =
    content.includes('#EXT-X-STREAM-INF:') ||
    content.includes('#EXT-X-MEDIA:TYPE=');

  const newLines: string[] = [];
  let nextIsVariant = false;

  const buildFragmentUrl = (targetUrl: string) => {
    let fragmentUrl = `${baseProxyUrl}/fragment?url=${encodeURIComponent(targetUrl)}`;
    if (headersParam) fragmentUrl += `&hdr=${encodeURIComponent(headersParam)}`;
    return fragmentUrl;
  };

  const buildStreamUrl = (targetUrl: string) => {
    let streamUrl = `${baseProxyUrl}/stream?url=${encodeURIComponent(targetUrl)}`;
    if (headersParam) streamUrl += `&hdr=${encodeURIComponent(headersParam)}`;
    return streamUrl;
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) {
      newLines.push(line);
      continue;
    }

    if (trimmed.startsWith('#')) {
      if (trimmed.startsWith('#EXT-X-STREAM-INF:')) {
        nextIsVariant = true;
        newLines.push(line);
      } else if (trimmed.startsWith('#EXT-X-KEY:')) {
        const rewritten = line.replace(
          /URI=(?:"([^"]+)"|([^,\s]+))/g,
          (match, quoted, unquoted) => {
            const rawKeyUri = quoted || unquoted;
            const resolved = parseURL(rawKeyUri, url);
            if (!resolved) return match;
            const proxyUrl = buildFragmentUrl(resolved);
            return `URI="${proxyUrl}"`;
          },
        );
        newLines.push(rewritten);
      } else if (trimmed.startsWith('#EXT-X-MAP:')) {
        const rewritten = line.replace(
          /URI=(?:"([^"]+)"|([^,\s]+))/g,
          (match, quoted, unquoted) => {
            const rawMapUri = quoted || unquoted;
            const resolved = parseURL(rawMapUri, url);
            if (!resolved) return match;
            const proxyUrl = buildFragmentUrl(resolved);
            return `URI="${proxyUrl}"`;
          },
        );
        newLines.push(rewritten);
      } else if (trimmed.startsWith('#EXT-X-MEDIA:')) {
        const rewritten = line.replace(
          /URI=(?:"([^"]+)"|([^,\s]+))/g,
          (match, quoted, unquoted) => {
            const rawMediaUri = quoted || unquoted;
            const resolved = parseURL(rawMediaUri, url);
            if (!resolved) return match;
            const proxyUrl = buildStreamUrl(resolved);
            return `URI="${proxyUrl}"`;
          },
        );
        newLines.push(rewritten);
      } else {
        newLines.push(line);
      }
    } else {
      const resolved = parseURL(trimmed, url);
      if (!resolved) {
        newLines.push(line);
      } else if (nextIsVariant || (isMaster && !content.includes('#EXTINF:'))) {
        newLines.push(buildStreamUrl(resolved));
        nextIsVariant = false;
      } else {
        newLines.push(buildFragmentUrl(resolved));
      }
    }
  }

  return newLines.join('\n');
}

function needsSniff(contentType: string): boolean {
  const type = contentType.split(';')[0].trim().toLowerCase();
  if (!type) return true;
  if (type.startsWith('video/') || type.startsWith('audio/')) return false;
  return type !== 'application/mp4' && type !== 'application/dash+xml';
}

export async function peekBody(
  source: ReadableStream<Uint8Array> | null,
  minBytes: number,
): Promise<{ prefix: string; body: ReadableStream<Uint8Array> | null }> {
  if (!source) return { prefix: '', body: source };
  const reader = source.getReader();
  const head: Uint8Array[] = [];
  let size = 0;
  let done = false;
  while (size < minBytes) {
    const next = await reader.read();
    if (next.done) {
      done = true;
      break;
    }
    head.push(next.value);
    size += next.value.byteLength;
  }
  const decoder = new TextDecoder();
  const prefix = head.map((chunk, i) => decoder.decode(chunk, { stream: i < head.length - 1 })).join('');
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of head) controller.enqueue(chunk);
      if (done) controller.close();
    },
    async pull(controller) {
      const next = await reader.read();
      if (next.done) controller.close();
      else controller.enqueue(next.value);
    },
    cancel(reason) {
      return reader.cancel(reason);
    },
  });
  return { prefix, body };
}

export default defineEventHandler(async (event) => {
  const allowOrigin = getCorsOriginHeader(event.headers.get('origin'));

  const CORS_HEADERS: Record<string, string> = {
    'Access-Control-Allow-Origin': allowOrigin,
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Allow-Headers': '*',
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
      statusMessage: 'Streaming proxy is disabled',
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
    let upstream: Response;
    try {
      upstream = await fetch(url, {
        method: 'GET',
        headers: fetchHeaders,
        signal: upstreamSignal.signal,
      });
    } finally {
      upstreamSignal.headersReceived();
    }

    if (!upstream.ok) {
      releaseFetchSlot();
      console.error(
        `Stream proxy upstream error: ${upstream.status} ${upstream.statusText} for ${url}`,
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

    const contentType = upstream.headers.get('content-type') || '';
    let isPlaylist = isPlaylistResponse(contentType, url);

    let body = upstream.body;
    let peekedText: string | null = null;
    let sniffedType: string | null = null;
    if (
      !isPlaylist &&
      needsSniff(contentType) &&
      startsAtZero(upstream.status, upstream.headers.get('content-range'))
    ) {
      const peeked = await peekBytes(upstream.body, SNIFF_BYTES);
      body = peeked.body;
      const prefix = new TextDecoder().decode(peeked.head.subarray(0, 64));
      if (
        upstream.status === 200 &&
        prefix
          .replace(/^\uFEFF/, '')
          .trimStart()
          .startsWith('#EXTM3U')
      ) {
        isPlaylist = true;
        peekedText = await new Response(body).text();
      } else {
        sniffedType = sniffMediaType(peeked.head);
      }
    }

    if (!isPlaylist) {
      releaseFetchSlot();
      const passthrough: Record<string, string> = {
        'Content-Type': sniffedType ?? (contentType || 'video/mp4'),
        ...CORS_HEADERS,
        'Access-Control-Expose-Headers':
          'Content-Length, Content-Range, Accept-Ranges',
        'Cache-Control': 'public, max-age=3600',
      };
      for (const name of [
        'content-range',
        'accept-ranges',
        'etag',
        'last-modified',
      ]) {
        const value = upstream.headers.get(name);
        if (value) passthrough[name] = value;
      }
      const length = upstream.headers.get('content-length');
      if (length && !upstream.headers.get('content-encoding')) {
        passthrough['content-length'] = length;
      }
      return new Response(body, {
        status: upstream.status,
        headers: passthrough,
      });
    }

    const m3u8Content =
      peekedText !== null ? peekedText : await new Response(body).text();
    releaseFetchSlot();

    const host = event.headers.get('host') ?? 'localhost';
    const proto = (event.headers.get('x-forwarded-proto') ?? 'http')
      .split(',')[0]
      .trim();
    const baseProxyUrl = `${proto}://${host}`;

    const rewritten = rewriteM3U8(
      m3u8Content,
      url,
      baseProxyUrl,
      headersParam,
    );

    return new Response(rewritten, {
      status: 200,
      headers: {
        'Content-Type': 'application/vnd.apple.mpegurl',
        ...CORS_HEADERS,
        'Cache-Control': 'no-cache, no-store, must-revalidate',
      },
    });
  } catch (error: unknown) {
    releaseFetchSlot();
    upstreamSignal.cleanup();
    if (upstreamSignal.timedOut()) {
      console.warn(`Stream upstream headers timeout: ${url}`);
    } else if (!upstreamSignal.clientDisconnected()) {
      console.error('Error proxying stream:', error);
    }
    return new Response(
      (error instanceof Error ? error.message : null) ||
        'Error proxying stream',
      {
        status: 500,
        headers: { ...CORS_HEADERS, 'Content-Type': 'text/plain' },
      },
    );
  }
});
