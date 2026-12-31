import { useAuth } from '~/utils/auth';
import { z } from 'zod';
import { uuidv7 } from 'uuidv7';
import { scopedLogger } from '~/utils/logger';
import pLimit from 'p-limit';
import { normaliseMeta } from '~/utils/meta';

const log = scopedLogger('progress-import');

const progressMetaSchema = z
  .object({
    title: z.string(),
    type: z.enum(['movie', 'show']),
    year: z.number().optional(),
    poster: z.string().optional(),
    anime: z.boolean().optional(),
  })
  .transform(normaliseMeta);

const progressItemSchema = z.object({
  meta: progressMetaSchema,
  tmdb: z.string().transform(val => val || uuidv7()),
  duration: z
    .number()
    .min(0)
    .transform(n => Math.round(n)),
  watched: z
    .number()
    .min(0)
    .transform(n => Math.round(n)),
  sid: z.string().optional(),
  eid: z.string().optional(),
  season: z.number().optional(),
  episode: z.number().optional(),
  updated: z.string().datetime({ offset: true }).optional(),
});

const minEpoch = 1626134400000;

function defaultAndCoerceDateTime(dateTime: string | undefined) {
  const epoch = dateTime ? new Date(dateTime).getTime() : Date.now();
  const clampedEpoch = Math.max(minEpoch, Math.min(epoch, Date.now()));
  return new Date(clampedEpoch);
}

export default defineEventHandler(async event => {
  const userId = event.context.params?.id;

  const session = await useAuth().getCurrentSession();

  if (session.user !== userId) {
    throw createError({
      statusCode: 403,
      message: 'cannot modify user other than yourself',
    });
  }

  const user = await prisma.users.findUnique({
    where: { id: userId },
    select: { id: true },
  });

  if (!user) {
    throw createError({
      statusCode: 404,
      message: 'user not found',
    });
  }

  if (event.method !== 'PUT') {
    throw createError({
      statusCode: 405,
      message: 'method not allowed',
    });
  }

  try {
    const body = await readBody(event);
    const validatedBody = z.array(progressItemSchema).max(5000).parse(body);

    const existingItems = await prisma.progress.findMany({
      where: { user: userId },
    });

    const newItems = [...validatedBody];
    const itemsToUpsert = [];

    for (const existingItem of existingItems) {
      const newItemIndex = newItems.findIndex(
        item =>
          item.tmdb === existingItem.tmdb &&
          item.sid === (existingItem.sid === '\n' ? null : existingItem.sid) &&
          item.eid === (existingItem.eid === '\n' ? null : existingItem.eid)
      );

      if (newItemIndex > -1) {
        const newItem = newItems[newItemIndex];

        if (Number(existingItem.watched) < newItem.watched) {
          const isMovie = newItem.meta.type === 'movie';
          itemsToUpsert.push({
            id: existingItem.id,
            tmdb: existingItem.tmdb,
            user: existingItem.user,
            sid: isMovie ? '\n' : existingItem.sid,
            eid: isMovie ? '\n' : existingItem.eid,
            sno: existingItem.sno,
            eno: existingItem.eno,
            duration: BigInt(newItem.duration),
            watched: BigInt(newItem.watched),
            meta: newItem.meta,
            updated: defaultAndCoerceDateTime(newItem.updated),
          });
        }

        newItems.splice(newItemIndex, 1);
      }
    }

    for (const item of newItems) {
      const isMovie = item.meta.type === 'movie';
      itemsToUpsert.push({
        id: uuidv7(),
        tmdb: item.tmdb,
        user: userId,
        sid: isMovie ? '\n' : item.sid || null,
        eid: isMovie ? '\n' : item.eid || null,
        sno: isMovie ? null : item.season,
        eno: isMovie ? null : item.episode,
        duration: BigInt(item.duration),
        watched: BigInt(item.watched),
        meta: item.meta,
        updated: defaultAndCoerceDateTime(item.updated),
      });
    }

    const upsertPromises = itemsToUpsert.map(item =>
      prisma.progress.upsert({
        where: {
          tmdb_user_sid_eid: {
            tmdb: item.tmdb,
            user: item.user,
            sid: item.sid,
            eid: item.eid,
          },
        },
        create: item,
        update: {
          duration: item.duration,
          watched: item.watched,
          meta: item.meta,
          updated: item.updated,
        },
      })
    );

    if (upsertPromises.length === 0) return [];

    try {
      const limit = pLimit(10);
      const transactionResults = await Promise.all(upsertPromises.map(p => limit(() => p)));

      const results = transactionResults.map(result => ({
        id: result.id,
        tmdb: result.tmdb,
        episode: {
          id: result.eid === '\n' ? null : result.eid,
          number: result.eno,
        },
        season: {
          id: result.sid === '\n' ? null : result.sid,
          number: result.sno,
        },
        meta: result.meta,
        duration: result.duration.toString(),
        watched: result.watched.toString(),
        updated: result.updated.toISOString(),
      }));

      return results;
    } catch (error) {
      log.error('Failed to batch upsert progress items', {
        user: userId,
        error: error instanceof Error ? error.message : String(error),
      });
      throw error;
    }
  } catch (error) {
    log.error('Failed to import progress', {
      user: userId,
      error: error instanceof Error ? error.message : String(error),
    });

    if (error instanceof z.ZodError) {
      throw createError({
        statusCode: 400,
        message: 'invalid progress data',
        cause: error.issues,
      });
    }

    throw createError({
      statusCode: 500,
      message: 'failed to import progress',
      cause: error instanceof Error ? error.message : 'Unknown error',
    });
  }
});
