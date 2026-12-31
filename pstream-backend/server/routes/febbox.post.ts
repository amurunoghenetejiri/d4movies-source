import {
  createError,
  deleteCookie,
  defineEventHandler,
  getCookie,
  getHeader,
  getRequestHost,
  getRequestProtocol,
  setCookie,
  setResponseHeader,
  type H3Event,
} from 'h3';
import type { Prisma } from '../../generated/client';
import { useAuth } from '../utils/auth';
import {
  avatar,
  bandwidth,
  authorize,
  browserOrigin,
  config,
  FebboxError,
  googleFinish,
  googleLogin,
  guestOrigin,
  input,
  pendingState,
  pairingCookie,
  play,
  seal,
  titleHls,
  stateOrigin,
  token,
  unseal,
  validate,
} from '../utils/febbox';
import { prisma } from '../utils/prisma';
import { isOriginAllowed } from '../utils/origin-allowlist';
import { CatalogueBlocked, catalogueOpen, find } from '../utils/showbox';

type Config = NonNullable<ReturnType<typeof config>>;
type Row = {
  blob: string | null;
  state: string | null;
  session: string | null;
  until: Date | null;
};
const options = { maxWait: 2000, timeout: 8000 };
const clear = { state: null, session: null, until: null };
const guestAge = 30 * 24 * 60 * 60;

async function lock(tx: Prisma.TransactionClient, user: string) {
  const rows = await tx.$queryRaw<Row[]>`
    SELECT "blob", "state", "session", "until" FROM "febbox" WHERE "user" = ${user} FOR UPDATE
  `;
  return rows[0];
}

async function action(event: H3Event) {
  if (getHeader(event, 'content-type')?.split(';')[0] !== 'application/json')
    throw new FebboxError(415);
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of event.node.req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    bytes += buf.byteLength;
    if (bytes > 10_240) throw new FebboxError(413);
    chunks.push(buf);
  }
  try {
    return input.parse(JSON.parse(Buffer.concat(chunks).toString()));
  } catch {
    throw new FebboxError(400);
  }
}

async function complete(
  c: Config,
  oauth: NonNullable<Config['oauth']>,
  user: string,
  session: string,
  state: string,
  code: string | null
) {
  const result = await prisma.$transaction(async tx => {
    const row = await lock(tx, user);
    if (
      row?.session !== session ||
      row.state !== state ||
      !row.until ||
      row.until.getTime() <= Date.now()
    ) {
      return new FebboxError(400);
    }
    await tx.febbox.update({ where: { user }, data: clear });
    if (!code) return !!unseal(c, user, row.blob);
    try {
      const tokens = await token(oauth, { code });
      await tx.febbox.update({ where: { user }, data: { blob: seal(c, user, tokens) } });
      return true;
    } catch (error) {
      if (error instanceof FebboxError) return error;
      throw error;
    }
  }, options);
  if (result instanceof FebboxError) throw result;
  return result;
}

async function access(c: Config, user: string, rejected?: string) {
  const usable = (entry: NonNullable<ReturnType<typeof unseal>>) =>
    entry.access !== rejected && (entry.expires === null || entry.expires > Date.now() + 60_000);
  const row = await prisma.febbox.findUnique({ where: { user } });
  const current = unseal(c, user, row?.blob ?? null);
  if (!current) throw new FebboxError(401);
  if (usable(current)) return current;
  const result = await prisma.$transaction(async tx => {
    const locked = await lock(tx, user);
    const tokens = unseal(c, user, locked?.blob ?? null);
    if (!tokens) return null;
    if (usable(tokens)) return tokens;
    if (!tokens.refresh) {
      await tx.febbox.update({ where: { user }, data: { blob: null } });
      return null;
    }
    if (!c.oauth) throw new FebboxError(503);
    try {
      const updated = await token(c.oauth, { refresh: tokens.refresh });
      await tx.febbox.update({ where: { user }, data: { blob: seal(c, user, updated) } });
      return updated;
    } catch (error) {
      if (!(error instanceof FebboxError) || error.status !== 401) throw error;
      await tx.febbox.update({ where: { user }, data: { blob: null } });
      return null;
    }
  }, options);
  if (!result) throw new FebboxError(401);
  return result;
}

