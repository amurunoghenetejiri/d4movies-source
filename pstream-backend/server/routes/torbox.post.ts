import { createHash, createHmac, randomBytes } from 'node:crypto';
import {
  defineEventHandler,
  deleteCookie,
  getCookie,
  getHeader,
  sendStream,
  setCookie,
  setResponseHeader,
} from 'h3';
import { useAuth } from '../utils/auth';
import { browserOrigin, config, guestOrigin, seal, unseal } from '../utils/febbox';
import { prisma } from '../utils/prisma';
import { fail, readRequest } from '../utils/tracker';
import {
  poll,
  request,
  resolve,
  resolveTimeout,
  start,
  switchAudio,
  switchSubtitle,
  embeddedText,
  timing,
  validate,
} from '../utils/torbox';
import { delivery, selection, type Selection } from '../utils/delivery';

const cookie = '__Host-torbox';
const age = 90 * 24 * 60 * 60;
const options = { httpOnly: true, secure: true, sameSite: 'strict' as const, path: '/' };
const digest = (handle: string) => createHash('sha256').update(handle).digest('hex');
const pending = new Map<
  string,
  {
    device: string;
    owner: string;
    discover: boolean;
    expires: number;
    interval: number;
    next: number;
  }
>();
type Resolution = {
  url: string | null;
  miss?: string;
  vtt?: string;
  cam?: boolean;
  audio?: Selection['audio'];
  current?: number;
  subtitles?: Selection['subtitles'];
};
const resolving = new Map<string, { result: Promise<Resolution>; viewers: Set<() => boolean> }>();

