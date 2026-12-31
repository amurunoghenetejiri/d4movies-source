import { useAuth } from '~/utils/auth';
import { z } from 'zod';
import { uuidv7 } from 'uuidv7';
import { normaliseMeta } from '~/utils/meta';

const progressMetaSchema = z
  .object({
    title: z.string(),
    poster: z.string().optional(),
    type: z.enum(['movie', 'show']),
    year: z.number().nullable().optional(),
    anime: z.boolean().optional(),
  })
  .transform(normaliseMeta);

const progressItemSchema = z.object({
  meta: progressMetaSchema,
  tmdb: z.string(),
  duration: z.number().transform(Math.round),
  watched: z.number().transform(Math.round),
  sid: z.string().optional(),
  eid: z.string().optional(),
  season: z.number().optional(),
  episode: z.number().optional(),
  updated: z.string().datetime({ offset: true }).optional(),
});

const minEpoch = 1626134400000;

const coerceDateTime = (dateTime?: string) => {
  const epoch = dateTime ? new Date(dateTime).getTime() : Date.now();
  return new Date(Math.max(minEpoch, Math.min(epoch, Date.now())));
};

const normalizeIds = (metaType: string, sid?: string, eid?: string) => ({
  sid: metaType === 'movie' ? '\n' : sid || null,
  eid: metaType === 'movie' ? '\n' : eid || null,
});

const formatProgressItem = (item: any) => ({
  id: item.id,
  tmdb: item.tmdb,
  user: item.user,
  sid: item.sid === '\n' ? null : item.sid,
  eid: item.eid === '\n' ? null : item.eid,
  season: item.sno,
  episode: item.eno,
  meta: item.meta,
  duration: Number(item.duration),
  watched: Number(item.watched),
  updated: item.updated,
});

export default defineEventHandler(async event => {
  const { id: userId, tmdbid: tmdbId } = event.context.params!;
  const method = event.method;

  const session = await useAuth().getCurrentSession();
  if (session.user !== userId) {
    throw createError({ statusCode: 403, message: 'unauthorized' });
  }

  if (method === 'PUT') {
    const body = await readBody(event);
    let parsedBody;
    try {
      parsedBody = progressItemSchema.parse(body);
    } catch (error) {
      throw createError({ statusCode: 400, message: error.message });
    }
    const {
      meta,
      tmdb: bodyTmdb,
      duration,
      watched,
      sid,
      eid,
      season,
      episode,
      updated,
    } = parsedBody;

    const now = coerceDateTime(updated);
    const { sid: normSeasonId, eid: normEpisodeId } = normalizeIds(meta.type, sid, eid);

    const data = {
      duration: BigInt(duration),
      watched: BigInt(watched),
      meta,
      updated: now,
    };

    const progressItem = await prisma.progress.upsert({
      where: {
        tmdb_user_sid_eid: { tmdb: bodyTmdb, user: userId, sid: normSeasonId, eid: normEpisodeId },
      },
      update: data,
      create: {
        id: uuidv7(),
        tmdb: bodyTmdb,
        user: userId,
        sid: normSeasonId,
        eid: normEpisodeId,
        sno: season || null,
        eno: episode || null,
        ...data,
      },
    });

    return formatProgressItem(progressItem);
  }

  if (method === 'DELETE') {
    const body = await readBody(event).catch(() => ({}));
    const where: any = { user: userId, tmdb: tmdbId };

    if (body.sid) where.sid = body.sid;
    else if (body.meta?.type === 'movie') where.sid = '\n';

    if (body.eid) where.eid = body.eid;
    else if (body.meta?.type === 'movie') where.eid = '\n';

    const { count } = await prisma.progress.deleteMany({ where });
    return { count, tmdb: tmdbId, eid: body.eid, sid: body.sid };
  }

  throw createError({ statusCode: 405, message: 'method not allowed' });
});
