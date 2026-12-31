import { isFirefox } from '~utils/extension';

const CHALLENGE_TITLE =
  /just a moment|attention required|checking (?:your|the) browser|one more step|security check|verify(?:ing)? (?:that )?you are (?:a )?human|human verification|ddos-guard|ddos protection|sucuri website firewall|captcha/i;
const CHALLENGE_BODY =
  /challenges\.cloudflare\.com|_cf_chl_opt|cf-chl-|ddos-guard|hcaptcha\.com\/1\/api|google\.com\/recaptcha|sucuri_cloudproxy_js|awswaf|vercel security checkpoint/i;
const CLEARANCE = /^(?:cf_clearance|__ddg\w*|_vcrcs|aws-waf-token|sucuri_cloudproxy_uuid_\w+)$/i;
const PATIENCE = 90000;
const QUIET = 2500;
const WIDTH = 440;
const HEIGHT = 600;

const solving = new Map<string, Promise<boolean>>();
const failedAt = new Map<string, number>();

function siteOf(hostname: string) {
  return hostname.toLowerCase().split('.').slice(-2).join('.');
}

export async function isChallenge(response: Response, hostname: string, pageUrl: string) {
  if (siteOf(new URL(pageUrl).hostname) === siteOf(hostname)) return false;
  const header = (name: string) => (response.headers.get(name) ?? '').toLowerCase();
  if (header('cf-mitigated') === 'challenge' || header('x-vercel-mitigated') === 'challenge') return true;
  if (/challenge|captcha/.test(header('x-amzn-waf-action'))) return true;
  if (![202, 403, 405, 429, 503].includes(response.status)) return false;
  if (header('server').includes('ddos-guard')) return true;
  if (!header('content-type').includes('html')) return false;
  const text = await response
    .clone()
    .text()
    .catch(() => '');
  return CHALLENGE_BODY.test(text.slice(0, 200000));
}

async function clearances(url: string) {
  const cookies = await (chrome || browser).cookies
    .getAll({ url, ...(isFirefox() && { firstPartyDomain: new URL(url).hostname }) })
    .catch(() => [] as chrome.cookies.Cookie[]);
  return new Map(cookies.filter((c) => CLEARANCE.test(c.name)).map((c) => [c.name, c.value]));
}

const wait = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

export function solveChallenge(url: string, windowId?: number): Promise<boolean> {
  const { origin } = new URL(url);
  const pending = solving.get(origin);
  if (pending) return pending;
  if (Date.now() - (failedAt.get(origin) ?? 0) < 300000) return Promise.resolve(false);

  const task = (async () => {
    const before = await clearances(origin);
    const parent = windowId !== undefined ? await chrome.windows.get(windowId).catch(() => null) : null;
    const popup = await chrome.windows.create({ url, type: 'popup', state: 'minimized' }).catch(() => null);
    const tabId = popup?.tabs?.[0]?.id;
    if (!popup?.id || tabId === undefined) return false;
    const started = Date.now();
    let shown = false;
    let ok = false;
    try {
      while (Date.now() - started < PATIENCE) {
        await wait(500);
        const tab = await chrome.tabs.get(tabId).catch(() => null);
        if (!tab) break;
        const now = await clearances(origin);
        if ([...now].some(([name, value]) => before.get(name) !== value)) {
          ok = true;
          break;
        }
        if (
          tab.status === 'complete' &&
          tab.title &&
          !CHALLENGE_TITLE.test(tab.title) &&
          !tab.title.startsWith('http')
        ) {
          ok = true;
          break;
        }
        if (!shown && Date.now() - started > QUIET) {
          shown = true;
          const box =
            parent?.left !== undefined && parent.top !== undefined && parent.width && parent.height
              ? {
                  left: Math.round(parent.left + (parent.width - WIDTH) / 2),
                  top: Math.round(parent.top + (parent.height - HEIGHT) / 2),
                }
              : {};
          await chrome.windows
            .update(popup.id, { state: 'normal', focused: true, width: WIDTH, height: HEIGHT, ...box })
            .catch(() => {});
        }
      }
    } finally {
      await chrome.windows.remove(popup.id).catch(() => {});
      if (windowId !== undefined) await chrome.windows.update(windowId, { focused: true }).catch(() => {});
      if (!ok) failedAt.set(origin, Date.now());
      solving.delete(origin);
    }
    return ok;
  })();
  solving.set(origin, task);
  return task;
}
