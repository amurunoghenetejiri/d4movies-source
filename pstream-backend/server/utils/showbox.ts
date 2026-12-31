import { createCipheriv, createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';

const app = 'https://mbpapi.shegu.net/api/api_client/index/';
const febbox = 'https://www.febbox.com';
const tmdb = 'https://api.themoviedb.org/3';
const id = z.number().int().safe().positive();
export const mediaInput = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('movie'), id, recordings: z.boolean().optional() }),
  z.strictObject({
    type: z.literal('show'),
    id,
    season: z.number().int().min(0).max(999),
    episode: id.max(9999),
  }),
]);
export type Media = z.infer<typeof mediaInput>;
const details = z.object({ id, title: z.string().min(1).max(300), year: z.string() });
const hit = z.object({
  id,
  box_type: z.union([z.literal(1), z.literal(2)]),
  title: z.string(),
  year: z.coerce.number().int(),
});
const scopeRow = z.object({ uid: id, parent_id: id });
const publicRows = z
  .array(
    scopeRow.extend({
      fid: id,
      file_name: z.string().min(1).max(1024),
      is_dir: z.union([z.literal(0), z.literal(1)]),
    })
  )
  .max(100);
const video = /\.(mp4|m4v|mkv|webm|avi|mov|ts)$/i;

function slug(title: string) {
  return title
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '');
}

export class CatalogueBlocked extends Error {
  constructor() {
    super('Catalogue challenged');
  }
}

const pause = 600_000;
let blockedUntil = 0;

function seal(env = process.env.SHOWBOX) {
  const [appid, appkey, key, iv] = (env ?? '').split(':');
  return appid && appkey && key?.length === 24 && iv?.length === 8
    ? { appid, appkey, key, iv }
    : null;
}

export function catalogueOpen() {
  return !!seal() && Date.now() >= blockedUntil;
}

async function read(
  url: URL,
  signal: AbortSignal,
  headers?: Record<string, string>,
  body?: URLSearchParams
) {
  const response = await fetch(url, {
    redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(5500)]),
    headers,
    ...(body && { method: 'POST', body }),
  });
  if (!response.ok) {
    await response.body?.cancel();
    if (response.status === 404) return '';
    console.warn('FebBox catalogue unavailable', url.hostname, response.status);
    if (response.headers.get('cf-mitigated') === 'challenge') {
      blockedUntil = Date.now() + pause;
      throw new CatalogueBlocked();
    }
    throw new Error('Catalogue unavailable');
  }
  const reader = response.body?.getReader();
  if (!reader) return '';
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return Buffer.concat(chunks).toString();
    size += value.length;
    if (size > 768 * 1024) {
      await reader.cancel();
      throw new Error('Catalogue response too large');
    }
    chunks.push(value);
  }
}

async function api(fields: Record<string, string>, signal: AbortSignal) {
  const keys = seal();
  if (!keys) throw new Error('Catalogue not configured');
  const md5 = (text: string) => createHash('md5').update(text).digest('hex');
  const payload = JSON.stringify({
    childmode: '0',
    app_version: '11.5',
    appid: keys.appid,
    lang: 'en',
    expired_date: String(Math.floor(Date.now() / 1000) + 43200),
    platform: 'android',
    channel: 'Website',
    ...fields,
  });
  const cipher = createCipheriv('des-ede3-cbc', Buffer.from(keys.key), Buffer.from(keys.iv));
  const sealed = Buffer.concat([cipher.update(payload, 'utf8'), cipher.final()]).toString('base64');
  const data = JSON.stringify({
    app_key: md5(keys.appkey),
    verify: md5(md5(keys.appkey) + keys.key + sealed),
    encrypt_data: sealed,
  });
  const form = new URLSearchParams({
    data: Buffer.from(data).toString('base64'),
    appid: '27',
    platform: 'android',
    version: '129',
    medium: 'Website',
    token: randomBytes(16).toString('hex'),
  });
  const headers = {
    Platform: 'android',
    'Content-Type': 'application/x-www-form-urlencoded',
    'User-Agent': 'okhttp/3.2.0',
  };
  const answer = JSON.parse((await read(new URL(app), signal, headers, form)) || 'null');
  if (answer?.code === 1) return answer.data;
  if (/not found/i.test(answer?.msg)) return null;
  console.warn('FebBox catalogue refused', fields.module, String(answer?.msg).slice(0, 80));
  throw new Error('Catalogue unavailable');
}

