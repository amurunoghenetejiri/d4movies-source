import { guestOrigin } from '../../../utils/febbox';

type Dates = { id: number; number: number; date: string }[];
const cache = new Map<string, { expires: number; dates: Promise<Dates> }>();

async function fetchDates(id: number, season: number, key: string): Promise<Dates> {
  const url = new URL(`https://api.mdblist.com/shows/${id}/seasons/${season}/air-dates`);
  url.searchParams.set('apikey', key);
  const res = await fetch(url, {
    signal: AbortSignal.timeout(2500),
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
    redirect: 'error',
    cache: 'no-store',
  });
  if (!res.ok || Number(res.headers.get('content-length')) > 512000) return [];
  const data = await res.json();
  if (data?.tmdb !== id || data.season !== season || !Array.isArray(data.episodes)) return [];
  const dates: Dates = [];
  const seen = new Set<number>();
  for (const row of data.episodes.slice(0, 2000)) {
    if (
      !Number.isSafeInteger(row?.tmdb) ||
      row.tmdb < 1 ||
      !Number.isSafeInteger(row.episode) ||
      row.episode < 1
    )
      continue;
    if (seen.has(row.episode)) return [];
    seen.add(row.episode);
    if (
      typeof row.air_date === 'string' &&
      /^\d{4}-\d\d-\d\d(?:T\d\d:\d\d:\d\d(?:\.\d{1,3})?Z)?$/.test(row.air_date) &&
      Number.isFinite(Date.parse(row.air_date)) &&
      new Date(row.air_date).toISOString().startsWith(row.air_date.slice(0, 10))
    )
      dates.push({ id: row.tmdb, number: row.episode, date: row.air_date });
  }
  return dates;
}

export default defineEventHandler(async event => {
  if (!guestOrigin(getHeader(event, 'origin'))) throw createError({ statusCode: 403 });
  const id = Number(getRouterParam(event, 'id'));
  const season = Number(getRouterParam(event, 'season'));
  if (
    !Number.isInteger(id) ||
    id < 1 ||
    id > 1e7 ||
    !Number.isInteger(season) ||
    season < 1 ||
    season > 10000
  )
    throw createError({ statusCode: 400 });
  setResponseHeaders(event, { 'Cache-Control': 'private, max-age=300', Vary: 'Origin' });
  const key = process.env.MDBLIST_API_KEY?.trim();
  if (!key) return [];
  const name = `${id}:${season}`;
  const hit = cache.get(name);
  if (hit && hit.expires > Date.now()) return hit.dates;
  const entry = {
    expires: Date.now() + 3600000,
    dates: fetchDates(id, season, key).catch(() => []),
  };
  cache.set(name, entry);
  if (cache.size > 512) cache.delete(cache.keys().next().value as string);
  const dates = await entry.dates;
  if (!dates.length) entry.expires = Date.now() + 60000;
  return dates;
});
