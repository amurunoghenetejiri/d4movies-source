import { z } from 'zod';
import { matches, mediaInput, type Media } from './showbox';
import { credential, fail } from './tracker';
import { destination, playable, subtitle, subtitleRanges, type Selection } from './delivery';
import { matroskaText } from './matroska';
import { ISO_639_1, isIsoLanguage } from './languages';

const api = 'https://api.torbox.app/v1/api/';
export const resolveTimeout = 46000;
const windows = {
  library: [4000, 3000, 7500],
  cache: [3000, 2200, 6000],
  attach: [3000, 2500, 6000],
  stream: [16000, 9000, 25000],
  audio: [10000, 7000, 16000],
  delivery: [7500, 5500, 13000],
  original: [5000, 3500, 9000],
  header: [3500, 3000, 6500],
} as const;
type Step = keyof typeof windows;
type Samples = Partial<Record<Step, number[]>>;
const recent = new Map<string, { until: number; samples: Samples }>();

export function timing(record: string, plan: number) {
  const key = `${record}:${plan}`;
  const now = Date.now();
  const previous = recent.get(key);
  const samples: Samples = previous && previous.until > now ? previous.samples : {};
  if (record) {
    recent.delete(key);
    if (recent.size >= 256) recent.delete(recent.keys().next().value!);
    recent.set(key, { until: now + 30 * 60000, samples });
  }
  function budget(step: Step) {
    const [initial, floor, ceiling] = windows[step];
    const times = samples[step] ?? [];
    const base = times.length >= 4 ? floor : initial;
    return Math.min(ceiling, Math.max(base, Math.ceil(Math.max(0, ...times) * 1.5 + 500)));
  }
  async function run<T>(step: Step, outer: AbortSignal, task: (signal: AbortSignal) => Promise<T>) {
    const ms = budget(step);
    const deadline = AbortSignal.timeout(ms);
    const began = Date.now();
    let ok = false;
    try {
      const value = await task(AbortSignal.any([outer, deadline]));
      ok = !!value;
      return value;
    } finally {
      if (!outer.aborted && (ok || deadline.aborted)) {
        const times = (samples[step] ??= []);
        times.push(deadline.aborted ? ms : Math.max(0, Date.now() - began));
        if (times.length > 12) times.shift();
      }
    }
  }
  return { budget, run };
}
const retry = Symbol();
const unavailable = Symbol();
const hash = z
  .string()
  .regex(/^[a-f0-9]{40}$/i)
  .transform(value => value.toLowerCase());
const id = z.number().int().safe().nonnegative();
const hint = z.object({
  infoHash: hash,
  behaviorHints: z
    .object({
      filename: z.string().min(1).max(2048).optional(),
      videoSize: id.positive().optional(),
    })
    .optional(),
});
export const request = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('link'),
    key: credential.min(16),
    discover: z.boolean().optional(),
  }),
  z.strictObject({ action: z.literal('start'), discover: z.boolean() }),
  z.strictObject({ action: z.literal('poll'), ticket: credential.length(43) }),
  z.strictObject({ action: z.literal('status') }),
  z.strictObject({ action: z.literal('profile') }),
  z.strictObject({ action: z.literal('discover'), discover: z.boolean() }),
  z.strictObject({ action: z.literal('disconnect') }),
  z.strictObject({
    action: z.literal('audio'),
    play: z.string().regex(/^[\w-]{32}$/),
    index: id.max(127),
  }),
  z.strictObject({
    action: z.literal('subtitle'),
    play: z.string().regex(/^[\w-]{32}$/),
    index: id.max(127).nullable(),
    extract: z.literal(true).optional(),
  }),
  z.strictObject({
    action: z.literal('resolve'),
    media: mediaInput,
    title: z.string().trim().min(1).max(200),
    year: z.number().int().min(1870).max(2200),
    imdb: z
      .string()
      .regex(/^tt\d{7,10}$/)
      .optional(),
    quality: z.number().int().min(360).max(4320).optional(),
    minimum: z.number().int().min(360).max(4320).optional(),
    language: z.string().refine(isIsoLanguage).optional(),
    titles: z.array(z.string().trim().min(1).max(200)).max(12).optional(),
    low: z.boolean().optional(),
    recordings: z.boolean().optional(),
    hints: z.array(hint).max(180).optional(),
    listed: z.array(z.number().int().min(0).max(2)).max(3).optional(),
  }),
]);
const download = z.object({
  download_type: z.enum(['torrent', 'usenet', 'webdl']),
  id: id.positive(),
  name: z.string().max(2048).nullish(),
  hash: hash.nullish().catch(null),
  download_finished: z.literal(true),
  download_present: z.literal(true),
  airlocked: z.literal(false).nullish(),
  expires_at: z.string().nullish(),
  files: z.array(z.unknown()).max(5000),
});
const file = z.object({
  id,
  name: z.string().min(1).max(2048),
  infected: z.literal(false).nullish(),
  zipped: z.literal(false).nullish(),
});
const stream = z.object({
  file_id: id,
  audio_index: id.nullish(),
  subtitle_index: z.unknown().optional(),
  hls_url: z.string().max(8192),
  metadata: z
    .object({
      audios: z
        .array(
          z.object({
            language: z.string().nullish(),
            language_full: z.string().nullish(),
            title: z.string().max(96).nullish().catch(null),
            channels: id.max(32).nullish().catch(null),
            codec: z.string().max(20).nullish().catch(null),
          })
        )
        .max(128)
        .optional()
        .catch(undefined),
      subtitles: z.array(z.unknown()).max(128).optional().catch(undefined),
    })
    .nullish()
    .catch(null),
});
const envelope = z.object({ success: z.literal(true), data: z.unknown() });
type Target = {
  tracks?: (selection: Selection) => void;
  media: Media;
  title: string;
  year: number;
  imdb?: string;
  quality?: number;
  minimum?: number;
  language?: string;
  titles?: string[];
  low?: boolean;
  recordings?: boolean;
  hints?: z.infer<typeof hint>[];
  listed?: number[];
  skip?: Set<string>;
  unavailable?: Set<string>;
  clock?: ReturnType<typeof timing>;
  raw?: boolean;
  avc?: boolean;
  edition?: string;
};

