import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  hkdfSync,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from 'node:crypto';
import { z } from 'zod';
import {
  exactFile,
  mediaInput,
  publicFile,
  seasonFolder,
  type Mapping,
  type Media,
} from './showbox';

const API = 'https://api.febbox.com/oauth';
const WEBSITE = 'https://www.febbox.com';
const SIGNIN = 'https://www.febbox.com/oauth/authorize';
const DOMAIN = /^(?:[a-z0-9-]+\.)+[a-z]{2,63}$/;
const id = z.number().int().safe().positive();
const scope = z.strictObject({ owner: id, root: id }).optional();
type Scope = z.infer<typeof scope>;
const secret = z.string().regex(/^[!-~]{1,8192}$/);
const web = z
  .string()
  .max(8192)
  .regex(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
const pair = z.object({ access: secret, refresh: secret, expires: id });
const stored = z.union([
  pair,
  z.object({ access: web, refresh: z.null(), expires: id.nullable() }),
]);
const size = 256 * 1024;
export const callbackPath = '/connect/febbox';
const stateValue = z
  .string()
  .max(512)
  .regex(/^[\w-]+\.[\w-]{43}$/);
const statePayload = z.tuple([z.uuid(), z.string().max(256), id]);
const oauthCode = z.string().regex(/^[!-~]{1,2048}$/);
const pairingCode = z.string().regex(/^fb1\.[A-Za-z0-9_-]{40,3700}$/);

export const input = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('status') }),
  z.strictObject({ action: z.literal('avatar') }),
  z.strictObject({ action: z.literal('profile') }),
  z.strictObject({ action: z.literal('connect') }),
  z.strictObject({ action: z.literal('webstart') }),
  z.strictObject({ action: z.literal('webfinish'), proof: stateValue, code: pairingCode }),
  z.strictObject({ action: z.literal('disconnect') }),
  z.strictObject({ action: z.literal('link'), key: web }),
  z.strictObject({
    action: z.literal('complete'),
    state: stateValue,
    code: oauthCode.nullable(),
  }),
  z.strictObject({ action: z.literal('play'), file: id, share: scope }),
  z.strictObject({ action: z.literal('lookup'), media: mediaInput }),
  z.strictObject({ action: z.literal('match'), media: mediaInput }),
  z.strictObject({ action: z.literal('resolve'), media: mediaInput }),
]);

type Flow = { client: string; redirect: URL; key: Buffer; origins: Set<string> };
type OAuth = Flow & { secret: string };
type Config = {
  key: Buffer;
  legacy: { key: Buffer; client: string } | null;
  oauth: OAuth | null;
  google: Flow | null;
  hosts: Set<string>;
};
type Tokens = z.infer<typeof stored>;

export class FebboxError extends Error {
  constructor(readonly status: number) {
    super('FebBox request failed');
  }
}

export function browserOrigin(value: string | undefined) {
  const url = value && URL.parse(value);
  if (!url || value !== url.origin) return null;
  if (
    url.protocol === 'https:' ||
    (url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname))
  ) {
    return url.origin;
  }
  return null;
}

export function guestOrigin(origin: string | undefined, env = process.env) {
  return Boolean(
    origin &&
    (env.ALLOWED_ORIGINS ?? '').split(',').some(value => {
      const host = value.trim();
      return browserOrigin(host.includes('://') ? host : `https://${host}`) === origin;
    })
  );
}