export default defineEventHandler(async event => {
  setResponseHeader(event, 'Cache-Control', 'private, no-store');
  try {
    const request = await action(event);
    const c = config();
    const origin = browserOrigin(getHeader(event, 'origin'));
    if (!c || !origin || !isOriginAllowed(origin)) {
      if (request.action === 'status')
        return { available: false, connected: false, connect: false };
      throw new FebboxError(404);
    }
    const backend = `${getRequestProtocol(event)}://${getRequestHost(event)}`;
    const google =
      c.google?.redirect.origin === backend && c.google.origins.has(origin) ? c.google : null;
    if (request.action === 'webstart') {
      if (!google) throw new FebboxError(404);
      const { name, options: opts } = pairingCookie(google);
      const { state: proof } = pendingState(google, origin);
      setCookie(event, name, proof, opts);
      return { url: googleLogin(google), proof };
    }
    const session =
      getHeader(event, 'authorization') === undefined ? null : await useAuth().getCurrentSession();
    const user = session?.user;
    const oauth =
      c.oauth?.redirect.origin === backend && c.oauth.origins.has(origin) ? c.oauth : null;
    const guest = !session && browserOrigin(backend) && guestOrigin(origin);
    const secure = backend.startsWith('https:');
    const cookie = secure ? '__Host-febbox' : 'febbox';
    const cookieOptions = { path: '/', secure, httpOnly: true, sameSite: 'strict' as const };
    const guestKey = `browser:${origin}`;
    const guestToken = () => {
      if (!guest) return null;
      const blob = getCookie(event, cookie);
      if (!blob || blob.length > 3800 || !blob.startsWith('1.')) return null;
      const tokens = unseal(c, guestKey, blob);
      return tokens?.refresh === null && tokens.expires && tokens.expires > Date.now()
        ? tokens
        : null;
    };
    const status = (connected: boolean) => ({
      available: true,
      connected,
      connect: !!google || (!!session && !!oauth),
      ...(google && { web: true }),
    });
    if (!session && !guest) throw new FebboxError(401);
    if (
      request.action === 'status' ||
      request.action === 'avatar' ||
      request.action === 'profile'
    ) {
      const tokens = user
        ? unseal(c, user, (await prisma.febbox.findUnique({ where: { user } }))?.blob ?? null)
        : guestToken();
      if (request.action === 'status') return status(!!tokens);
      const web = tokens?.refresh === null ? tokens.access : null;
      const [image, quota] = await Promise.all([
        web ? avatar(web) : null,
        request.action === 'profile' && web ? bandwidth(web) : null,
      ]);
      return {
        avatar: image,
        ...(request.action === 'profile' && { bandwidth: quota }),
        ...(request.action === 'profile' && !catalogueOpen() && { catalogue: false }),
      };
    }
    if (request.action === 'connect') {
      if (!oauth || !session || !user) throw new FebboxError(404);
      const pending = { ...pendingState(oauth, origin), session: session.id };
      await prisma.febbox.upsert({
        where: { user },
        create: { user, ...pending },
        update: pending,
      });
      return { url: authorize(oauth, pending.state) };
    }
    if (request.action === 'complete') {
      if (!oauth || !session) throw new FebboxError(404);
      if (stateOrigin(oauth, request.state) !== origin) throw new FebboxError(400);
      return status(
        await complete(c, oauth, session.user, session.id, request.state, request.code)
      );
    }
    if (request.action === 'link' || request.action === 'webfinish') {
      let key;
      if (request.action === 'link') key = request.key;
      else {
        if (!google) throw new FebboxError(404);
        const { name, options: opts } = pairingCookie(google);
        key = googleFinish(c, google, origin, getCookie(event, name), request.proof, request.code);
        deleteCookie(event, name, opts);
      }
      if (!user) {
        const blob = seal(c, guestKey, {
          access: key,
          refresh: null,
          expires: Date.now() + guestAge * 1000,
        });
        if (blob.length > 3800) throw new FebboxError(400);
        await validate(key);
        setCookie(event, cookie, blob, { ...cookieOptions, maxAge: guestAge });
        return status(true);
      }
      await validate(key);
      const saved = {
        ...clear,
        blob: seal(c, user, { access: key, refresh: null, expires: null }),
      };
      await prisma.febbox.upsert({ where: { user }, create: { user, ...saved }, update: saved });
      return status(true);
    }
    if (request.action === 'disconnect') {
      if (user) await prisma.febbox.deleteMany({ where: { user } });
      else deleteCookie(event, cookie, cookieOptions);
      return status(false);
    }
    const tokens = user ? await access(c, user) : guestToken();
    if (!tokens) throw new FebboxError(401);
    const mapped =
      'media' in request
        ? await find(request.media).catch((error: unknown) => {
            throw new FebboxError(error instanceof CatalogueBlocked ? 503 : 502);
          })
        : null;
    const run = async (viewer: NonNullable<ReturnType<typeof unseal>>) => {
      if (request.action === 'play') return play(c, viewer.access, request);
      if (!mapped) throw new FebboxError(404);
      if (request.action === 'match') return { available: true };
      let cam = false;
      const hls = await titleHls(c, viewer, mapped, request.media, () => { cam = true; });
      if (!hls) throw new FebboxError(422);
      if (request.action === 'lookup') return { available: true };
      return cam ? { url: hls, cam: true } : { url: hls };
    };
    try {
      return await run(tokens);
    } catch (error) {
      if (!(error instanceof FebboxError) || error.status !== 401) throw error;
      if (!user) {
        deleteCookie(event, cookie, cookieOptions);
        throw error;
      }
      return await run(await access(c, user, tokens.access));
    }
  } catch (error) {
    if (error instanceof FebboxError) {
      throw createError({ statusCode: error.status, message: error.message });
    }
    throw error;
  }
});
