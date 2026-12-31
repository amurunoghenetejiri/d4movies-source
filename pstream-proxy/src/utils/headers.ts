import { getCorsOriginHeader } from '@/utils/origins';

const headerMap: Record<string, string> = {
  'X-Cookie': 'Cookie',
  'X-Referer': 'Referer',
  'X-Origin': 'Origin',
  'X-User-Agent': 'User-Agent',
  'X-Authorization': 'Authorization',
  'X-Mal-Client-Id': 'X-MAL-CLIENT-ID',
  'X-Sec-Fetch-Site': 'Sec-Fetch-Site',
  'X-Sec-Fetch-Mode': 'Sec-Fetch-Mode',
  'X-Sec-Fetch-Dest': 'Sec-Fetch-Dest',
};

function siteOf(hostname: string): string {
  const labels = hostname.split('.');
  const take =
    labels.length > 2 &&
    labels[labels.length - 2].length <= 3 &&
    labels[labels.length - 1].length === 2
      ? 3
      : 2;
  return labels.slice(-take).join('.');
}

export function inferFetchSite(
  destination: string | undefined,
  claimedPage: string | null,
): 'same-origin' | 'same-site' | 'cross-site' {
  if (!destination || !claimedPage) return 'cross-site';
  try {
    const dest = new URL(destination);
    const from = new URL(claimedPage);
    if (dest.origin === from.origin) return 'same-origin';
    if (siteOf(dest.hostname) === siteOf(from.hostname)) return 'same-site';
  } catch {
  }
  return 'cross-site';
}

const blacklistedHeaders = [
  'cf-connecting-ip',
  'cf-worker',
  'cf-ray',
  'cf-visitor',
  'cf-ew-via',
  'cdn-loop',
  'x-amzn-trace-id',
  'cf-ipcountry',
  'x-forwarded-for',
  'x-forwarded-host',
  'x-forwarded-proto',
  'forwarded',
  'x-real-ip',
  'content-length',
  'x-token',
  'x-token-wanted',
  ...Object.keys(headerMap),
];

const providerHeaders = new Set([
  'x-api-key',
  'x-attest',
  'x-cap-token',
  'x-captcha-token',

  'x-client-info',
  'x-csrf-token',
  'x-embed-parent',
  'x-fingerprint-lite',
  'x-nova-visitor',
  'x-player-key',
  'x-request-lang',
  'x-request-token',
  'x-requested-with',
  'x-stream-ticket',
  'x-stream-token',
  'x-tryembed-bootstrap',
  'x-videa-xs',
  'x-vumeto-session',
  'x-wp-nonce',
]);

function copyHeader(
  headers: Headers,
  outputHeaders: Headers,
  inputKey: string,
  outputKey: string,
) {
  if (headers.has(inputKey))
    outputHeaders.set(outputKey, headers.get(inputKey) ?? '');
}

export function getProxyHeaders(
  headers: Headers,
  destination?: string,
): Headers {
  const output = new Headers();

  if (headers.has('content-type')) {
    output.set('Content-Type', headers.get('content-type') ?? '');
  }

  if (headers.has('range')) {
    output.set('Range', headers.get('range') ?? '');
  }

  output.set(
    'User-Agent',
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Safari/537.36',
  );
  output.set('Accept', '*/*');
  output.set('Accept-Language', 'en-US,en;q=0.9');
  output.set(
    'sec-ch-ua',
    '"Chromium";v="137", "Not;A=Brand";v="24", "Google Chrome";v="137"',
  );
  output.set('sec-ch-ua-mobile', '?0');
  output.set('sec-ch-ua-platform', '"Windows"');
  output.set('sec-fetch-dest', 'empty');
  output.set('sec-fetch-mode', 'cors');
  output.set(
    'sec-fetch-site',
    inferFetchSite(
      destination,
      headers.get('X-Origin') ?? headers.get('X-Referer'),
    ),
  );

  Object.entries(headerMap).forEach((entry) => {
    copyHeader(headers, output, entry[0], entry[1]);
  });

  headers.forEach((value, key) => {
    if (providerHeaders.has(key.toLowerCase())) output.set(key, value);
  });

  return output;
}

export function getAfterResponseHeaders(
  headers: Headers,
  finalUrl: string,
  requestOrigin?: string | null,
): Record<string, string> {
  const output: Record<string, string> = {};

  if (headers.has('Set-Cookie'))
    output['X-Set-Cookie'] = headers.get('Set-Cookie') ?? '';

  let finalDestination = finalUrl;
  try {
    const parsed = new URL(finalUrl);
    finalDestination = parsed.origin + parsed.pathname;
  } catch {
  }

  return {
    'Access-Control-Allow-Origin': getCorsOriginHeader(requestOrigin),
    'Access-Control-Expose-Headers': '*',
    Vary: 'Origin',
    'X-Final-Destination': finalDestination,
    ...output,
  };
}

export function getBlacklistedHeaders() {
  return blacklistedHeaders;
}