export function config(env = process.env): Config | null {
  const master = env.NITRO_CRYPTO_SECRET || env.CRYPTO_SECRET;
  if (!master) return null;
  const client = env.FEBBOX_CLIENT?.trim();
  const secretValue = env.FEBBOX_SECRET?.trim();
  const hex = env.FEBBOX_KEY;
  const redirect = URL.parse(env.FEBBOX_REDIRECT ?? '');
  const flow =
    client &&
    /^[A-Za-z0-9_-]{1,128}$/.test(client) &&
    redirect &&
    browserOrigin(redirect.origin) &&
    redirect.href === `${redirect.origin}${callbackPath}`
      ? {
          client,
          redirect,
          key: Buffer.from(hkdfSync('sha256', master, '', 'febbox/state', 32)),
          origins: new Set(
            (env.ALLOWED_ORIGINS ?? '')
              .split(',')
              .map(value => value.trim())
              .filter(Boolean)
              .map(value => browserOrigin(value.includes('://') ? value : `https://${value}`))
              .filter(
                (origin): origin is string =>
                  origin !== null && origin !== redirect.origin && origin.length <= 256
              )
          ),
        }
      : null;
  const google = flow && /^[a-f0-9]{32}$/i.test(flow.client) ? flow : null;
  const oauth = flow && !google && secretValue ? { ...flow, secret: secretValue } : null;
  const legacy =
    client && hex && /^[a-f0-9]{64}$/i.test(hex) ? { client, key: Buffer.from(hex, 'hex') } : null;
  const hosts = new Set(
    (env.FEBBOX_HOSTS ?? '')
      .split(',')
      .map(host => host.trim().toLowerCase())
      .filter(Boolean)
  );
  if ([...hosts].some(host => !DOMAIN.test(host))) return null;
  hosts.add('hls.shegu.net');
  const key = Buffer.from(hkdfSync('sha256', master, '', 'febbox/account', 32));
  return { key, legacy, oauth, google, hosts };
}

function sign(oauth: Flow, payload: string) {
  return createHmac('sha256', oauth.key)
    .update(JSON.stringify([oauth.client, oauth.redirect.href, payload]))
    .digest('base64url');
}

export function pendingState(oauth: Flow, origin: string) {
  const until = Date.now() + 600_000;
  const payload = Buffer.from(JSON.stringify([randomUUID(), origin, until])).toString('base64url');
  return { state: `${payload}.${sign(oauth, payload)}`, until: new Date(until) };
}

export function stateOrigin(oauth: Flow, state: string | null) {
  if (!state || !stateValue.safeParse(state).success) return null;
  const [payload, mac] = state.split('.');
  if (!timingSafeEqual(Buffer.from(mac), Buffer.from(sign(oauth, payload)))) return null;
  try {
    const parsed = statePayload.safeParse(JSON.parse(Buffer.from(payload, 'base64url').toString()));
    if (!parsed.success) return null;
    const [, origin, until] = parsed.data;
    return until > Date.now() && oauth.origins.has(origin) ? origin : null;
  } catch {
    return null;
  }
}

export function pairingCookie(flow: Flow) {
  const secure = flow.redirect.protocol === 'https:';
  return {
    name: secure ? '__Host-febbox-pair' : 'febbox-pair',
    options: { secure, path: '/', httpOnly: true, sameSite: 'lax' as const, maxAge: 600 },
  };
}

export function googleLogin(flow: Flow) {
  const url = new URL('/login/google', WEBSITE);
  url.search = new URLSearchParams({ client_id: flow.client, jump: flow.redirect.href }).toString();
  return url.href;
}

export function googleReturn(
  c: Config,
  flow: Flow,
  proof: string | undefined,
  query: URLSearchParams
) {
  if (!proof || !stateOrigin(flow, proof)) return null;
  const tokens = [...query.getAll('auth_token'), ...query.getAll('auto_token')];
  if (tokens.length !== 1) return null;
  const parsed = web.max(2500).safeParse(tokens[0]);
  if (!parsed.success) return null;
  const blob = seal(c, `pair:${proof}`, {
    access: parsed.data,
    refresh: null,
    expires: Date.now() + 300_000,
  });
  const code = `fb${blob}`;
  return pairingCode.safeParse(code).success ? code : null;
}

export function googleFinish(
  c: Config,
  flow: Flow,
  origin: string,
  saved: string | undefined,
  proof: string,
  code: string
) {
  if (!saved || saved !== proof || stateOrigin(flow, proof) !== origin) throw new FebboxError(400);
  const tokens = unseal(c, `pair:${proof}`, code.slice(2));
  if (!tokens || tokens.refresh !== null || !tokens.expires || tokens.expires <= Date.now())
    throw new FebboxError(400);
  return tokens.access;
}

