import { createHash, randomBytes } from 'node:crypto';
import { getCookie, getHeader, type H3Event } from 'h3';
import { browserOrigin, guestOrigin } from './febbox';
import { prisma } from './prisma';
import { fail } from './tracker';

export function destination(url: URL) {
  return (
    url.protocol === 'https:' &&
    !url.username &&
    !url.password &&
    !url.port &&
    !url.hash &&
    url.hostname !== 'api.torbox.app' &&
    /\.(?:torbox\.app|tb-cdn\.(?:io|st|pw|cx|earth))$/.test(url.hostname)
  );
}

type Part = { url: string; kind: 'm3u8' | 'mp4' | 'media' };
export type Selection = {
  params: { id: string; type: string; file_id: string; chosen_resolution_index?: string };
  audio: { language: string; channels?: number; codec?: string }[];
  current: number;
  subtitles?: { index: number; language: string }[];
};
type Session = {
  selection?: Selection;
  record: string;
  binding: string;
  origin: string;
  until: number;
  parts: Part[];
  index: Map<string, number>;
};
const sessions = new Map<string, Session>();
const idle = 30 * 60_000;
function sweep() {
  for (const [id, session] of sessions) if (session.until <= Date.now()) sessions.delete(id);
}
setInterval(sweep, 60_000).unref();

export function selection(play: string, record: string, origin: string, binding: string) {
  const session = sessions.get(play);
  return session &&
    session.record === record &&
    session.origin === origin &&
    session.binding === binding &&
    session.until > Date.now()
    ? session.selection
    : undefined;
}

export function delivery(
  record: string,
  origin: string,
  url: URL,
  raw: boolean,
  binding: string,
  selected?: Selection
) {
  if (!destination(url)) return null;
  sweep();
  const kind = raw ? 'mp4' : 'm3u8';
  let count = 0;
  let oldest: [string, Session] | undefined;
  for (const [id, session] of sessions) {
    if (session.record !== record) continue;
    count++;
    if (!oldest || session.until < oldest[1].until) oldest = [id, session];
    if (
      session.binding === binding &&
      session.origin === origin &&
      session.parts[0].kind === kind &&
      session.parts[0].url === url.href
    ) {
      session.until = Date.now() + idle;
      if (selected) session.selection = selected;
      return `?play=${id}&part=0.${kind}`;
    }
  }
  if (count >= 12 && oldest) {
    if (oldest[1].until > Date.now() + idle - 60000) return null;
    sessions.delete(oldest[0]);
  }
  if (sessions.size >= 256) return null;
  const id = randomBytes(24).toString('base64url');
  sessions.set(id, {
    record,
    binding,
    origin,
    selection: selected,
    until: Date.now() + idle,
    parts: [{ url: url.href, kind }],
    index: new Map(),
  });
  return `?play=${id}&part=0.${kind}`;
}