function titleKey(value: string) {
  return value
    .normalize('NFKD')
    .toLowerCase()
    .replace(/\p{M}/gu, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

function aliases(target: Target) {
  const supplied = [target.title, ...(target.titles ?? [])];
  const expected = [...supplied, ...supplied.flatMap(transliterations)]
    .map(titleKey)
    .filter(Boolean);
  const names = new Set(expected);
  for (const first of expected)
    for (const second of expected) if (first !== second) names.add(`${first} ${second}`);
  return [...names];
}

function transliterations(value: string) {
  if (!/[а-яё]/i.test(value) || /[^\p{Script=Cyrillic}\p{N}\p{P}\p{Z}\s]/u.test(value)) return [];
  const letters = 'а б в г д е ё ж з и й к л м н о п р с т у ф х ц ч ш щ ъ ы ь э ю я'.split(' ');
  const latin = 'a b v g d e e zh z i y k l m n o p r s t u f kh ts ch sh shch  y  e yu ya'.split(
    ' '
  );
  const convert = (kh: string) =>
    value
      .toLowerCase()
      .replace(/[а-яё]/g, letter => (letter === 'х' ? kh : latin[letters.indexOf(letter)]));
  return [...new Set([convert('kh'), convert('h')])];
}

function rangePack(name: string, media: Media, titles: string[]) {
  if (media.type !== 'show') return null;
  const range =
    name.match(
      /^(.+?)\s*\[(\d{1,2})[xх](\d{1,3})\s*[-–—]\s*(\d{1,3})(?:\s+(?:из|of)\s+\d{1,3})?\]/i
    ) ?? name.match(/^(.+?)[ ._-]+s(\d{1,2})e(\d{1,3})\s*[-–—]\s*e?(\d{1,3})(?=[ ._]|$)/i);
  if (
    !range ||
    !titles.includes(titleKey(range[1])) ||
    Number(range[2]) !== media.season ||
    Number(range[3]) > media.episode ||
    Number(range[4]) < media.episode
  )
    return null;
  return { suffix: name.slice(range[0].length) };
}

function filename(path: string, target: Target, titles = aliases(target)) {
  const normalize = (name: string) =>
    name
      .replace(/[[\]()]/g, '.')
      .replace(/\b(\d{1,2})[xх](\d{1,3})\b/gi, 'S$1E$2')
      .replace(/\bs(\d{1,2})[ ._-]+e(\d{1,3})\b/gi, 'S$1E$2')
      .replace(/сезон[ ._-]*(\d{1,2})[ ._-]*серия[ ._-]*(\d{1,3})/gi, 'S$1E$2');
  const parts = path.split(/[/\\]/);
  const name = normalize(parts.pop() ?? '');
  if (target.media.type === 'movie') return name;
  const prefix = titleKey(name.split(/s\d+e\d+/i)[0]);
  const named = (value: string) =>
    titles.some(alias => value === alias || value === `${alias} ${target.year}`);
  const first = name.match(/^(\d{1,3})[ ._-]+(.+?)[ ._-]+s(\d{1,2})(?=[ ._-])/i);
  if (first && named(titleKey(first[2]))) {
    const suffix = name.slice(first[0].length);
    if (/(?:^|[ ._-])(?:s\d{1,2}|e\d{1,3}|\d{1,3})(?=[ ._-])/i.test(suffix)) return name;
    return `${first[2]}.S${first[3]}E${first[1]}${suffix}`;
  }
  let season: number | undefined;
  let pack: string | undefined;
  for (const raw of parts.reverse()) {
    const range = rangePack(raw, target.media, titles);
    if (range) {
      if (season !== undefined && season !== target.media.season) return name;
      season = target.media.season;
      pack = range.suffix || '.';
      break;
    }
    const part = normalize(raw);
    const folder = titleKey(part);
    const numbered = folder.match(/^(?:s|season |сезон )(\d{1,2})$/i);
    if (numbered) {
      const number = Number(numbered[1]);
      if (season !== undefined && season !== number) return name;
      season = number;
      continue;
    }
    for (const alias of titles) {
      if (folder !== alias && !folder.startsWith(`${alias} `)) continue;
      let rest = folder.slice(alias.length).trim();
      const year = rest.match(/^(\d{4})(?: |$)/);
      if (year) {
        if (Number(year[1]) !== target.year) continue;
        rest = rest.slice(year[0].length);
      }
      const seasonTag = rest.match(/^(?:s|season |сезон )(\d{1,2})(?: |$)/i);
      if (seasonTag) {
        const number = Number(seasonTag[1]);
        if (season !== undefined && season !== number) continue;
        season = number;
        rest = rest.slice(seasonTag[0].length);
      }
      const after = rest.match(/^(\d{4})(?: |$)/);
      if (after) {
        if (Number(after[1]) !== target.year) continue;
        rest = rest.slice(after[0].length);
      }
      if (
        rest &&
        !/^(?:4320p|2160p|1440p|1080p|720p|576p|480p|360p|4k|uhd|web|webrip|webdl|hdtv|bluray|blu ray)(?: |$)/.test(
          rest
        )
      )
        continue;
      pack = part;
      break;
    }
    break;
  }
  if (!pack || (season !== undefined && season !== target.media.season)) return name;
  let episode = name;
  if (/s\d+e\d+/i.test(episode)) {
    if (prefix && !named(prefix)) return name;
    episode = episode.slice(episode.search(/s\d+e\d+/i));
  } else {
    if (season === undefined) return name;
    const numbered = episode.match(/^(.*?)(?:серия[ ._-]*|episode[ ._-]*|e)?(\d{1,3})(?=[ ._-])/i);
    if (
      !numbered ||
      (titleKey(numbered[1]) && !named(titleKey(numbered[1]))) ||
      /^[ ._-]+(?:s\d+e|e?\d{1,3}(?=[ ._-]))/i.test(episode.slice(numbered[0].length))
    )
      return name;
    episode = `S${season}E${numbered[2]}${episode.slice(numbered[0].length)}`;
  }
  return `${target.title}.${episode.replace(/(\.[^.]+)$/, `.${pack}$1`)}`;
}

function recording(name: string, target: Target) {
  const yearIndex = name.indexOf(String(target.year));
  const release = yearIndex < 0 ? name : name.slice(yearIndex + 4);
  return /(?:^|[^a-z0-9])(?:camrip|hdcam|cam|telesync|hdts|hdtc|telecine|tsrip)(?:[^a-z0-9]|$)/i.test(
    release
  );
}

function accepts(target: Target) {
  const { media, title, year } = target;
  const titles = aliases(target);
  return (path: string) => {
    const name = filename(path, target, titles);
    if (
      target.raw &&
      (!/\.mp4$/i.test(name) ||
        /(?:^|[^a-z0-9])(?:[hx][ .-]?265|hevc|hvc1|hev1|av0?1|dv|dvhe|dvh1|dovi|dolby[ .-]?vision|dts|truehd|10bit)(?:[^a-z0-9]|$)/i.test(
          name
        ) ||
        (target.avc && !/\b(?:x264|h[ .-]?264|avc1?)\b/i.test(name)))
    )
      return false;
    if (target.edition !== undefined && edition(name, target) !== target.edition) return false;
    if (
      !titles.length ||
      (recording(name, target) && (media.type !== 'movie' || !target.recordings)) ||
      /(?:^|[ ._-])(?:sample|extras?|trailer|featurette|teaser|screener|dvdscr)(?:[ ._-]|$)/i.test(
        path.replace(/[/\\]/g, ' ')
      )
    )
      return false;
    if (media.type === 'movie') {
      if (
        !titles.some(alias => titleKey(name).startsWith(`${alias} ${year} `)) ||
        /s\d+e\d+/i.test(name)
      )
        return false;
    } else {
      const prefix = titleKey(name.split(/s\d+e\d+/i)[0]);
      if (!titles.some(alias => prefix === alias || prefix === `${alias} ${year}`)) return false;
    }
    return matches(name, media, title, String(year), false);
  };
}

function fileKey(item: { type: string; id: number; file: number }) {
  return `${item.type}:${item.id}:${item.file}`;
}

function accountPath(parent: string | null | undefined, name: string, target: Target) {
  return target.media.type === 'show' &&
    parent &&
    !/[/\\]/.test(parent) &&
    /^(?:(?:s|season[ ._-]+|сезон[ ._-]+)\d{1,2}[/\\])?[^/\\]+$/i.test(name)
    ? `${parent}/${name}`
    : name;
}

export function select(rows: unknown[], target: Target, preview = false) {
  const match = accepts(target);
  let chosen: { type: string; id: number; file: number; name: string; cacheKey?: string } | null =
    null;
  let best = -Infinity;
  let cut: string | undefined;
  for (const row of rows) {
    const parsed = download.safeParse(row);
    if (!parsed.success) continue;
    const item = parsed.data;
    const type = item.download_type === 'webdl' ? 'webdownload' : item.download_type;
    if (item.expires_at && !(Date.parse(item.expires_at) > Date.now())) continue;
    for (const raw of item.files) {
      const checked = file.safeParse(raw);
      if (!checked.success) continue;
      const original = checked.data.name;
      const name = accountPath(item.name, original, target);
      const key = fileKey({ type, id: item.id, file: checked.data.id });
      const cacheKey = item.hash && `${item.hash}:${basename(original)}`;
      const identity = preview ? cacheKey : key;
      if (
        !identity ||
        target.skip?.has(identity) ||
        (!target.raw && target.unavailable?.has(identity)) ||
        !match(name) ||
        below(name, target)
      )
        continue;
      if (target.raw && height(filename(name, target)) > (target.quality ?? 2160)) continue;
      const version = edition(name, target);
      if (cut !== undefined && cut !== version) return null;
      cut = version;
      const score = rank(name, target);
      if (score < best) continue;
      if (score === best) continue;
      best = score;
      chosen = {
        type,
        id: item.id,
        file: checked.data.id,
        name,
        ...(cacheKey && { cacheKey }),
      };
    }
  }
  return chosen;
}

async function json(response: Response) {
  if (!response.body) throw fail(502);
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of response.body) {
    bytes += chunk.byteLength;
    if (bytes > 2 * 1024 * 1024) throw fail(502);
    chunks.push(Buffer.from(chunk));
  }
  return JSON.parse(Buffer.concat(chunks).toString());
}

async function read(
  path: string,
  key: string,
  params: Record<string, string>,
  signal: AbortSignal,
  body?: FormData | Record<string, unknown>
) {
  const url = new URL(path, api);
  url.search = new URLSearchParams(params).toString();
  const response = await fetch(url, {
    headers: {
      ...(key && { Authorization: `Bearer ${key}` }),
      Accept: 'application/json',
      ...(body && !(body instanceof FormData) && { 'Content-Type': 'application/json' }),
    },
    ...(body && { method: 'POST', body: body instanceof FormData ? body : JSON.stringify(body) }),
    redirect: 'error',
    cache: 'no-store',
    signal,
  }).catch(() => null);
  const polling = path === 'user/auth/device/token' && response?.status === 400;
  if (path === 'torrents/createtorrent' && response?.status === 404) return null;
  if (!response || (!response.ok && !polling))
    throw fail(response?.status === 429 ? 429 : response?.status === 401 ? 401 : 502);
  try {
    const answer = await json(response);
    if (polling && answer?.error === 'DEVICE_CODE_NOT_USED') return null;
    return envelope.parse(answer).data;
  } catch {
    throw fail(502);
  }
}

export async function start(origin: string) {
  const host = new URL(origin).hostname
    .split('.')[0]
    .replace(/[^a-z0-9]/gi, '')
    .slice(0, 40);
  const configured = process.env.META_NAME?.split(':')[0].trim();
  const app = configured && /^(?:[a-z0-9]{1,40}|P-Stream)$/i.test(configured)
    ? configured : host.charAt(0).toUpperCase() + host.slice(1);
  const result = z
    .object({
      device_code: z.string().min(16).max(512),
      code: z.string().regex(/^\d{6}$/),
      interval: z.number().int().positive(),
      expires_in: z.number().int().positive(),
    })
    .safeParse(await read('user/auth/device/start', '', { app }, AbortSignal.timeout(5000)));
  if (!result.success) throw fail(502);
  const { device_code, code, interval, expires_in } = result.data;
  return {
    device: device_code,
    code,
    app,
    interval: Math.max(5, interval),
    age: Math.min(600, expires_in),
  };
}

export async function poll(device: string) {
  const data = await read('user/auth/device/token', '', {}, AbortSignal.timeout(5000), {
    device_code: device,
  });
  if (data === null) return null;
  const result = credential.min(16).safeParse((data as { access_token?: unknown })?.access_token);
  if (!result.success) throw fail(502);
  return result.data;
}

function avatar(email: string | null | undefined) {
  if (!email || !/^[\p{L}\p{N}][^@\s]*@[^@\s]+$/u.test(email)) return undefined;
  let color = 0;
  for (let i = 0; i < email.length; i++) color = (Math.imul(color, 31) + email.charCodeAt(i)) | 0;
  return { initial: Array.from(email)[0].toUpperCase(), color: color & 0xffffff };
}

export async function validate(key: string, outer = AbortSignal.timeout(5000)) {
  const account = await read(
    'user/me',
    key,
    { settings: 'false', download_stats: 'false', referral: 'false' },
    AbortSignal.any([outer, AbortSignal.timeout(5000)])
  );
  const pro = z
    .object({
      plan: z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3)]),
      email: z.string().max(320).nullish().catch(null),
      premium_expires_at: z.string().nullish(),
    })
    .safeParse(account);
  if (!pro.success) throw fail(502);
  if (pro.data.plan === 0) throw fail(402);
  if (pro.data.premium_expires_at != null) {
    const expires = Date.parse(pro.data.premium_expires_at);
    if (!Number.isFinite(expires)) throw fail(502);
    if (expires <= Date.now()) throw fail(402);
  }
  return {
    plan: pro.data.plan,
    expires: pro.data.premium_expires_at ?? null,
    avatar: avatar(pro.data.email),
  };
}

