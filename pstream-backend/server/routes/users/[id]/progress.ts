import { useAuth } from '~/utils/auth';
import { z } from 'zod';
import { uuidv7 } from 'uuidv7';
import { normaliseMeta } from '~/utils/meta';

function progressIsNotStarted(duration: number, watched: number): boolean {
  if (watched < 20) return true;
  return false;
}

function progressIsCompleted(duration: number, watched: number): boolean {
  const timeFromEnd = duration - watched;
  if (timeFromEnd < 60 * 2) return true;
  return false;
}

async function shouldSaveProgress(
  userId: string,
  tmdbId: string,
  validatedBody: any,
  prisma: any
): Promise<boolean> {
  const duration = parseInt(validatedBody.duration);
  const watched = parseInt(validatedBody.watched);

  const isNotStarted = progressIsNotStarted(duration, watched);
  const isCompleted = progressIsCompleted(duration, watched);
  const isAcceptable = !isNotStarted && !isCompleted;

  if (validatedBody.meta.type === 'movie') {
    return isAcceptable;
  }

  if (isAcceptable) return true;

  if (!validatedBody.sid) return false;

  const seasonEpisodes = await prisma.progress.findMany({
    where: {
      user: userId,
      tmdb: tmdbId,
      sid: validatedBody.sid,
      eid: {
        not: validatedBody.eid || null,
      },
    },
  });

  return seasonEpisodes.some((episode: any) => {
    const epDuration = Number(episode.duration);
    const epWatched = Number(episode.watched);
    return (
      !progressIsNotStarted(epDuration, epWatched) && !progressIsCompleted(epDuration, epWatched)
    );
  });
}

const progressMetaSchema = z
  .object({
    title: z.string(),
    year: z.number().optional(),
    poster: z.string().optional(),
    type: z.enum(['movie', 'show']),
    anime: z.boolean().optional(),
  })
  .transform(normaliseMeta);