export function callback(oauth: OAuth, query: URLSearchParams) {
  if (query.getAll('state').length !== 1) return null;
  const state = query.get('state');
  const origin = stateOrigin(oauth, state);
  if (!origin || !state) return null;
  const code = oauthCode.safeParse(query.get('code'));
  const fragment = new URLSearchParams({ state });
  if (query.getAll('code').length === 1 && code.success && !query.has('error')) {
    fragment.set('code', code.data);
  } else if (
    !query.has('code') &&
    query.getAll('error').length === 1 &&
    query.get('error') === 'access_denied'
  ) {
    fragment.set('error', 'access_denied');
  } else {
    return null;
  }
  return `${origin}${callbackPath}#${fragment}`;
}

export function authorize(c: OAuth, state: string) {
  const url = new URL(SIGNIN);
  url.search = new URLSearchParams({
    response_type: 'code',
    client_id: c.client,
    redirect_uri: c.redirect.href,
    state,
  }).toString();
  return url.href;
}

export function seal(c: Config, user: string, value: Tokens) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', c.key, iv).setAAD(
    Buffer.from(JSON.stringify(['febbox:v1', user]))
  );
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()]);
  return `1.${Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString('base64url')}`;
}

export function unseal(c: Config, user: string, blob: string | null) {
  if (!blob) return null;
  const v1 = blob.startsWith('1.');
  const key = v1 ? c.key : c.legacy?.key;
  const namespace = v1 ? 'febbox:v1' : c.legacy?.client;
  if (!key || !namespace) return null;
  try {
    const bytes = Buffer.from(v1 ? blob.slice(2) : blob, 'base64url');
    const cipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12))
      .setAAD(Buffer.from(JSON.stringify([namespace, user])))
      .setAuthTag(bytes.subarray(12, 28));
    const text = Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]);
    return stored.parse(JSON.parse(text.toString()));
  } catch {
    return null;
  }
}

async function read(
  url: string,
  request: {
    method: 'GET' | 'POST';
    body?: URLSearchParams | FormData;
    headers?: Record<string, string>;
  },
  timeout = 5500
) {
  try {
    const res = await fetch(url, {
      ...request,
      headers: { Accept: 'application/json', ...request.headers },
      redirect: 'error',
      signal: AbortSignal.timeout(timeout),
    });
    if (res.status === 401 || res.status === 429) {
      await res.body?.cancel().catch(() => {});
      return { status: res.status, text: '' };
    }
    const reader = res.body?.getReader();
    if (!reader) throw new FebboxError(502);
    const chunks: Uint8Array[] = [];
    let length = 0;
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      length += next.value.byteLength;
      if (length > size) {
        await reader.cancel().catch(() => {});
        throw new FebboxError(502);
      }
      chunks.push(next.value);
    }
    return { status: res.status, text: Buffer.concat(chunks).toString() };
  } catch {
    throw new FebboxError(502);
  }
}

async function response(url: string, request: Parameters<typeof read>[1], timeout?: number) {
  const { status, text } = await read(url, request, timeout);
  try {
    return { status, body: object(text ? JSON.parse(text) : null) };
  } catch {
    throw new FebboxError(502);
  }
}

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export async function token(
  c: OAuth,
  grant: { code: string } | { refresh: string }
): Promise<z.infer<typeof pair>> {
  const data = new URLSearchParams({
    client_id: c.client,
    client_secret: c.secret,
    ...('code' in grant
      ? { grant_type: 'authorization_code', code: grant.code, redirect_uri: c.redirect.href }
      : { grant_type: 'refresh_token', refresh_token: grant.refresh }),
  });
  const { status, body } = await response(`${API}/token`, { method: 'POST', body: data });
  if (body.error === 'invalid_grant') throw new FebboxError(401);
  if (status === 429) throw new FebboxError(429);
  const duration = z.number().int().positive().max(86_400).safeParse(body.expires_in);
  const parsed = pair.safeParse({
    access: body.access_token,
    refresh: body.refresh_token,
    expires: Date.now() + (duration.success ? duration.data : 0) * 1000,
  });
  if (status !== 200 || body.token_type !== 'Bearer' || !duration.success || !parsed.success) {
    throw new FebboxError(502);
  }
  return parsed.data;
}

