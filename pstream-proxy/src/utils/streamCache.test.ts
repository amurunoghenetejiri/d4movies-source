import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  canServeCachedEntry,
  getEntry,
  setEntry,
  deleteEntry,
  isValidRunOutput,
  getMediaCacheKey,
  getQualities,
  rememberQuality,
  canShareStream,
  CACHE_MAX_SIZE,
} from '@/utils/streamCache';

const validOutput = {
  source: 'vera',
  stream: { type: 'hls', playlist: 'https://x.com/a.m3u8' },
};

describe('isValidRunOutput', () => {
  it('refuses private sources from shared stream eligibility', () => {
    expect(canShareStream('febbox', {})).toBe(false);
    expect(canShareStream('TORBOX', {})).toBe(false);
    expect(canShareStream('public', {})).toBe(true);
  });

  it('keeps private or viewer-bound playback out of shared results', () => {
    for (const extra of [
      { local: true },
      { cam: true },
      { playlist: 'https://example.test/torbox?play=opaque' },
      { playlist: 'https://hls.example.net/path' },
      { playlist: 'https://cdn.tb-cdn.io/path' },
      { flags: ['bound'] },
      { flags: {} },
      { headers: { Cookie: 'private' } },
      {
        qualities: {
          '720': { preferredHeaders: { authorization: 'private' } },
        },
      },
      { playlist: 'https://user:pass@cdn.example/media' },
    ])
      expect(
        isValidRunOutput({
          source: 'one',
          stream: { ...validOutput.stream, ...extra },
        }),
      ).toBe(false);
    expect(isValidRunOutput({ ...validOutput, source: 'febbox' })).toBe(false);
    expect(isValidRunOutput({ ...validOutput, source: 'TORBOX' })).toBe(false);
    expect(
      isValidRunOutput({
        source: 'one',
        stream: {
          ...validOutput.stream,
          headers: { Referer: 'https://cdn.example' },
        },
      }),
    ).toBe(true);
  });

  it('accepts a well-shaped hls output', () => {
    expect(isValidRunOutput(validOutput)).toBe(true);
  });

  it('accepts a well-shaped file output', () => {
    expect(
      isValidRunOutput({
        source: 'petra',
        stream: { type: 'file', qualities: {} },
      }),
    ).toBe(true);
  });

  it('accepts a well-shaped dash output', () => {
    expect(
      isValidRunOutput({
        source: 'yenime',
        stream: { type: 'dash', manifest: 'https://x.com/a.mpd' },
      }),
    ).toBe(true);
  });

  it('rejects missing source', () => {
    expect(isValidRunOutput({ stream: { type: 'hls' } })).toBe(false);
  });

  it('rejects an unknown stream type', () => {
    expect(isValidRunOutput({ source: 'x', stream: { type: 'webrtc' } })).toBe(
      false,
    );
  });

  it('rejects non-object input', () => {
    expect(isValidRunOutput('nope')).toBe(false);
    expect(isValidRunOutput(null)).toBe(false);
  });
});

describe('getEntry/setEntry/deleteEntry', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('returns null for a key that was never set', () => {
    expect(getEntry('never-set-key')).toBeNull();
  });

  it('returns what was set', () => {
    setEntry('movie-550', validOutput);
    expect(getEntry('movie-550')).toEqual(validOutput);
  });

  it('deleteEntry removes a key', () => {
    setEntry('movie-to-delete', validOutput);
    deleteEntry('movie-to-delete');
    expect(getEntry('movie-to-delete')).toBeNull();
  });

  it('expires entries past the TTL', () => {
    vi.useFakeTimers();
    setEntry('show-1-1-1', validOutput);
    expect(getEntry('show-1-1-1')).toEqual(validOutput);
    vi.advanceTimersByTime(21 * 60 * 1000);
    expect(getEntry('show-1-1-1')).toBeNull();
  });

  it('supports a longer TTL for stable metadata caches', () => {
    vi.useFakeTimers();
    setEntry('meta-movie-550', validOutput, 4 * 60 * 60 * 1000);
    vi.advanceTimersByTime(3 * 60 * 60 * 1000);
    expect(getEntry('meta-movie-550')).toEqual(validOutput);
    vi.advanceTimersByTime(61 * 60 * 1000);
    expect(getEntry('meta-movie-550')).toBeNull();
  });

  it('evicts the oldest entry once past CACHE_MAX_SIZE', () => {
    setEntry('eviction-victim', validOutput);
    for (let i = 0; i < CACHE_MAX_SIZE; i += 1) {
      setEntry(`eviction-filler-${i}`, validOutput);
    }
    expect(getEntry('eviction-victim')).toBeNull();
    expect(getEntry(`eviction-filler-${CACHE_MAX_SIZE - 1}`)).toEqual(
      validOutput,
    );
  });
});