const progressItemSchema = z.object({
  meta: progressMetaSchema,
  tmdb: z.string(),
  duration: z.number().transform(n => n.toString()),
  watched: z.number().transform(n => n.toString()),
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

  if (method === 'GET') {
    const items = await prisma.progress.findMany({
      where: { user: userId },
      select: {
        id: true,
        tmdb: true,
        eid: true,
        eno: true,
        sid: true,
        sno: true,
        meta: true,
        duration: true,
        watched: true,
        updated: true,
      },
    });

    return items.map(item => ({
      id: item.id,
      tmdb: item.tmdb,
      episode: {
        id: item.eid === '\n' ? null : item.eid || null,
        number: item.eno || null,
      },
      season: {
        id: item.sid === '\n' ? null : item.sid || null,
        number: item.sno || null,
      },
      meta: item.meta,
      duration: item.duration.toString(),
      watched: item.watched.toString(),
      updated: item.updated.toISOString(),
    }));
  }

  if (method === 'DELETE' && event.path.endsWith('/progress/cleanup')) {
    const allItems = await prisma.progress.findMany({
      where: { user: userId },
    });

    const itemsToDelete: string[] = [];

    const itemsByTmdbId: Record<string, any[]> = {};
    for (const item of allItems) {
      if (!itemsByTmdbId[item.tmdb]) {
        itemsByTmdbId[item.tmdb] = [];
      }
      itemsByTmdbId[item.tmdb].push(item);
    }

    for (const items of Object.values(itemsByTmdbId)) {
      const movieItems = items.filter(item => !item.eid || item.eid === '\n');
      const episodeItems = items.filter(item => item.eid && item.eid !== '\n');

      for (const item of movieItems) {
        const duration = Number(item.duration);
        const watched = Number(item.watched);
        const isNotStarted = progressIsNotStarted(duration, watched);
        const isCompleted = progressIsCompleted(duration, watched);

        if (isNotStarted || isCompleted) {
          itemsToDelete.push(item.id);
        }
      }

      const episodesBySeason: Record<string, any[]> = {};
      for (const item of episodeItems) {
        const seasonKey = `${item.sid}`;
        if (!episodesBySeason[seasonKey]) {
          episodesBySeason[seasonKey] = [];
        }
        episodesBySeason[seasonKey].push(item);
      }

      for (const seasonItems of Object.values(episodesBySeason)) {
        const hasAcceptableEpisodes = seasonItems.some((item: any) => {
          const duration = Number(item.duration);
          const watched = Number(item.watched);
          return (
            !progressIsNotStarted(duration, watched) && !progressIsCompleted(duration, watched)
          );
        });

        if (hasAcceptableEpisodes) {
          for (const item of seasonItems) {
            const duration = Number(item.duration);
            const watched = Number(item.watched);
            const isNotStarted = progressIsNotStarted(duration, watched);
            const isCompleted = progressIsCompleted(duration, watched);

            if (isNotStarted || isCompleted) {
              itemsToDelete.push(item.id);
            }
          }
        } else {
          itemsToDelete.push(...seasonItems.map((item: any) => item.id));
        }
      }
    }

    if (itemsToDelete.length > 0) {
      await prisma.progress.deleteMany({
        where: {
          id: { in: itemsToDelete },
          user: userId,
        },
      });
    }

    return {
      count: itemsToDelete.length,
      message: `Cleaned up ${itemsToDelete.length} unwanted progress items`,
    };
  }

  if (
    event.path.includes('/progress/') &&
    !event.path.endsWith('/import') &&
    !event.path.endsWith('/cleanup')
  ) {
    const segments = event.path.split('/');
    const tmdbId = segments[segments.length - 1];

    if (method === 'PUT') {
      const validatedBody = await readValidatedBody(event, progressItemSchema.parse);

      const shouldSave = await shouldSaveProgress(userId, tmdbId, validatedBody, prisma);
      if (!shouldSave) {
        return {
          id: '',
          tmdb: tmdbId,
          user: userId,
          sid: validatedBody.sid,
          eid: validatedBody.eid,
          season: validatedBody.season,
          episode: validatedBody.episode,
          meta: validatedBody.meta,
          duration: parseInt(validatedBody.duration),
          watched: parseInt(validatedBody.watched),
          updated: defaultAndCoerceDateTime(validatedBody.updated),
        };
      }

      const now = defaultAndCoerceDateTime(validatedBody.updated);

      const progressItem = await prisma.progress.upsert({
        where: {
          tmdb_user_sid_eid: {
            tmdb: tmdbId,
            user: userId,
            sid: validatedBody.sid || '\n',
            eid: validatedBody.eid || '\n',
          },
        },
        update: {
          duration: BigInt(validatedBody.duration),
          watched: BigInt(validatedBody.watched),
          meta: validatedBody.meta,
          updated: now,
        },
        create: {
          id: uuidv7(),
          tmdb: tmdbId,
          user: userId,
          sid: validatedBody.sid || '\n',
          eid: validatedBody.eid || '\n',
          sno: validatedBody.season || null,
          eno: validatedBody.episode || null,
          duration: BigInt(validatedBody.duration),
          watched: BigInt(validatedBody.watched),
          meta: validatedBody.meta,
          updated: now,
        },
      });

      return {
        id: progressItem.id,
        tmdb: progressItem.tmdb,
        user: progressItem.user,
        sid: progressItem.sid === '\n' ? null : progressItem.sid,
        eid: progressItem.eid === '\n' ? null : progressItem.eid,
        season: progressItem.sno,
        episode: progressItem.eno,
        meta: progressItem.meta,
        duration: Number(progressItem.duration),
        watched: Number(progressItem.watched),
        updated: progressItem.updated,
      };
    }

    if (method === 'DELETE') {
      const body = await readBody(event).catch(() => ({}));

      const whereClause: any = {
        user: userId,
        tmdb: tmdbId,
      };

      if (body.sid) whereClause.sid = body.sid;
      if (body.eid) whereClause.eid = body.eid;

      const { count } = await prisma.progress.deleteMany({
        where: whereClause,
      });

      return {
        count,
        tmdb: tmdbId,
        eid: body.eid,
        sid: body.sid,
      };
    }
  }

  throw createError({
    statusCode: 405,
    message: 'method not allowed',
  });
});