function playlist(text: string, base: string, id: string, session: Session) {
  if (!text.startsWith('#EXTM3U') || text.includes('{$')) throw fail(502);
  function child(value: string, manifest: boolean) {
    const url = URL.parse(value, base);
    if (!url || !destination(url) || url.href.length > 8192) throw fail(502);
    const kind = manifest || /\.m3u8$/i.test(url.pathname) ? 'm3u8' : 'media';
    const key = `${kind}:${url.href}`;
    let index = session.index.get(key);
    if (index === undefined) {
      if (session.parts.length >= 16000) throw fail(502);
      index = session.parts.push({ url: url.href, kind }) - 1;
      session.index.set(key, index);
    }
    return `?play=${id}&part=${index}.${kind}`;
  }
  let variant = false;
  return text
    .split(/\r?\n/)
    .map(row => {
      const line = row.trim();
      if (!line) return '';
      if (!line.startsWith('#')) {
        const next = child(line, variant);
        variant = false;
        return next;
      }
      if (line.startsWith('#EXT-X-STREAM-INF:')) variant = true;
      if (!line.startsWith('#EXT')) return '';
      if (/^#EXT-X-(?:SESSION-DATA|CONTENT-STEERING|DEFINE):/.test(line)) return '';
      const rewritten = line.replace(
        /URI="([^"]+)"/g,
        (_, value) =>
          `URI="${child(value, /^#EXT-X-(?:MEDIA|I-FRAME-STREAM-INF|RENDITION-REPORT):/.test(line))}"`
      );
      if (/https?:\/\/|URI=(?!"\?play=)/i.test(rewritten)) throw fail(502);
      return rewritten;
    })
    .join('\n');
}

async function follow(address: string, signal: AbortSignal, range?: string) {
  for (let hop = 0; hop <= 2; hop++) {
    const response = await fetch(address, {
      redirect: 'manual',
      cache: 'no-store',
      signal,
      headers: range ? { Range: range } : {},
    });
    if (![301, 302, 303, 307, 308].includes(response.status)) return { address, response };
    await response.body?.cancel().catch(() => {});
    const location = response.headers.get('location');
    const next = location && URL.parse(location, address);
    if (!next || !destination(next)) return null;
    address = next.href;
  }
  return null;
}

export function subtitleRanges(url: URL, signal: AbortSignal) {
  let total = 0;
  let remaining = 2 * 1024 * 1024;
  let requests = 512;
  let address = url.href;
  let validator: string | null = null;
  return async (start: number, length: number) => {
    if (
      !destination(url) ||
      signal.aborted ||
      --requests < 0 ||
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(length) ||
      length < 1 ||
      start < 0 ||
      start + length > 2 ** 43 ||
      (total && start >= total) ||
      (remaining -= length) < 0
    )
      throw new Error('Invalid caption range');
    const end = start + length - 1;
    const result = await follow(address, signal, `bytes=${start}-${end}`);
    if (!result) throw new Error('No caption range');
    const { response } = result;
    const match = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(response.headers.get('content-range') ?? '');
    const size = Number(match?.[3]);
    const identity = response.headers.get('etag') ?? response.headers.get('last-modified');
    if (
      response.status !== 206 ||
      !response.body ||
      !match ||
      Number(match[1]) !== start ||
      !Number.isSafeInteger(size) ||
      size <= start ||
      size > 2 ** 43 ||
      (total && (size !== total || address !== result.address || identity !== validator)) ||
      Number(match[2]) !== Math.min(end, size - 1) ||
      response.headers.has('content-encoding')
    ) {
      await response.body?.cancel();
      throw new Error('Invalid caption response');
    }
    address = result.address;
    validator = identity;
    total = size;
    const data = Buffer.alloc(Math.min(length, size - start));
    let offset = 0;
    for await (const chunk of response.body) {
      data.set(chunk, offset);
      offset += chunk.length;
    }
    if (offset !== data.length) throw new Error('Short caption read');
    return data;
  };
}

export async function subtitle(url: URL, language: string, signal: AbortSignal) {
  if (!destination(url)) return null;
  const manifest = await follow(url.href, signal);
  if (!manifest?.response.ok || !manifest.response.body) {
    await manifest?.response.body?.cancel();
    return null;
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of manifest.response.body) {
    size += chunk.length;
    if (size > 2 * 1024 * 1024) return null;
    chunks.push(Buffer.from(chunk));
  }
  const text = Buffer.concat(chunks).toString();
  if (!text.startsWith('#EXTM3U') || text.includes('{$')) return null;
  const tracks = text.split(/\r?\n/).flatMap(line => {
    if (!line.startsWith('#EXT-X-MEDIA:')) return [];
    const attributes: Record<string, string> = {};
    let rest = line.slice('#EXT-X-MEDIA:'.length);
    while (rest) {
      const match = /^([A-Z0-9-]+)=("[^"]*"|[^",]+)(?:,|$)/.exec(rest);
      if (!match || Object.hasOwn(attributes, match[1])) return [];
      attributes[match[1]] = match[2].replace(/^"|"$/g, '');
      rest = rest.slice(match[0].length);
    }
    return attributes.TYPE === 'SUBTITLES' ? [attributes] : [];
  });
  const candidates = tracks.filter(track => {
    const lang = track.LANGUAGE?.toLowerCase().split('-')[0];
    return lang === language || ((!lang || language === 'unknown') && tracks.length === 1);
  });
  if (candidates.length !== 1) return null;
  const path = candidates[0].URI;
  const result = path && URL.parse(path, manifest.address);
  return result && destination(result) && result.href.length <= 8192 ? result : null;
}

export async function playable(url: URL, signal: AbortSignal, variant = false): Promise<boolean> {
  if (!destination(url)) return false;
  try {
    const manifest = await follow(url.href, signal);
    if (!manifest) return false;
    const { response, address } = manifest;
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      return false;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > 2 * 1024 * 1024) return false;
      chunks.push(Buffer.from(chunk));
    }
    const text = Buffer.concat(chunks).toString();
    if (!text.startsWith('#EXTM3U')) return false;
    if (text.includes('#EXT-X-STREAM-INF:')) {
      if (variant) return false;
      const alternatives = text.matchAll(/^#EXT-X-STREAM-INF:[^\n]*\n[ \t]*([^#\s][^\r\n]*)/gm);
      let tried = 0;
      for (const [, path] of alternatives) {
        if (signal.aborted || tried++ >= 2) break;
        const child = URL.parse(path.trim(), address);
        if (child && (await playable(child, signal, true))) return true;
      }
      return false;
    }
    const first = text
      .split(/\r?\n/)
      .map(line => line.trim())
      .find(line => line && line[0] !== '#');
    const media = first && URL.parse(first, address);
    if (!media || !destination(media)) return false;
    const part = (await follow(media.href, signal))?.response;
    if (!part?.ok || !part.body) {
      await part?.body?.cancel();
      return false;
    }
    const reader = part.body.getReader();
    try {
      const { value } = await reader.read();
      return (
        !!value?.length &&
        !/^\s*(?:<html|<!doctype|<\?xml|\{\s*")/i.test(
          Buffer.from(value.subarray(0, 64)).toString()
        )
      );
    } finally {
      await reader.cancel();
    }
  } catch {
    return false;
  }
}