describe('quality cache (getQualities/rememberQuality)', () => {
  it('returns an empty map for a media key never seen', () => {
    expect(getQualities('q-never')).toEqual({});
  });

  it('records a source quality and reads it back', () => {
    rememberQuality('q-movie-1', 'vera', '720');
    expect(getQualities('q-movie-1')).toEqual({ vera: '720' });
  });

  it('does not remember qualities for private providers', () => {
    rememberQuality('q-private', 'febbox', '1080');
    rememberQuality('q-private', 'TORBOX', '1080');
    expect(getQualities('q-private')).toEqual({});
  });

  it('keeps multiple sources under one media key', () => {
    rememberQuality('q-movie-2', 'vera', '1080');
    rememberQuality('q-movie-2', 'elsie', '720');
    expect(getQualities('q-movie-2')).toEqual({ vera: '1080', elsie: '720' });
  });

  it('only upgrades a source quality, never downgrades it', () => {
    rememberQuality('q-movie-3', 'vera', '1080');
    rememberQuality('q-movie-3', 'vera', '480');
    expect(getQualities('q-movie-3')).toEqual({ vera: '1080' });
    rememberQuality('q-movie-3', 'vera', '2160');
    expect(getQualities('q-movie-3')).toEqual({ vera: '2160' });
  });

  it('ignores unknown/garbage quality labels', () => {
    rememberQuality('q-movie-4', 'vera', 'unknown');
    rememberQuality('q-movie-4', 'vera', 'potato');
    expect(getQualities('q-movie-4')).toEqual({});
  });
});

describe('getMediaCacheKey', () => {
  it('builds a movie key', () => {
    expect(getMediaCacheKey({ type: 'movie', tmdbId: '550' }, false)).toBe(
      'movie-550',
    );
  });

  it('builds a show key including season/episode tmdbId', () => {
    expect(
      getMediaCacheKey(
        {
          type: 'show',
          tmdbId: '1',
          season: { tmdbId: '2' },
          episode: { tmdbId: '3' },
        },
        false,
      ),
    ).toBe('show-1-2-3');
  });

  it('falls back to a movie-shaped key for a show missing season/episode', () => {
    expect(getMediaCacheKey({ type: 'show', tmdbId: '1' }, false)).toBe(
      'movie-1',
    );
  });

  it('prefixes anime keys separately from tmdb keys with the same numeric id', () => {
    expect(getMediaCacheKey({ type: 'movie', tmdbId: '550' }, true)).toBe(
      'anime-movie-550',
    );
    expect(getMediaCacheKey({ type: 'movie', tmdbId: '550' }, true)).not.toBe(
      getMediaCacheKey({ type: 'movie', tmdbId: '550' }, false),
    );
  });
});

describe('canServeCachedEntry (cache eligibility vs a viewer source order)', () => {
  const cached = { source: 'vixsrc' };

  it('serves when the cached source is still in the viewer order', () => {
    expect(canServeCachedEntry(cached, ['vidfast', 'vixsrc'])).toBe(true);
  });

  it('refuses a source the viewer filtered out (marked failed this session)', () => {
    expect(canServeCachedEntry(cached, ['vidfast', 'purstream'])).toBe(false);
  });

  it('refuses on a find-next-source resume that sliced past the cached pick', () => {
    expect(canServeCachedEntry(cached, ['purstream'])).toBe(false);
  });

  it('serves when no order constrains it, and never serves a miss', () => {
    expect(canServeCachedEntry(cached, undefined)).toBe(true);
    expect(canServeCachedEntry(null, ['vixsrc'])).toBe(false);
  });
});
