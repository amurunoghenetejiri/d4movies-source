import { onMemoryPressure, trimMap } from './memory';

interface CacheEntry {
  value: unknown;
  expiresAt: number;
}

export const CACHE_MAX_SIZE = 500;
export const CACHE_TTL_MS = 15 * 60 * 1000;
const cache: Map<string, CacheEntry> = new Map();

export function sweepExpired(): void {
  const now = Date.now();
  for (const [k, entry] of cache.entries()) {
    if (entry.expiresAt < now) {
      cache.delete(k);
    }
  }
}

onMemoryPressure((share) => {
  sweepExpired();
  trimMap(cache, share);
  trimMap(qualityCache, share);
});

if (typeof setInterval !== 'undefined') {
  const sweepTimer = setInterval(sweepExpired, 3 * 60 * 1000);
  sweepTimer.unref?.();
}

export function getEntry(key: string): unknown | null {
  const entry = cache.get(key);
  if (!entry) return null;
  if (entry.expiresAt < Date.now()) {
    cache.delete(key);
    return null;
  }
  return entry.value;
}

export function getEntryAge(key: string): number | null {
  const entry = cache.get(key);
  if (!entry) return null;
  return CACHE_TTL_MS - (entry.expiresAt - Date.now());
}

export function deleteEntry(key: string) {
  cache.delete(key);
}

export function setEntry(
  key: string,
  value: unknown,
  ttlMs: number = CACHE_TTL_MS,
) {
  if (cache.size >= 100) {
    sweepExpired();
  }
  cache.delete(key);
  cache.set(key, { value, expiresAt: Date.now() + Math.max(0, ttlMs) });
  if (cache.size > CACHE_MAX_SIZE) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey !== undefined) cache.delete(oldestKey);
  }
}

export function isValidRunOutput(
  body: unknown,
): body is { source: string; stream: Record<string, unknown> } {
  if (!body || typeof body !== 'object') return false;
  const b = body as Record<string, unknown>;
  if (typeof b.source !== 'string' || !b.source || b.source.length > 128)
    return false;
  if (!b.stream || typeof b.stream !== 'object') return false;
  const stream = b.stream as Record<string, unknown>;
  if (stream.flags != null && !Array.isArray(stream.flags)) return false;
  if (!canShareStream(b.source, stream)) return false;
  return (
    stream.type === 'hls' || stream.type === 'dash' || stream.type === 'file'
  );
}

export function canShareStream(
  source: string,
  stream: Record<string, unknown>,
): boolean {
  if (
    ['febbox', 'torbox'].includes(source.toLowerCase()) ||
    stream.local ||
    stream.private ||
    stream.cam
  )
    return false;
  if (Array.isArray(stream.flags) && stream.flags.includes('bound'))
    return false;
  const pending: unknown[] = [stream];
  let budget = 4096;
  while (pending.length) {
    const value = pending.pop();
    if (!value || typeof value !== 'object') continue;
    for (const [name, child] of Object.entries(value)) {
      if (
        --budget < 0 ||
        /^(cookie|set-cookie|authorization|proxy-authorization|x-api-key)$/i.test(
          name,
        )
      )
        return false;
      if (typeof child === 'object') pending.push(child);
      else if (
        typeof child === 'string' &&
        (/^https?:\/\/[^/]*@/i.test(child) ||
          /\/(?:torbox|febbox)\?play=|^https?:\/\/(?:[\w-]+\.)*(?:torbox\.app|tb-cdn\.(?:io|st|pw|cx|earth)|hls\.[\w-]+\.net)(?:[/:?#]|$)/i.test(
            child,
          ))
      )
        return false;
    }
  }
  return true;
}

export function canServeCachedEntry(
  cached: { source: string } | null,
  sourceOrder?: string[],
): boolean {
  if (!cached) return false;
  if (!sourceOrder) return true;
  return sourceOrder.includes(cached.source);
}

const QUALITY_MAX_KEYS = 1000;
const QUALITY_RANK: Record<string, number> = {
  unknown: 0,
  '360': 1,
  '480': 2,
  '720': 3,
  '1080': 4,
  '2160': 5,
};
const qualityCache = new Map<string, Record<string, string>>();

export function getQualities(mediaKey: string): Record<string, string> {
  return qualityCache.get(mediaKey) ?? {};
}

export function rememberQuality(
  mediaKey: string,
  sourceId: string,
  quality: string,
): void {
  if (
    !sourceId ||
    ['febbox', 'torbox'].includes(sourceId.toLowerCase()) ||
    sourceId.length > 128 ||
    sourceId in Object.prototype ||
    !Object.prototype.hasOwnProperty.call(QUALITY_RANK, quality) ||
    QUALITY_RANK[quality] <= 0
  )
    return;
  const map = qualityCache.get(mediaKey) ?? {};
  if (!(sourceId in map) && Object.keys(map).length >= 256) return;
  if ((QUALITY_RANK[map[sourceId]] ?? -1) < QUALITY_RANK[quality]) {
    map[sourceId] = quality;
  }
  qualityCache.delete(mediaKey);
  qualityCache.set(mediaKey, map);
  if (qualityCache.size > QUALITY_MAX_KEYS) {
    const oldest = qualityCache.keys().next().value;
    if (oldest !== undefined) qualityCache.delete(oldest);
  }
}

export function getMediaCacheKey(
  meta: {
    type?: string;
    tmdbId?: string;
    season?: { tmdbId?: string; number?: number };
    episode?: { tmdbId?: string; number?: number };
  },
  isAnime = false,
): string {
  const prefix = isAnime ? 'anime-' : '';
  if (meta.type === 'show' && meta.season?.tmdbId && meta.episode?.tmdbId) {
    return `${prefix}show-${meta.tmdbId}-${meta.season.tmdbId}-${meta.episode.tmdbId}`;
  }
  return `${prefix}movie-${meta.tmdbId ?? ''}`;
}
