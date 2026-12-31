import {
  defineEventHandler,
  getCookie,
  getRequestURL,
  setResponseHeaders,
  setResponseStatus,
} from 'h3';

import {
  callback,
  callbackPath,
  config,
  googleReturn,
  pairingCookie,
  stateOrigin,
} from '../../utils/febbox';

export default defineEventHandler(event => {
  const c = config();
  const request = getRequestURL(event);
  const oauth = c?.oauth;
  const google = c?.google;
  let location = null;
  if (request.pathname === callbackPath) {
    if (oauth && request.origin === oauth.redirect.origin)
      location = callback(oauth, request.searchParams);
    if (c && google && request.origin === google.redirect.origin) {
      const proof = getCookie(event, pairingCookie(google).name);
      const origin = stateOrigin(google, proof ?? null);
      const link = googleReturn(c, google, proof, request.searchParams);
      if (origin && link) location = `${origin}${callbackPath}#${new URLSearchParams({ link })}`;
    }
  }
  setResponseHeaders(event, {
    'Cache-Control': 'no-store',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
    ...(location ? { Location: location } : {}),
  });
  setResponseStatus(event, location ? 303 : 404);
  return '';
});