async function module(access: string, fields: Record<string, string | number>) {
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) form.set(name, String(value));
  const { status, body } = await response(API, {
    method: 'POST',
    body: form,
    headers: { Authorization: `Bearer ${access}` },
  });
  if (
    status === 401 ||
    (body.code !== 1 &&
      typeof body.msg === 'string' &&
      /\b(?:please log in|please sign in|unauthorized|invalid (?:access )?token|(?:access )?token expired)\b/i.test(
        body.msg
      ))
  ) {
    throw new FebboxError(401);
  }
  if (status === 429 || body.code === -429) throw new FebboxError(429);
  if (status !== 200) throw new FebboxError(502);
  if (body.code !== 1) throw new FebboxError(422);
  return object(body.data);
}

export async function validate(access: string) {
  const data = await module(access, {
    module: 'file_list',
    parent_id: 0,
    page: 1,
    pagelimit: 1,
    order: 'name_asc',
  });
  if (!Array.isArray(data.file_list)) throw new FebboxError(502);
}

const files = z.object({
  from_uid: id,
  share_fid: id,
  has_more: z.literal(0),
  file_list: z
    .array(
      z.object({
        fid: id,
        file_name: z.string().min(1).max(1024),
        is_dir: z.union([z.literal(0), z.literal(1)]),
        parent_id: id,
      })
    )
    .max(100),
});

async function select(
  access: string,
  share: NonNullable<Scope> & { title: string; year: string },
  media: Media,
  recording?: () => void
) {
  const { owner, root } = share;
  async function list(parent: number) {
    const data = files.safeParse(
      await module(access, {
        module: 'file_list',
        parent_id: parent,
        fid: root,
        from_uid: owner,
        page: 1,
        pagelimit: 100,
        order: 'name_asc',
      })
    );
    if (
      !data.success ||
      data.data.share_fid !== root ||
      data.data.from_uid !== owner ||
      data.data.file_list.some(row => row.parent_id !== parent)
    )
      throw new FebboxError(422);
    return data.data.file_list;
  }
  let rows = await list(root);
  if (media.type === 'show') {
    const parent = seasonFolder(rows, media.season);
    if (!parent) throw new FebboxError(422);
    rows = await list(parent);
  }
  const file = exactFile(rows, media, share, recording);
  if (!file) throw new FebboxError(422);
  return { file, share: { owner, root } };
}

export async function avatar(access: string) {
  try {
    const { status, body } = await response(
      `${WEBSITE}/console/user_info`,
      { method: 'GET', headers: { Cookie: `ui=${access}`, 'X-Requested-With': 'XMLHttpRequest' } },
      2000
    );
    if (status !== 200 || body.code !== 1) return null;
    const value = object(body.user).avatar;
    if (typeof value !== 'string' || value.length > 1024 || /[\s\\]/.test(value)) return null;
    const url = URL.parse(value, WEBSITE);
    if (
      !url ||
      ![WEBSITE, 'https://images.febbox.com'].includes(url.origin) ||
      url.username ||
      url.password ||
      url.hash ||
      !/^\/avatar(?:\/[\w./-]+)?$/.test(url.pathname) ||
      [...url.searchParams].some(
        ([name, part]) => !['t', 'uid'].includes(name) || !/^\d{1,20}$/.test(part)
      )
    )
      return null;
    return url.href;
  } catch {
    return null;
  }
}

