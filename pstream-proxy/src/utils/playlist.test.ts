import { describe, it, expect } from 'vitest';
import { isPlaylistResponse } from '@/utils/playlist';

describe('isPlaylistResponse', () => {
  it('trusts a correct mpegurl content-type', () => {
    expect(
      isPlaylistResponse(
        'application/vnd.apple.mpegurl',
        'https://cdn.example.com/x',
      ),
    ).toBe(true);
  });

  it('trusts the URL even when content-type lies', () => {
    expect(
      isPlaylistResponse(
        'image/jpeg',
        'https://imgcdn44.dpopdrop89.store/cdn/abc?t.m3u8',
      ),
    ).toBe(true);
  });

  it('does not mistake an unrelated binary response for a playlist', () => {
    expect(
      isPlaylistResponse('video/mp2t', 'https://cdn.example.com/segment123.ts'),
    ).toBe(false);
  });
});