async function lookup(media: Media, token: string | undefined) {
  if (!token) throw new Error('Catalogue not configured');
  const signal = AbortSignal.timeout(25000);
  const type = media.type === 'movie' ? 'movie' : 'tv';
  const url = new URL(`${tmdb}/${type}/${media.id}`);
  const bearer = !/^[a-f0-9]{32}$/i.test(token);
  if (!bearer) url.searchParams.set('api_key', token);
  const headers = bearer ? { Authorization: `Bearer ${token}` } : undefined;
  const item = JSON.parse((await read(url, signal, headers)) || 'null');
  const parsed = details.safeParse({
    id: item?.id,
    title: item?.title ?? item?.name,
    year: item?.release_date ?? item?.first_air_date,
  });
  if (
    !parsed.success ||
    parsed.data.id !== media.id ||
    !/^\d{4}-\d{2}-\d{2}$/.test(parsed.data.year)
  )
    return null;
  const { title } = parsed.data;
  const year = parsed.data.year.slice(0, 4);
  const box = media.type === 'movie' ? 1 : 2;
  const found = await api(
    { module: 'Search5', page: '1', type, keyword: title, pagelimit: '20' },
    signal
  );
  const distance = (row: z.infer<typeof hit>) =>
    (slug(row.title) === slug(title) ? 0 : 2) + Math.abs(row.year - Number(year));
  const candidates = Object.values(found && typeof found === 'object' ? found : {})
    .flatMap(row => {
      const result = hit.safeParse(row);
      return result.success &&
        result.data.box_type === box &&
        Math.abs(result.data.year - Number(year)) <= 1
        ? [result.data]
        : [];
    })
    .sort((a, b) => distance(a) - distance(b))
    .slice(0, 3);
  let show: number | undefined;
  for (const row of candidates) {
    const detail = await api(
      media.type === 'movie'
        ? { module: 'Movie_detail', mid: String(row.id), uid: '' }
        : { module: 'TV_detail_v2', tid: String(row.id), uid: '' },
      signal
    );
    if (Number(detail?.tmdb_id) === media.id) {
      show = row.id;
      break;
    }
  }
  if (!show) return null;
  const link = new URL('/mbp/to_share_page', febbox);
  link.search = new URLSearchParams({
    box_type: String(box),
    mid: String(show),
    json: '1',
  }).toString();
  const result = JSON.parse((await read(link, signal, { 'Accept-Language': 'en' })) || 'null');
  const address = typeof result?.data?.share_link === 'string' && URL.parse(result.data.share_link);
  if (
    result?.code !== 1 ||
    !address ||
    address.origin !== febbox ||
    address.username ||
    address.password ||
    !/^\/share\/[\w-]{1,128}$/.test(address.pathname)
  )
    return null;
  const key = address.pathname.slice(7);
  const { code, data } = await publicList(key, 0, signal);
  if (code !== 1 || !Array.isArray(data?.file_list) || !data.file_list.length) return null;
  const row = scopeRow.safeParse(data.file_list[0]);
  if (
    !row.success ||
    !data.file_list.every((file: unknown) => {
      const entry = scopeRow.safeParse(file);
      return (
        entry.success &&
        entry.data.uid === row.data.uid &&
        entry.data.parent_id === row.data.parent_id
      );
    })
  )
    return null;
  const parsedFiles = publicRows.safeParse(data.file_list);
  return {
    owner: row.data.uid,
    root: row.data.parent_id,
    title,
    year,
    key,
    rows: parsedFiles.success && !data.has_more ? parsedFiles.data : null,
  };
}

async function publicList(key: string, parent: number, signal: AbortSignal) {
  const info = new URL('/file/file_share_list', febbox);
  info.search = new URLSearchParams({ share_key: key, parent_id: String(parent) }).toString();
  return JSON.parse(await read(info, signal));
}

export type Mapping = NonNullable<Awaited<ReturnType<typeof lookup>>>;
const mappings = new Map<string, { until: number; result: Promise<Mapping | null> }>();