export async function bandwidth(access: string) {
  try {
    const { status, body } = await response(
      `${WEBSITE}/console/user_traffic_query`,
      {
        method: 'GET',
        headers: {
          Cookie: `ui=${access}`,
          'User-Agent': 'Mozilla/5.0',
          'X-Requested-With': 'XMLHttpRequest',
        },
      },
      2000
    );
    if (status !== 200 || body.code !== 1) return null;
    const data = object(body.data);
    const quota = z
      .object({
        traffic_limit: z
          .string()
          .regex(/^\d+(?:\.\d+)? GB$/)
          .max(24),
        used: z.number().finite().nonnegative(),
        limited: z.union([z.literal(0), z.literal(1)]),
      })
      .safeParse(data);
    if (!quota.success) return null;
    const limit = Number.parseFloat(quota.data.traffic_limit);
    if (!Number.isFinite(limit) || limit <= 0) return null;
    return { left: quota.data.limited ? 0 : Math.max(0, limit - quota.data.used), limit };
  } catch {
    return null;
  }
}

function cdn(c: Config, value: unknown) {
  if (typeof value !== 'string' || value.length > 8192 || /[\s\\]/.test(value)) return null;
  const url = URL.parse(value);
  if (
    url?.protocol === 'https:' &&
    !url.username &&
    !url.password &&
    !url.port &&
    !url.hash &&
    (url.hostname.endsWith('.febbox.com') ||
      url.hostname === 'febbox.com' ||
      c.hosts.has(url.hostname))
  ) {
    return value;
  }
  return null;
}

export async function play(c: Config, access: string, selection: { file: number; share?: Scope }) {
  const { file: fid, share: selected } = selection;
  const data = await module(access, {
    module: 'file_get_play_url_user',
    fid,
    ...(selected && { from_uid: selected.owner, share_fid: selected.root }),
  });
  if (data.fid !== fid || data.traffic_bill !== 'user') throw new FebboxError(502);
  const choices = Array.isArray(data.hls_quality_list) ? data.hls_quality_list.map(object) : [];
  const hls =
    choices
      .sort((a, b) => Number(b.quality === 'AUTO') - Number(a.quality === 'AUTO'))
      .map(row => cdn(c, row.m3u8))
      .find(Boolean) ?? null;
  const original = object(data.original);
  const fileUrl = original.accept_ranges === 1 ? cdn(c, original.download_url) : null;
  if (!hls && !fileUrl) throw new FebboxError(422);
  return { hls, file: fileUrl };
}

async function webHls(c: Config, access: string, share: Mapping, media: Media, recording?: () => void) {
  const file = await publicFile(share, media, recording);
  if (!file) return null;
  const { status, text } = await read(`${WEBSITE}/file/player`, {
    method: 'POST',
    headers: {
      Accept: 'text/html',
      Cookie: `ui=${access}`,
      Origin: WEBSITE,
      Referer: `${WEBSITE}/share/${share.key}`,
      'User-Agent': 'Mozilla/5.0',
      'X-Requested-With': 'XMLHttpRequest',
    },
    body: new URLSearchParams({ fid: String(file), share_key: share.key }),
  });
  if (status === 429) throw new FebboxError(429);
  if (status !== 200) return null;
  const ids = [...text.matchAll(/^\s*var fid\s*=\s*['"]?(\d+)['"]?\s*;/gm)];
  const urls = [...text.matchAll(/^\s*var m3u8_url\s*=\s*("(?:[^"\\\r\n]|\\.)*");/gm)];
  if (ids.length !== 1 || ids[0][1] !== String(file) || urls.length !== 1) return null;
  try {
    const hls = cdn(c, JSON.parse(urls[0][1]));
    return hls && new URL(hls).pathname.endsWith('.m3u8') ? hls : null;
  } catch {
    return null;
  }
}

export async function titleHls(c: Config, viewer: Tokens, share: Mapping, media: Media, recording?: () => void) {
  if (viewer.refresh === null) {
    let cam = false;
    const hls = await webHls(c, viewer.access, share, media, () => { cam = true; }).catch((error: unknown) => {
      if (error instanceof FebboxError && error.status === 502) return null;
      throw error;
    });
    if (hls && cam) recording?.();
    if (hls) return hls;
  }
  const file = await select(viewer.access, share, media, recording);
  return (await play(c, viewer.access, file)).hls;
}