const cached = z.object({
  hash,
  name: z.string().max(2048).nullish(),
  files: z.array(file.extend({ size: id.positive() }).nullable().catch(null)).max(5000),
});

const languages = new Intl.DisplayNames(['en'], { type: 'language' });
const native = new Map<string, string | undefined>();
function height(name: string) {
  const value = basename(name);
  const resolution = value.match(
    /(?:^|[\s.[(_-])(4320|2160|1440|1080|720|576|480|360)p(?=[\s.\])_-]|$)/i
  )?.[1];
  if (resolution) return Number(resolution);
  if (/(?:^|[\s.[(_-])(?:4k|uhd|3840[ x]2160)(?=[\s.\])_-]|$)/i.test(value)) return 2160;
  return Number(value.match(/\b(?:1920|1280|720)[x ](1080|720|576|480)\b/i)?.[1] ?? 0);
}

function edition(name: string, target: Target) {
  return (
    filename(name, target)
      .match(/\b(extended|remastered|theatrical|director['’]?s|unrated|uncut|imax)\b/i)?.[1]
      ?.toLowerCase() ?? ''
  );
}

function below(name: string, target: Target) {
  if (target.recordings && !target.minimum && recording(basename(name), target)) return false;
  const { minimum = 720, quality = 2160, low } = target;
  return !low && height(filename(name, target)) < Math.min(Math.max(720, minimum), quality);
}

function language(tag: string | null | undefined, wanted: string) {
  if (!tag) return false;
  const value = tag.trim().toLowerCase().replace(/_/g, '-');
  if (value === languages.of(wanted)?.toLowerCase()) return true;
  if (!native.has(wanted))
    native.set(
      wanted,
      new Intl.DisplayNames([wanted], { type: 'language' }).of(wanted)?.toLowerCase()
    );
  if (value === native.get(wanted)) return true;
  if (!/^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/.test(value)) return false;
  try {
    return new Intl.Locale(value).language === wanted;
  } catch {
    return false;
  }
}

const audioNames = new Map<string, string>();
function trackLanguage(track: {
  language?: string | null;
  language_full?: string | null;
  title?: string | null;
}) {
  const label = track.title?.replace(
    /(?:[\s()[\]._-]+(?:aac|ac3|eac3|dts|opus|flac|stereo|mono|[12578]\.[01]|sdh|forced))+[\s)\]]*$/i,
    ''
  );
  for (const tag of [track.language, track.language_full, label]) {
    if (!tag || tag.length > 64) continue;
    const value = tag.trim().toLowerCase();
    if (/^[a-z]{2,3}(?:[-_][a-z0-9]{2,8})*$/.test(value)) {
      const code = new Intl.Locale(value.split(/[-_]/)[0]).language;
      if (isIsoLanguage(code)) return code;
    }
    if (!audioNames.size) {
      for (const code of ISO_639_1) {
        for (const names of [languages, new Intl.DisplayNames([code], { type: 'language' })]) {
          const name = names.of(code)?.toLowerCase();
          if (name && !audioNames.has(name)) audioNames.set(name, code);
        }
      }
    }
    const known = audioNames.get(value);
    if (known) return known;
  }
  return 'unknown';
}

function rank(name: string, target: Target) {
  name = filename(name, target);
  const { quality = 2160, language: wanted, raw } = target;
  const resolution = height(name);
  const score = resolution <= quality ? resolution : quality / 2 - (resolution - quality) / 10;
  const tags = basename(name)
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u);
  const preferred = wanted && tags.some(tag => language(tag, wanted));
  return (
    score -
    (recording(name, target) ? 200000 : 0) +
    (resolution > 0 && resolution <= quality ? 10000 : 0) +
    (preferred ? 100000 : 0) +
    (raw && /\b(?:x264|h[ .-]?264|avc1?)\b/i.test(name) ? 1500 : 0) +
    (raw && /\baac\b/i.test(name) ? 50 : 0) +
    (/\b(?:web[ .-]?dl|bluray|blu-ray)\b/i.test(name) ? 20 : 0) -
    (/\b(?:dv|dolby[ .-]?vision|3d)\b/i.test(name) ? 2000 : 0)
  );
}

