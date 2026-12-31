import { useAuth } from '~/utils/auth';
import { z } from 'zod';
import { uuidv7 } from 'uuidv7';
import { normaliseMeta } from '~/utils/meta';

const watchHistoryMetaSchema = z
  .object({
    title: z.string(),
    year: z.number().optional(),
    poster: z.string().optional(),
    type: z.enum(['movie', 'show']),
    anime: z.boolean().optional(),
  })
  .transform(normaliseMeta);

const watchHistoryItemSchema = z.object({
  meta: watchHistoryMetaSchema,
  tmdb: z.string(),
  duration: z.number().transform(n => n.toString()),
  watched: z.number().transform(n => n.toString()),
  at: z.string().datetime({ offset: true }),
  done: z.boolean().optional().default(false),
  sid: z.string().optional(),
  eid: z.string().optional(),
  season: z.number().optional(),
  episode: z.number().optional(),
});

const minEpoch = 1626134400000;

function defaultAndCoerceDateTime(dateTime: string | undefined) {
  const epoch = dateTime ? new Date(dateTime).getTime() : Date.now();
  const clampedEpoch = Math.max(minEpoch, Math.min(epoch, Date.now()));
  return new Date(clampedEpoch);
}

export default defineEventHandler(async event => {
  const userId = event.context.params?.id;
  const tmdbId = event.context.params?.tmdbid;
  const method = event.method;

  const session = await useAuth().getCurrentSession();
  if (!session) {
    throw createError({
      statusCode: 401,
      message: 'session not found or expired',
    });
  }

  if (session.user !== userId) {
    throw createError({
      statusCode: 403,
      message: 'cannot access other user information',
    });
  }

  if (method === 'PUT') {
    const bodySchema = z.union([watchHistoryItemSchema, z.array(watchHistoryItemSchema).max(1000)]);
    const parsed = await readValidatedBody(event, bodySchema.parse);
    const isBatch = Array.isArray(parsed);
    const items = isBatch ? parsed : [parsed];

    try {
      const upsertPromises = items.map(validatedBody => {
        const itemTmdbId = isBatch ? (validatedBody.tmdb ?? tmdbId) : tmdbId;
        const watchedAt = defaultAndCoerceDateTime(validatedBody.at);
        const now = new Date();

        const normSeasonId = validatedBody.sid || '\n';
        const normEpisodeId = validatedBody.eid || '\n';

        const data = {
          duration: parseFloat(validatedBody.duration),
          watched: parseFloat(validatedBody.watched),
          at: watchedAt,
          done: validatedBody.done,
          meta: validatedBody.meta,
          updated: now,
        };

        return prisma.history.upsert({
          where: {
            tmdb_user_sid_eid: {
              tmdb: itemTmdbId,
              user: userId,
              sid: normSeasonId,
              eid: normEpisodeId,
            },
          },
          update: data,
          create: {
            id: uuidv7(),
            tmdb: itemTmdbId,
            user: userId,
            sid: normSeasonId,
            eid: normEpisodeId,
            sno: validatedBody.season ?? null,
            eno: validatedBody.episode ?? null,
            ...data,
          },
        });
      });

      if (upsertPromises.length === 0) return { success: true, count: 0, items: [] };

      const transactionResults = await prisma.$transaction(upsertPromises);

      const results = transactionResults.map(watchHistoryItem => ({
        success: true,
        id: watchHistoryItem.id,
        tmdb: watchHistoryItem.tmdb,
        user: watchHistoryItem.user,
        sid: watchHistoryItem.sid === '\n' ? null : watchHistoryItem.sid,
        eid: watchHistoryItem.eid === '\n' ? null : watchHistoryItem.eid,
        season: watchHistoryItem.sno,
        episode: watchHistoryItem.eno,
        meta: watchHistoryItem.meta,
        duration: watchHistoryItem.duration,
        watched: watchHistoryItem.watched,
        at: watchHistoryItem.at.toISOString(),
        done: watchHistoryItem.done,
        updated: watchHistoryItem.updated.toISOString(),
      }));

      return results.length === 1
        ? results[0]
        : { success: true, count: results.length, items: results };
    } catch (dbError) {
      console.error('Database error:', dbError);
      throw createError({
        statusCode: 500,
        message: 'failed to save watch history',
      });
    }
  }

  if (method === 'DELETE') {
    const body = await readBody(event).catch(() => ({}));

    const whereClause: any = {
      user: userId,
      tmdb: tmdbId,
    };

    if (body.sid) whereClause.sid = body.sid;
    if (body.eid) whereClause.eid = body.eid;

    const { count } = await prisma.history.deleteMany({
      where: whereClause,
    });

    return {
      success: true,
      count,
      tmdb: tmdbId,
      eid: body.eid,
      sid: body.sid,
    };
  }

  throw createError({
    statusCode: 405,
    message: 'method not allowed',
  });
});
