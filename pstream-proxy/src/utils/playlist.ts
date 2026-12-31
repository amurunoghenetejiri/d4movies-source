export function isPlaylistResponse(
  upstreamContentType: string,
  requestUrl: string,
): boolean {
  return (
    upstreamContentType.includes('mpegurl') ||
    upstreamContentType.includes('m3u8') ||
    requestUrl.includes('.m3u8') ||
    requestUrl.includes('/playlist') ||
    requestUrl.includes('playlist')
  );
}