function basename(name: string) {
  return name.split(/[/\\]/).pop() ?? '';
}

function episodePack(target: Target) {
  const { media } = target;
  const titles = aliases(target);
  const pack = accepts({ ...target, raw: false });
  return (name: string) => {
    if (media.type !== 'show') return false;
    if (rangePack(name, media, titles)) return true;
    return pack(`${name}/S${media.season}E${media.episode}.mkv`);
  };
}

async function discover(
  key: string,
  target: Target,
  signal: AbortSignal,
  live: () => Promise<boolean>,
  stage: (name: string) => void,
  fallback?: string
): Promise<ReturnType<typeof select>> {
  const { media, imdb } = target;
  stage('identity');
  if (!imdb || !/^tt\d{7,10}$/.test(imdb)) return null;
  stage('listing');
  const path =
    media.type === 'movie' ? `movie/${imdb}` : `series/${imdb}:${media.season}:${media.episode}`;
  const listing = async (base: string) => {
    const response = await fetch(`${base}/stream/${path}.json`, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(3000)]),
      redirect: 'error',
      cache: 'no-store',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
    });
    if (!response.ok) return [];
    const results = await json(response);
    return Array.isArray(results?.streams) ? results.streams.slice(0, 1600) : [];
  };
  const candidates = new Map<string, NonNullable<z.infer<typeof hint>['behaviorHints']>>();
  const match = accepts(target);
  const includesEpisode = episodePack(target);
  const add = (rows: unknown[]) => {
    for (const raw of rows) {
      const parsed = hint.safeParse(raw);
      if (!parsed.success) continue;
      const { infoHash, behaviorHints } = parsed.data;
      if (behaviorHints?.filename && !match(behaviorHints.filename)) {
        if (!includesEpisode(behaviorHints.filename)) continue;
      }
      if (
        !candidates.has(infoHash) ||
        rank(behaviorHints?.filename ?? '', target) >
          rank(candidates.get(infoHash)?.filename ?? '', target)
      )
        candidates.set(infoHash, behaviorHints ?? {});
    }
  };
  const choices = new Map<string, { name: string; size: number }>();
  if (signal.aborted || !(await live())) return null;
  const bases = [
    'https://torrentio.strem.fun',
    'https://comet.feels.legal',
    'https://stremthru.13377001.xyz/stremio/torz/' +
      Buffer.from(JSON.stringify({ indexers: null, stores: [{ c: 'p2p', t: '' }] })).toString(
        'base64'
      ),
  ];
  add(target.hints ?? []);
  const groups = await Promise.all(
    bases.map((base, index) =>
      candidates.size && target.listed?.includes(index) ? [] : listing(base).catch(() => [])
    )
  );
  groups.forEach(add);
  if (!candidates.size) {
    stage('candidates');
    return null;
  }
  const hashes = [...candidates]
    .map(([digest, candidate]) => ({ digest, score: rank(candidate.filename ?? '', target) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, 180)
    .map(({ digest }) => digest);
  if (signal.aborted || !(await live())) return null;
  stage('cache');
  await Promise.all(
    [0, 60, 120].map(async offset => {
      const batch = hashes.slice(offset, offset + 60);
      if (!batch.length) return;
      const hits = await target
        .clock!.run('cache', signal, deadline =>
          read(
            'torrents/checkcached',
            key,
            { hash: batch.join(','), format: 'list', list_files: 'true' },
            deadline
          )
        )
        .catch(error => {
          if (error?.statusCode === 401 || error?.statusCode === 429) throw error;
          return [];
        });
      if (!Array.isArray(hits) || hits.length > batch.length) return;
      if (hits.length) stage('filename');
      for (const hit of hits) {
        const parsed = cached.safeParse(hit);
        if (!parsed.success || !batch.includes(parsed.data.hash)) continue;
        const { files } = parsed.data;
        const chosen = select(
          [
            {
              id: 1,
              name: parsed.data.name,
              hash: parsed.data.hash,
              download_type: 'torrent',
              download_finished: true,
              download_present: true,
              files,
            },
          ],
          target,
          true
        );
        if (!chosen) continue;
        const verified = files.filter(f => f && f.id === chosen.file);
        if (
          verified.length === 1 &&
          verified[0] &&
          (!choices.has(parsed.data.hash) ||
            rank(verified[0].name, target) > rank(choices.get(parsed.data.hash)!.name, target))
        )
          choices.set(parsed.data.hash, { name: chosen.name, size: verified[0].size });
      }
    })
  );
  if (!choices.size && target.listed?.length && !signal.aborted)
    return discover(
      key,
      { ...target, hints: undefined, listed: undefined },
      signal,
      live,
      stage,
      fallback
    );
  if (new Set([...choices.values()].map(choice => edition(choice.name, target))).size > 1)
    return null;
  const ranked = [...choices.keys()]
    .filter(digest => !fallback || rank(choices.get(digest)!.name, target) > rank(fallback, target))
    .sort((a, b) => rank(choices.get(b)!.name, target) - rank(choices.get(a)!.name, target));
  for (const digest of ranked.slice(0, 2)) {
    if (!(await live()) || signal.aborted) return null;
    stage('attachment');
    const form = new FormData();
    form.set('magnet', `magnet:?xt=urn:btih:${digest}`);
    form.set('add_only_if_cached', 'true');
    form.set('allow_zip', 'false');
    form.set('seed', '3');
    form.set('details', 'true');
    const data = await target
      .clock!.run('attach', signal, deadline =>
        read('torrents/createtorrent', key, {}, deadline, form)
      )
      .catch(error => {
        if (error?.statusCode === 401 || error?.statusCode === 429) throw error;
        return null;
      });
    if (data === null) continue;
    const added = z
      .object({
        hash,
        torrent_id: id.positive(),
        details: z.unknown().optional(),
        queued_id: z.null().nullish(),
      })
      .safeParse(data);
    if (!added.success || added.data.hash !== digest) continue;
    stage('item');
    const item = added.data;
    const chosen = choices.get(digest)!;
    const account = cached.extend({ id: id.positive() });
    const matching = (snapshot: z.infer<typeof account>) =>
      snapshot.files.filter(
        f => f && f.size === chosen.size && basename(f.name) === basename(chosen.name)
      );
    let details = item.details;
    let verified = account.safeParse(details);
    if (verified.success && (verified.data.hash !== digest || verified.data.id !== item.torrent_id))
      continue;
    if (
      !verified.success ||
      !download.omit({ download_type: true }).safeParse(details).success ||
      !matching(verified.data).length
    ) {
      if (signal.aborted || !(await live())) return null;
      details = await target
        .clock!.run('attach', signal, deadline =>
          read(
            'torrents/myitem',
            key,
            { id: String(item.torrent_id), files: 'true', bypass_cache: 'true' },
            deadline
          )
        )
        .catch(error => {
          if (error?.statusCode === 401 || error?.statusCode === 429) throw error;
          return null;
        });
      verified = account.safeParse(details);
    }
    if (!verified.success || verified.data.hash !== digest || verified.data.id !== item.torrent_id)
      continue;
    const files = matching(verified.data);
    if (files.length !== 1 || !files[0]) continue;
    const selected = select([{ ...(details as object), download_type: 'torrent', files }], target);
    if (selected) return selected;
  }
  return null;
}

async function library(key: string, target: Target, signal: AbortSignal) {
  const titles = [target.title, ...(target.titles ?? [])];
  const queries = [...new Set([...titles, ...titles.flatMap(transliterations)])]
    .slice(0, 4)
    .map(title => title.trim().split(/\s+/).slice(0, 10).join(' '));
  const match = accepts(target);
  const rows: unknown[] = [];
  const summary = download.pick({ id: true, download_type: true }).extend({
    name: z.string().optional(),
    files: z.array(z.unknown()).max(5000).nullish(),
    download_present: z.boolean().optional(),
    download_finished: z.boolean().optional(),
  });
  const incomplete: z.infer<typeof summary>[] = [];
  const includesEpisode = episodePack(target);
  await Promise.all(
    queries.map(async query => {
      for (let offset = 0; offset < 150; offset += 50) {
        const page = await read(
          'downloads/search',
          key,
          { query, files: 'true', limit: '50', offset: String(offset) },
          signal
        ).catch(error => {
          if (error?.statusCode === 401 || error?.statusCode === 429) throw error;
          return null;
        });
        if (!Array.isArray(page)) return;
        for (const raw of page) {
          const parsed = summary.safeParse(raw);
          if (!parsed.success) continue;
          const row = parsed.data;
          if (row.download_present === false || row.download_finished === false) continue;
          if (
            download.safeParse(raw).success &&
            row.files?.some(f => {
              const checked = file.safeParse(f);
              return checked.success && match(accountPath(row.name, checked.data.name, target));
            })
          )
            rows.push(raw);
          else if (
            incomplete.length < 4 &&
            !incomplete.some(
              other => other.id === row.id && other.download_type === row.download_type
            ) &&
            (row.files?.some(
              f =>
                typeof (f as { name?: unknown })?.name === 'string' &&
                match((f as { name: string }).name)
            ) ||
              (row.name && (match(row.name) || includesEpisode(row.name))))
          )
            incomplete.push(row);
        }
        if (page.length < 50) break;
      }
    })
  );
  const details = await Promise.all(
    incomplete.map(async row => {
      const kind = row.download_type === 'torrent' ? 'torrents' : row.download_type;
      const data = await read(
        `${kind}/myitem`,
        key,
        { id: String(row.id), files: 'true', bypass_cache: 'true' },
        signal
      ).catch(error => {
        if (error?.statusCode === 401 || error?.statusCode === 429) throw error;
        return null;
      });
      if (!data || (data as { id?: number }).id !== row.id) return null;
      return { name: row.name, ...(data as object), download_type: row.download_type };
    })
  );
  return select([...rows, ...details], target);
}

export async function resolve(
  key: string,
  target: Target,
  allow = false,
  live = async () => true,
  stage: (name: string) => void = () => {},
  protect?: (url: URL, raw: boolean, cam?: boolean) => string | null,
  outer?: AbortSignal
) {
  const deadline = AbortSignal.timeout(resolveTimeout);
  const signal = outer ? AbortSignal.any([outer, deadline]) : deadline;
  const selected = {
    ...target,
    clock: target.clock ?? timing('', target.raw ? 1 : 2),
    skip: new Set<string>(),
    unavailable: new Set<string>(),
  };
  const find = async (next: Target) => {
    let failed = false;
    for (let attempt = 0; attempt < 3; attempt++) {
      const result = await resolveFile(key, next, allow, live, stage, protect, signal);
      if (result === unavailable) failed = true;
      else if (result !== retry) {
        if (result === null && attempt > 0 && !failed) stage('audio');
        return result === null && failed ? false : result;
      }
      if (signal.aborted || !(await live())) return null;
    }
    return failed ? false : null;
  };
  const first = await find(selected);
  if (first !== false) return first;
  if (signal.aborted || !(await live())) return null;
  stage('direct');
  const direct = { ...selected, raw: true, quality: target.quality ?? 1080 };
  if (!target.raw) {
    const raw = await find(direct);
    if (raw !== false) return raw;
  }
  if (signal.aborted || !(await live())) return null;
  return (await find({ ...direct, avc: true })) || null;
}

async function compatible(url: URL, signal: AbortSignal) {
  try {
    const response = await fetch(url, {
      headers: { Range: 'bytes=0-65535' },
      signal,
      redirect: 'error',
      cache: 'no-store',
    });
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      return false;
    }
    const chunks: Buffer[] = [];
    let bytes = 0;
    for await (const chunk of response.body) {
      chunks.push(Buffer.from(chunk.subarray(0, 65536 - bytes)));
      bytes += chunk.length;
      if (bytes >= 65536) break;
    }
    const header = Buffer.concat(chunks).toString('latin1');
    if (header.slice(4, 8) !== 'ftyp') return false;
    const samples = header.indexOf('stsd');
    if (samples < 0) return true;
    return !/dvhe|dvh1|hev1|hvc1|av01|vp09/.test(header.slice(samples, samples + 128));
  } catch {
    return false;
  }
}