export async function find(media: Media) {
  const key = `${media.type}:${media.id}`;
  const now = Date.now();
  const cached = mappings.get(key);
  if (cached && cached.until > now) return cached.result;
  mappings.delete(key);
  if (!catalogueOpen()) throw new CatalogueBlocked();
  const result = lookup(media, process.env.TMDB_READ_API_KEY || process.env.VITE_TMDB_READ_API_KEY)
    .then(match => {
      if (!match && mappings.get(key)?.result === result) mappings.delete(key);
      return match;
    })
    .catch(error => {
      if (mappings.get(key)?.result === result) mappings.delete(key);
      throw error;
    });
  const oldest = mappings.keys().next();
  if (mappings.size >= 256 && !oldest.done) mappings.delete(oldest.value);
  mappings.set(key, { until: now + 300_000, result });
  return result;
}

export function season(name: string, number: number) {
  return new RegExp(`^(?:season|s|сезон)[ ._-]*0*${number}$`, 'i').test(name.trim());
}

export function matches(name: string, media: Media, title: string, year: string, named = true) {
  if (!video.test(name) || /(?:^|[ ._-])(?:sample|trailer|preview|teaser|featurette)(?:[ ._-]|$)/i.test(name)) return false;
  if (media.type === 'movie') {
    return named
      ? `${slug(name)}-`.startsWith(`${slug(title)}-${year}-`)
      : `-${slug(name)}-`.includes(`-${year}-`) && !/(?:^|[ ._-])s\d+e\d+/i.test(name);
  }
  const episode = name
    .replace(/\bs(\d{1,2})[ ._-]+e(\d{1,3})\b/gi, 'S$1E$2')
    .replace(/\b(\d{1,2})[xх](\d{1,3})\b/gi, 'S$1E$2')
    .replace(/^(\d{1,3})[ ._-]+(\p{L}.*?)[ ._-]+s(\d{1,2})(?=[ ._-](?:19|20)\d{2}[ ._-])/iu, '$2.S$3E$1');
  return (
    (!named || slug(episode).startsWith(`${slug(title)}-`)) &&
    [...episode.matchAll(/(?:^|[ ._-])s\d+e\d+/gi)].length === 1 &&
    new RegExp(`(?:^|[ ._-])s0*${media.season}e0*${media.episode}(?=[ ._-])`, 'i').test(episode) &&
    !/s\d+e\d+(?:[ ._&+-]*(?:e\d+|to[ ._-]*e?\d+)|[ ._]*-[ ._]*\d+(?!\d|[pi]\b))/i.test(episode)
  );
}

type File = Pick<z.infer<typeof publicRows>[number], 'fid' | 'file_name' | 'is_dir'>;

export function seasonFolder(rows: File[], number: number) {
  const folders = rows.filter(row => row.is_dir === 1 && season(row.file_name, number));
  return folders.length === 1 ? folders[0].fid : null;
}

export function exactFile(
  rows: File[],
  media: Media,
  { title, year }: Pick<Mapping, 'title' | 'year'>,
  recording?: () => void
) {
  const choices = rows.filter(row => row.is_dir === 0 && matches(row.file_name, media, title, year, false));
  const cam = (row: File) => media.type === 'movie' &&
    /(?:^|[^\da-z])(?:hdcam|camrip|cam|telesync|hdts|hdtc|telecine|tsrip)(?:[^\da-z]|$)/i.test(
      row.file_name.slice(row.file_name.lastIndexOf(year) + year.length)
    );
  const pick = (files: File[]) => files.find(row => matches(row.file_name, media, title, year)) ?? files[0];
  const file = pick(choices.filter(row => !cam(row))) ??
    (media.type === 'movie' && media.recordings ? pick(choices) : undefined);
  if (!file || !file.fid || rows.filter(row => row.fid === file.fid).length !== 1) return null;
  if (cam(file)) recording?.();
  return file.fid;
}

export async function publicFile(share: Mapping, media: Media, recording?: () => void) {
  try {
    let rows = share.rows;
    if (!rows) return null;
    if (media.type === 'show') {
      const parent = seasonFolder(rows, media.season);
      if (!parent) return null;
      const { code, data } = await publicList(share.key, parent, AbortSignal.timeout(5500));
      const parsed = publicRows.safeParse(data?.file_list);
      if (
        code !== 1 ||
        data.has_more ||
        !parsed.success ||
        parsed.data.some(row => row.uid !== share.owner || row.parent_id !== parent)
      )
        return null;
      rows = parsed.data;
    }
    return exactFile(rows, media, share, recording);
  } catch {
    return null;
  }
}
