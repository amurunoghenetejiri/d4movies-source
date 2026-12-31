type Kind = 'movie' | 'show' | 'anime';
export type Popular = Record<Kind, number[]>;

const WEEK_MINUTES = 7 * 24 * 60;
const TTL_MS = 3 * 60 * 60 * 1000;
const PAGES = 500;
const TOP = 100;

const empty = (): Popular => ({ movie: [], show: [], anime: [] });

export function titleOf(path: string): [Kind, number] | null {
  let match = /^\/title\/(movie|show|anime)\/([1-9]\d{0,9})(?:[-/]|$)/.exec(path);
  if (match) return [match[1] as Kind, Number(match[2])];
  match = /^\/media\/(?:tmdb|anilist)-(movie|tv|anime)-([1-9]\d{0,9})(?:[-/]|$)/.exec(path);
  if (match) return [match[1] === 'tv' ? 'show' : (match[1] as Kind), Number(match[2])];
  match = /^\/([msa])\/(?:[^/]*-)?([1-9]\d{0,9})(?:\/|$)/.exec(path);
  if (match)
    return [match[1] === 'm' ? 'movie' : match[1] === 's' ? 'show' : 'anime', Number(match[2])];
  return null;
}

export function rank(pages: Array<{ value?: unknown; count?: unknown }>): Popular {
  const counts: Record<Kind, Map<number, number>> = {
    movie: new Map(),
    show: new Map(),
    anime: new Map(),
  };
  for (const page of pages) {
    const title = typeof page.value === 'string' ? titleOf(page.value) : null;
    const count = Number(page.count);
    if (!title || !Number.isFinite(count) || count <= 0) continue;
    const [kind, id] = title;
    counts[kind].set(id, (counts[kind].get(id) ?? 0) + count);
  }
  const top = (map: Map<number, number>) =>
    [...map]
      .sort((a, b) => b[1] - a[1] || a[0] - b[0])
      .slice(0, TOP)
      .map(([id]) => id);
  return { movie: top(counts.movie), show: top(counts.show), anime: top(counts.anime) };
}

function config() {
  const url = (process.env.TRACK_URL || '').replace(/\/+$/, '');
  const key = process.env.TRACK_READ || '';
  const sites = [
    ...new Set(
      (process.env.TRACK_IDS || '')
        .split(',')
        .map(entry => entry.split(':')[1]?.trim())
        .filter((id): id is string => !!id && /^\d+$/.test(id))
    ),
  ];
  return url && key && sites.length ? { url, key, sites } : null;
}

async function pagesOf(url: string, key: string, site: string) {
  const query = new URLSearchParams({
    parameter: 'pathname',
    limit: String(PAGES),
    page: '1',
    time_zone: 'UTC',
    past_minutes_start: String(WEEK_MINUTES),
    past_minutes_end: '0',
  });
  const res = await fetch(`${url}/api/sites/${site}/metric?${query}`, {
    headers: { authorization: `Bearer ${key}` },
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`track ${res.status}`);
  const body: any = await res.json();
  const rows = body?.data?.data ?? body?.data;
  return Array.isArray(rows) ? rows : [];
}

let cached: { at: number; value: Popular } | null = null;
let pending: Promise<Popular> | null = null;

async function load(): Promise<Popular> {
  const setup = config();
  if (!setup) return empty();
  const results = await Promise.allSettled(
    setup.sites.map(site => pagesOf(setup.url, setup.key, site))
  );
  const pages = results.flatMap(result => (result.status === 'fulfilled' ? result.value : []));
  if (!pages.length && cached) return cached.value;
  return rank(pages);
}

export async function popular(now = Date.now()): Promise<Popular> {
  if (cached && now - cached.at < TTL_MS) return cached.value;
  if (!pending)
    pending = load()
      .catch(() => cached?.value ?? empty())
      .then(value => {
        cached = { at: Date.now(), value };
        return value;
      })
      .finally(() => {
        pending = null;
      });
  return pending;
}