async function resolveFile(
  key: string,
  target: Target,
  allow: boolean,
  live: () => Promise<boolean>,
  stage: (name: string) => void,
  protect: ((url: URL, raw: boolean, cam?: boolean) => string | null) | undefined,
  signal: AbortSignal
) {
  stage('library');
  const clock = target.clock!;
  const saved = await clock
    .run('library', signal, deadline => library(key, target, deadline))
    .catch(error => {
      if (!allow || error?.statusCode === 401 || error?.statusCode === 429) throw error;
      return null;
    });
  const item =
    (allow && (await live())
      ? await discover(
          key,
          saved ? { ...target, edition: edition(saved.name, target) } : target,
          signal,
          live,
          stage,
          saved?.name
        ).catch(error => {
          if (error?.statusCode === 401 || error?.statusCode === 429) throw error;
          return null;
        })
      : null) ?? saved;
  if (!item || !(await live())) return null;
  const exclude = (list: Set<string> | undefined) => {
    list?.add(fileKey(item));
    if (item.cacheKey) list?.add(item.cacheKey);
  };
  stage('stream');
  if (target.raw) {
    if (!protect) return null;
    const url = await originalFile(
      key,
      { type: item.type, id: String(item.id), file_id: String(item.file) },
      clock,
      signal
    ).catch(error => {
      if (error?.statusCode !== 502) throw error;
      return null;
    });
    if (!url || !(await clock.run('header', signal, deadline => compatible(url, deadline)))) {
      exclude(target.skip);
      return unavailable;
    }
    return recording(basename(item.name), target) ? protect(url, true, true) : protect(url, true);
  }
  const params = {
    id: String(item.id),
    file_id: String(item.file),
    type: item.type,
    ...(target.quality &&
      !(item.type === 'torrent' && height(filename(item.name, target)) === target.quality) && {
        chosen_resolution_index: String(
          [144, 240, 360, 480, 720, 1080, 1440, 2160].filter(value => value <= target.quality!)
            .length - 1
        ),
      }),
    scrobbling_enabled: 'false',
  };
  const created = await clock
    .run('stream', signal, deadline => read('stream/createstream', key, params, deadline))
    .catch(error => {
      if (!protect || error?.statusCode !== 502) throw error;
      return null;
    });
  const result = stream.safeParse(created);
  if (!result.success) {
    if (!protect) return null;
    stage(created == null ? 'creation' : 'response');
    exclude(target.unavailable);
    return unavailable;
  }
  if (result.data.file_id !== item.file) return null;
  let selected = result.data;
  let current = selected.audio_index ?? 0;
  const tracks = selected.metadata?.audios;
  const codes = tracks?.map(trackLanguage) ?? [];
  if (codes.length && target.language && !(codes.length === 1 && codes[0] === 'unknown')) {
    const index = codes.indexOf(target.language);
    if (index < 0) {
      stage('audio');
      exclude(target.skip);
      return retry;
    }
    if (index !== (selected.audio_index ?? 0)) {
      if (signal.aborted || !(await live())) return null;
      const dubbed = stream.safeParse(
        await clock
          .run('audio', signal, deadline =>
            read(
              'stream/createstream',
              key,
              {
                ...params,
                chosen_audio_index: String(index),
              },
              deadline
            )
          )
          .catch(error => {
            if (error?.statusCode === 401 || error?.statusCode === 429) throw error;
            return null;
          })
      );
      if (signal.aborted) {
        stage('timeout');
        return null;
      }
      if (
        !dubbed.success ||
        dubbed.data.file_id !== item.file ||
        (dubbed.data.audio_index != null && dubbed.data.audio_index !== index)
      ) {
        stage('audio');
        exclude(target.skip);
        return retry;
      }
      selected = dubbed.data;
      current = index;
    }
  }
  stage('destination');
  const url = URL.parse(selected.hls_url);
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.port || url.hash)
    return null;
  stage('domain');
  if (!destination(url)) return null;
  if (protect) {
    if (!(await clock.run('delivery', signal, deadline => playable(url, deadline)))) {
      stage('delivery');
      exclude(target.unavailable);
      return unavailable;
    }
    {
      const audio = (tracks ?? []).map((track, index) => {
        return {
          language: codes[index],
          ...(track.channels && { channels: track.channels }),
          ...(track.codec &&
            /^(?:aac|ac3|eac3|opus|flac|mp3|dts|truehd|vorbis)$/i.test(track.codec) && {
              codec: track.codec,
            }),
        };
      });
      const subtitles = textSubtitles(result.data.metadata?.subtitles);
      if (audio[current] || subtitles.length)
        target.tracks?.({ params, audio, current, ...(subtitles.length && { subtitles }) });
    }
    return recording(basename(item.name), target) ? protect(url, false, true) : protect(url, false);
  }
  stage('sensitive');
  try {
    if (url.href.includes(key) || decodeURIComponent(url.href).includes(key)) return null;
  } catch {
    return null;
  }
  return url.href;
}