export default defineEventHandler(async event => {
  setResponseHeader(event, 'Cache-Control', 'no-store');
  const input = request.safeParse(await readRequest(event));
  if (!input.success) throw fail(400);
  const origin = browserOrigin(getHeader(event, 'origin'));
  if (!origin || !guestOrigin(origin)) throw fail(403);
  const session = getHeader(event, 'authorization') ? await useAuth().getCurrentSession() : null;
  const owner = `${origin}:${session?.user ? `user:${session.user}` : 'guest'}`;
  const handle = getCookie(event, cookie) ?? '';
  const c = config();
  if (!c) throw fail(503);
  const guest =
    !session && /^[\w-]{43}$/.test(handle)
      ? await prisma.torbox.findUnique({ where: { id: digest(handle) } })
      : null;
  const rows = session
    ? await prisma.torbox.findMany({
        where: { user: session.user, until: { gt: new Date() } },
        orderBy: { until: 'desc' },
      })
    : guest
      ? [guest]
      : [];
  const connections = rows.flatMap(entry => {
    if (entry.until.getTime() <= Date.now() || entry.user !== (session?.user ?? null)) return [];
    const linked = unseal(c, `torbox:${owner}:${entry.id}`, entry.blob);
    return linked ? [{ entry, linked }] : [];
  });
  const { entry, linked } = connections[0] ?? {};
  const record = entry?.id ?? '';
  const browser = (id: string) =>
    createHmac('sha256', c.key)
      .update(JSON.stringify(['torbox', owner, session?.id, id]))
      .digest('base64url');
  const transport = session && linked ? browser(record) : handle;
  const remove = async () => {
    if (!linked) return;
    await prisma.torbox.deleteMany({ where: { id: { in: connections.map(row => row.entry.id) } } });
  };
  const save = async (key: string, discover: boolean) => {
    const next = randomBytes(32).toString('base64url');
    const id = digest(next);
    const expires = Date.now() + age * 1000;
    const blob = seal(c, `torbox:${owner}:${id}`, { access: key, refresh: 'torbox', expires });
    await prisma.torbox.create({
      data: { id, user: session?.user ?? null, blob, discover, until: new Date(expires) },
    });
    await remove();
    setCookie(event, cookie, session ? browser(id) : next, { ...options, maxAge: age });
  };
  const body = input.data;
  if (linked && transport !== handle && ['status', 'resolve', 'profile'].includes(body.action))
    setCookie(event, cookie, transport, { ...options, maxAge: age });
  if (body.action === 'status')
    return { connected: !!linked, ...(linked && { discover: !!entry?.discover }) };
  if (body.action === 'disconnect') {
    await remove();
    deleteCookie(event, cookie, options);
    return { connected: false };
  }
  if (body.action === 'start') {
    if (linked || pending.size >= 500) throw fail(409);
    const { device, app, code, interval, age: lifetime } = await start(origin);
    const ticket = randomBytes(32).toString('base64url');
    pending.set(ticket, {
      device,
      owner,
      discover: body.discover,
      expires: Date.now() + lifetime * 1000,
      next: Date.now() + interval * 1000,
      interval,
    });
    setTimeout(() => pending.delete(ticket), lifetime * 1000).unref();
    return { connected: false, ticket, app, code, interval, lifetime };
  }
  if (body.action === 'link' || body.action === 'poll') {
    let key: string;
    let discover: boolean;
    if (body.action === 'poll') {
      const pair = pending.get(body.ticket);
      if (!pair || pair.owner !== owner || pair.expires <= Date.now() || linked) throw fail(410);
      if (Date.now() < pair.next) return { connected: false };
      pair.next = Date.now() + pair.interval * 1000;
      const token = await poll(pair.device);
      if (!token) return { connected: false };
      if (!pending.delete(body.ticket) || pair.expires <= Date.now()) throw fail(410);
      key = token;
      discover = pair.discover;
    } else {
      key = body.key;
      discover = !!body.discover;
    }
    await validate(key);
    await save(key, discover);
    return { connected: true };
  }
  if (!linked) throw fail(401);
  if (body.action === 'resolve' && !body.media) throw fail(400);
  if (body.action === 'discover') {
    await prisma.torbox.updateMany({ where: { id: record }, data: { discover: body.discover } });
    return { connected: true, discover: body.discover };
  }
  const unavailable = async (error: { statusCode?: number }) => {
    if (error?.statusCode === 401 || error?.statusCode === 402) await remove();
    throw error;
  };
  if (body.action === 'profile') {
    const { expires, plan, avatar } = await validate(linked.access).catch(unavailable);
    const since = linked.expires ? linked.expires - age * 1000 : null;
    return { connected: true, discover: !!entry?.discover, expires, since, plan, avatar };
  }
  const currentLink = async () => {
    const current = await prisma.torbox.findUnique({
      where: { id: record },
      select: { discover: true, until: true },
    });
    return (
      !!current && current.until.getTime() > Date.now() && current.discover === entry?.discover
    );
  };
  if (entry && entry.until.getTime() < Date.now() + age * 500) {
    await prisma.torbox.updateMany({
      where: { id: record },
      data: { until: new Date(Date.now() + age * 1000) },
    });
    setCookie(event, cookie, transport, { ...options, maxAge: age });
  }
  const binding = digest(transport);
  const id = `${record}:${binding}:${entry?.discover}:${digest(JSON.stringify(body))}`;
  const streaming = getHeader(event, 'accept') === 'application/x-ndjson';
  let emit: ((value: object) => void) | undefined;
  const active = () => !event.node.res.destroyed;
  const shared = resolving.get(id);
  const viewers = shared?.viewers ?? new Set<() => boolean>();
  viewers.add(active);
  const live = async () => [...viewers].some(open => open()) && (await currentLink());
  let run = shared?.result;
  if (!run) {
    if (
      resolving.size >= 128 ||
      [...resolving.keys()].filter(k => k.startsWith(`${record}:`)).length >= 3
    )
      throw fail(429);
    let stage = 'library';
    let failure: string | undefined;
    let progress = 32;
    let recording = false;
    let text: string | null = null;
    let tracks: Selection | undefined;
    const signal = AbortSignal.timeout(resolveTimeout);
    run = validate(linked.access, signal)
      .then(async ({ plan }) => {
        const clock = timing(record, plan);
        if (body.action === 'subtitle') {
          const choice = selection(body.play, record, origin, binding);
          if (
            plan !== 2 ||
            !choice ||
            (body.index !== null && !choice.subtitles?.some(track => track.index === body.index))
          )
            throw fail(404);
          if (body.index === null) return null;
          const url = await switchSubtitle(linked.access, choice, body.index, clock, signal);
          if (!(await live())) return null;
          if (!url && body.extract && !streaming) {
            text = await embeddedText(record, linked.access, choice, body.index, clock, signal);
            return null;
          }
          if (!url) return null;
          return delivery(record, origin, url, false, binding);
        }
        if (body.action === 'audio') {
          const choice = selection(body.play, record, origin, binding);
          if (plan !== 2 || !choice?.audio[body.index]) throw fail(404);
          const url = await switchAudio(linked.access, choice, body.index, clock, signal);
          if (!url || !(await live())) return null;
          tracks = { ...choice, current: body.index };
          return delivery(record, origin, url, false, binding, tracks);
        }
        return resolve(
          linked.access,
          {
            ...body,
            media: body.media!,
            raw: plan !== 2,
            clock,
            tracks: value => {
              tracks = value;
            },
          },
          !!entry?.discover,
          live,
          name => {
            stage = name;
            if (name === 'creation' || name === 'response' || name === 'delivery') failure ??= name;
            const percent: Record<string, number> = {
              library: 40,
              listing: 48,
              cache: 58,
              filename: 66,
              attachment: 72,
              item: 78,
              stream: 84,
              direct: 90,
            };
            if (percent[name] > progress) {
              progress = percent[name];
              emit?.({ progress });
            }
          },
          (url, raw, cam) => {
            recording = !!cam;
            return delivery(record, origin, url, raw, binding, tracks);
          },
          signal
        );
      })
      .then(url =>
        text
          ? { url: null, vtt: text }
          : url
            ? {
                url,
                ...(recording && { cam: true }),
                ...(tracks && {
                  audio: tracks.audio,
                  current: tracks.current,
                  ...(tracks.subtitles?.length && { subtitles: tracks.subtitles }),
                }),
              }
            : { url, miss: failure ?? stage }
      )
      .finally(() => resolving.delete(id));
    resolving.set(id, { result: run, viewers });
  }
  const result = run.catch(unavailable).then(async value => {
    if (!active() || !(await currentLink()) || !active()) throw fail(409);
    return value;
  });
  if (!streaming) return result;
  setResponseHeader(event, 'Content-Type', 'application/x-ndjson');
  setResponseHeader(event, 'Cache-Control', 'no-store');
  setResponseHeader(event, 'X-Accel-Buffering', 'no');
  return sendStream(
    event,
    new ReadableStream({
      start(controller) {
        emit = value => controller.enqueue(Buffer.from(`${JSON.stringify(value)}\n`));
        emit({ progress: 32 });
        result
          .then(
            value => emit?.(value),
            error => {
              emit?.({
                error: [401, 402].includes(error?.statusCode)
                  ? 401
                  : error?.statusCode === 429
                    ? 429
                    : 502,
              });
            }
          )
          .finally(() => {
            if (emit) controller.close();
            emit = undefined;
          });
      },
      cancel() {
        emit = undefined;
      },
    })
  );
});
