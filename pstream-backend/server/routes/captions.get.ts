import { randomBytes } from 'node:crypto';
import { guestOrigin } from '../utils/febbox';

const files = new Map<string, { url: URL; until: number }>();
const hosts = new Set([
  'subsense.nepiraw.com',
  'animesub.duckdns.org',
  'sub.wyzie.io',
  'dl.opensubtitles.org',
  'subs.strem.io',
]);

async function read(url: URL) {
  const res = await fetch(url, {
    credentials: 'omit',
    redirect: 'error',
    referrerPolicy: 'no-referrer',
    cache: 'no-store',
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok || !res.body) throw new Error();
  const reader = res.body.getReader();
  let total = 0;
  const chunks: Uint8Array[] = [];
  for (;;) {
    const part = await reader.read();
    if (part.done) return Buffer.concat(chunks);
    total += part.value.byteLength;
    if (total > 4 * 1024 * 1024) {
      await reader.cancel();
      throw new Error();
    }
    chunks.push(part.value);
  }
}

export default defineEventHandler(async event => {
  if (!guestOrigin(getHeader(event, 'origin'))) throw createError({ statusCode: 403 });
  setResponseHeaders(event, {
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  const { file, id, source } = getQuery(event);
  if (typeof file === 'string') {
    const item = files.get(file);
    if (!item || item.until < Date.now()) throw createError({ statusCode: 404 });
    const data = await read(item.url).catch(() => null);
    if (!data || !data.includes('-->') || data.toString('utf8', 0, 200).trimStart().startsWith('<'))
      throw createError({ statusCode: 404 });
    setResponseHeaders(event, { 'Content-Type': 'application/octet-stream' });
    return data;
  }
  if (
    typeof id !== 'string' ||
    !/^tt\d{7,10}(?::\d{1,4}:[1-9]\d{0,4})?$/.test(id) ||
    (source !== 'sense' && source !== 'anime')
  )
    throw createError({ statusCode: 400 });
  const anime = source === 'anime';
  const manifest = URL.parse(
    (anime ? process.env.ANIMESUB_MANIFEST : process.env.SUBSENSE_MANIFEST) || ''
  );
  if (
    !manifest ||
    manifest.origin !== (anime ? 'https://animesub.duckdns.org' : 'https://subsense.nepiraw.com') ||
    manifest.username ||
    manifest.password ||
    manifest.search ||
    manifest.hash ||
    !/^\/.+\/manifest\.json$/.test(manifest.pathname)
  )
    return [];
  const path = `subtitles/${id.includes(':') ? 'series' : 'movie'}/${id}.json`;
  const data = await read(new URL(path, manifest))
    .then(body => JSON.parse(body.toString()))
    .catch(() => null);
  if (!Array.isArray(data?.subtitles)) return [];
  const results: { file: string; lang: string; source: string }[] = [];
  const seen = new Set<string>();
  const counts = new Map<string, number>();
  for (const row of data.subtitles.slice(0, 4000)) {
    if (
      typeof row?.url !== 'string' ||
      row.url.length > 4096 ||
      typeof row.lang !== 'string' ||
      !/^[a-z]{2,3}(?:-[a-z]{2,4})?$/i.test(row.lang)
    )
      continue;
    const provider = anime ? 'anime' : String(row.source).toLowerCase();
    if (!anime && provider !== 'subdl' && provider !== 'subsource') continue;
    const url = URL.parse(row.url);
    if (
      !url ||
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      url.port ||
      !hosts.has(url.hostname) ||
      seen.has(url.href)
    )
      continue;
    const key = `${provider}:${row.lang}`;
    const n = counts.get(key) || 0;
    if (n >= 4) continue;
    counts.set(key, n + 1);
    seen.add(url.href);
    const handle = randomBytes(24).toString('base64url');
    files.set(handle, { url, until: Date.now() + 4 * 3600000 });
    if (files.size > 4096) files.delete(files.keys().next().value as string);
    results.push({ file: handle, lang: row.lang, source: provider });
    if (results.length >= 80) break;
  }
  return results;
});