export async function switchAudio(
  key: string,
  choice: Selection,
  index: number,
  clock: ReturnType<typeof timing>,
  signal: AbortSignal
) {
  if (!choice.audio[index]) return null;
  const result = stream.safeParse(
    await clock.run('audio', signal, deadline =>
      read(
        'stream/createstream',
        key,
        { ...choice.params, chosen_audio_index: String(index), scrobbling_enabled: 'false' },
        deadline
      )
    )
  );
  if (
    !result.success ||
    String(result.data.file_id) !== choice.params.file_id ||
    result.data.audio_index !== index
  )
    return null;
  const url = URL.parse(result.data.hls_url);
  if (
    !url ||
    !destination(url) ||
    !(await clock.run('delivery', signal, deadline => playable(url, deadline)))
  )
    return null;
  return url;
}

const textSubtitle = z.object({
  language: z.string().max(80).nullish(),
  language_full: z.string().max(80).nullish(),
  title: z.string().max(96).nullish().catch(null),
  codec: z.string().max(24),
});

export function textSubtitles(rows: unknown) {
  if (!Array.isArray(rows) || rows.length > 128) return [];
  return rows.flatMap((row, index) => {
    const parsed = textSubtitle.safeParse(row);
    if (
      !parsed.success ||
      !/^(?:subrip|srt|ass|ssa|webvtt|vtt|mov_text|text|ttml)$/i.test(parsed.data.codec)
    )
      return [];
    return [{ index, language: trackLanguage(parsed.data) }];
  });
}

