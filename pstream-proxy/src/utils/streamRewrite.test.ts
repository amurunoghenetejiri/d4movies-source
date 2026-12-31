import { describe, expect, it } from 'vitest';

import { rewriteM3U8 } from '../routes/stream';

describe('rewriteM3U8', () => {
  const baseProxyUrl = 'https://proxy.example.com';

  it('rewrites master playlist variants and media audio tracks to /stream', () => {
    const masterPlaylist = `#EXTM3U
#EXT-X-VERSION:3
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",NAME="English",DEFAULT=YES,AUTOSELECT=YES,URI="audio/eng.m3u8"
#EXT-X-STREAM-INF:BANDWIDTH=1280000,RESOLUTION=1280x720,AUDIO="audio"
720p.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=2560000,RESOLUTION=1920x1080,AUDIO="audio"
https://cdn.example.com/streams/1080p.m3u8`;

    const rewritten = rewriteM3U8(
      masterPlaylist,
      'https://cdn.example.com/streams/master.m3u8',
      baseProxyUrl,
    );

    expect(rewritten).toContain('URI="https://proxy.example.com/stream?url=');
    expect(rewritten).toContain('https://proxy.example.com/stream?url=');
    expect(rewritten).not.toContain('https://proxy.example.com/fragment?url=');
  });

  it('rewrites media playlist segments, init maps, and keys to /fragment', () => {
    const mediaPlaylist = `#EXTM3U
#EXT-X-VERSION:6
#EXT-X-TARGETDURATION:6
#EXT-X-KEY:METHOD=AES-128,URI="key.bin",IV=0x0123456789ABCDEF0123456789ABCDEF
#EXT-X-MAP:URI="init.mp4"
#EXTINF:6.0,
seg-1.m4s
#EXTINF:6.0,
https://cdn.example.com/seg-2.m4s
#EXT-X-ENDLIST`;

    const rewritten = rewriteM3U8(
      mediaPlaylist,
      'https://cdn.example.com/video/index.m3u8',
      baseProxyUrl,
    );

    expect(rewritten).toContain(
      '#EXT-X-KEY:METHOD=AES-128,URI="https://proxy.example.com/fragment?url=',
    );
    expect(rewritten).toContain(
      '#EXT-X-MAP:URI="https://proxy.example.com/fragment?url=',
    );
    expect(rewritten).toContain('https://proxy.example.com/fragment?url=');
    expect(rewritten).not.toContain('https://proxy.example.com/stream?url=');
  });
});
