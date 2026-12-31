import { version } from '../../package.json';

export { version };

export function meta() {
  const gate = process.env.CAPTCHA === 'true';
  const key = gate ? process.env.CAPTCHA_CLIENT_KEY || '' : '';
  const pass = key;

  return {
    name: process.env.META_NAME || 'P-Stream: Backend',
    desc:
      process.env.META_DESCRIPTION ||
      "Fire wasn't stolen to be hoarded. It was stolen to be passed on.",
    ver: version,
    ...(process.env.MDBLIST_API_KEY && { dates: true }),
    ...(process.env.SUBSENSE_MANIFEST && { captions: true }),
    ...(process.env.ANIMESUB_MANIFEST && { animeCaptions: true }),
    gate,
    ...(pass ? { pass } : {}),
  };
}