async function originalFile(
  key: string,
  selected: Selection['params'],
  clock: ReturnType<typeof timing>,
  signal: AbortSignal
) {
  const [kind, field] =
    selected.type === 'torrent'
      ? ['torrents', 'torrent_id']
      : selected.type === 'usenet'
        ? ['usenet', 'usenet_id']
        : ['webdl', 'web_id'];
  const link = await clock.run('original', signal, deadline =>
    read(
      `${kind}/requestdl`,
      key,
      {
        token: key,
        [field]: selected.id,
        file_id: selected.file_id,
        redirect: 'false',
        zip_link: 'false',
        append_name: 'false',
      },
      deadline
    )
  );
  const url = typeof link === 'string' && link.length <= 8192 ? URL.parse(link) : null;
  return url && destination(url) ? url : null;
}

const extracting = new Set<string>();
export async function embeddedText(
  record: string,
  key: string,
  choice: Selection,
  index: number,
  clock: ReturnType<typeof timing>,
  signal: AbortSignal
) {
  const locale = choice.subtitles?.find(row => row.index === index)?.language;
  if (
    !locale ||
    !isIsoLanguage(locale) ||
    extracting.size >= 4 ||
    extracting.has(record) ||
    signal.aborted
  )
    return null;
  extracting.add(record);
  const controller = new AbortController();
  try {
    const stop = AbortSignal.any([controller.signal, signal, AbortSignal.timeout(35000)]);
    const url = await originalFile(key, choice.params, clock, stop);
    if (!url) return null;
    return await matroskaText(subtitleRanges(url, stop), index, locale);
  } catch {
    return null;
  } finally {
    controller.abort();
    extracting.delete(record);
  }
}

export async function switchSubtitle(
  key: string,
  choice: Selection,
  index: number,
  clock: ReturnType<typeof timing>,
  signal: AbortSignal
) {
  const track = choice.subtitles?.find(row => row.index === index);
  if (!track || !Number.isSafeInteger(index) || index < 0 || index > 127) return null;
  const result = stream.safeParse(
    await clock.run('audio', signal, deadline =>
      read(
        'stream/createstream',
        key,
        {
          ...choice.params,
          chosen_audio_index: String(choice.current),
          chosen_subtitle_index: String(index),
          scrobbling_enabled: 'false',
        },
        deadline
      )
    )
  );
  if (
    !result.success ||
    String(result.data.file_id) !== choice.params.file_id ||
    result.data.audio_index !== choice.current ||
    (result.data.subtitle_index != null && result.data.subtitle_index !== index)
  )
    return null;
  const url = URL.parse(result.data.hls_url);
  return (
    url &&
    clock
      .run('delivery', signal, deadline => subtitle(url, track.language, deadline))
      .catch(() => null)
  );
}