function boundPart(event: H3Event) {
  const match = /^\/torbox\?play=([\w-]{32})&part=(\d{1,5})\.(m3u8|media|mp4)$/.exec(event.path);
  if (!match) return null;
  const session = sessions.get(match[1]);
  if (!session || session.until <= Date.now()) return null;
  const part = session.parts[Number(match[2])];
  if (!part || part.kind !== match[3]) return null;
  const origin = browserOrigin(getHeader(event, 'origin'));
  if (session.origin !== origin || !guestOrigin(origin)) return null;
  const cookie = getCookie(event, '__Host-torbox');
  if (!cookie || session.binding !== createHash('sha256').update(cookie).digest('hex')) return null;
  return { session, part, id: match[1] };
}

export function isBoundMediaRead(event: H3Event) {
  return event.method === 'GET' && !!boundPart(event);
}

export async function deliver(event: H3Event) {
  const res = event.node.res;
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  const bound = boundPart(event);
  if (!bound) throw fail(404);
  const { session, part, id } = bound;
  const entry = await prisma.torbox.findUnique({
    where: { id: session.record },
    select: { until: true },
  });
  if (!entry || entry.until.getTime() <= Date.now()) throw fail(404);
  const range = getHeader(event, 'range');
  if (range && !/^bytes=(?:\d+-\d*|-\d+)$/.test(range)) throw fail(416);
  const controller = new AbortController();
  res.once('close', () => controller.abort());
  const timer = setTimeout(() => controller.abort(), 15000);
  function unavailable(reason: string): never {
    const url = new URL(part.url);
    const master = new URL(session.parts[0].url);
    const scope = url.origin === master.origin ? 'same' : 'other';
    res.setHeader('X-Delivery', `${reason}-${scope}-${url.search ? 'query' : 'path'}`);
    throw fail(424);
  }
  let address = part.url;
  let upstream: Response | null = null;
  try {
    const result = await follow(
      address,
      controller.signal,
      part.kind === 'm3u8' ? undefined : range
    ).catch(() => unavailable(controller.signal.aborted ? 'timeout' : 'network'));
    if (!result) unavailable('redirect');
    address = result.address;
    upstream = result.response;
  } finally {
    clearTimeout(timer);
  }
  if (!upstream?.body || ![200, 206].includes(upstream.status)) {
    await upstream?.body?.cancel().catch(() => {});
    unavailable(
      upstream ? `upstream-${upstream.status}` : controller.signal.aborted ? 'timeout' : 'network'
    );
  }
  session.until = Date.now() + idle;
  const type = upstream.headers.get('content-type')?.split(';')[0].toLowerCase() ?? '';
  if (part.kind === 'm3u8' || type.includes('mpegurl')) {
    const chunks: Buffer[] = [];
    let bytes = 0;
    const deadline = setTimeout(() => controller.abort(), 10000);
    try {
      for await (const chunk of upstream.body) {
        bytes += chunk.byteLength;
        if (bytes > 2 * 1024 * 1024) throw fail(502);
        chunks.push(Buffer.from(chunk));
      }
      const body = playlist(Buffer.concat(chunks).toString(), address, id, session);
      res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
      return body;
    } catch {
      unavailable('playlist');
    } finally {
      clearTimeout(deadline);
    }
  }
  if (
    !/^(?:video\/[\w.+-]+|audio\/[\w.+-]+|application\/(?:octet-stream|mp4)|text\/vtt|binary\/octet-stream)$/.test(
      type
    )
  ) {
    if (part.kind === 'media') {
      const reader = upstream.body.getReader();
      const chunks: Buffer[] = [];
      let length = 0;
      const deadline = setTimeout(() => controller.abort(), 10000);
      while (length < 377) {
        const next = await reader.read().catch(() => null);
        if (!next || next.done) break;
        chunks.push(Buffer.from(next.value));
        length += next.value.length;
      }
      clearTimeout(deadline);
      const first = Buffer.concat(chunks);
      if (first[0] === 0x47 && first[188] === 0x47 && first[376] === 0x47) {
        res.setHeader('Content-Type', 'video/mp2t');
        return new ReadableStream({
          start(output) {
            output.enqueue(first);
          },
          async pull(output) {
            const chunk = await reader.read();
            if (chunk.done) output.close();
            else output.enqueue(chunk.value);
          },
          cancel() {
            return reader.cancel();
          },
        });
      }
      await reader.cancel().catch(() => {});
      if (first[0] === 0x3c || type === 'text/html') unavailable('html');
      if (first[0] === 0x7b || type === 'application/json') unavailable('json');
      if (!first.length) unavailable('empty');
    } else await upstream.body.cancel().catch(() => {});
    unavailable(type ? 'format' : 'untyped');
  }
  res.statusCode = upstream.status;
  res.setHeader('Content-Type', part.kind === 'mp4' ? 'video/mp4' : type);
  for (const name of ['content-range', 'accept-ranges', 'content-length']) {
    const value = upstream.headers.get(name);
    if (value && !upstream.headers.has('content-encoding')) res.setHeader(name, value);
  }
  return upstream.body;
}
