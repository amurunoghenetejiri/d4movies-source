import { useAuth } from '~/utils/auth';
import { z } from 'zod';
import { scopedLogger } from '~/utils/logger';

const log = scopedLogger('user-bookmarks');

const bookmarkMetaSchema = z.object({
  title: z.string(),
  year: z.number().nullable().optional(),
  poster: z.string().optional(),
  type: z.enum(['movie', 'show']),
});

const bookmarkRequestSchema = z.object({
  meta: bookmarkMetaSchema.optional(),
  tmdb: z.string().optional(),
  groups: z.union([z.string(), z.array(z.string()).max(30)]).optional(),
  favs: z.array(z.string()).optional(),
});

export default defineEventHandler(async event => {
  const userId = getRouterParam(event, 'id');
  const tmdbId = getRouterParam(event, 'tmdbid');
  const session = await useAuth().getCurrentSession();

  if (session.user !== userId) {
    throw createError({ statusCode: 403, message: 'cannot access bookmarks for other users' });
  }

  if (event.method === 'POST') {
    try {
      const body = await readBody(event);
      log.info('Creating bookmark', { userId, tmdbId, body });

      const validated = bookmarkRequestSchema.parse(body);
      const meta = bookmarkMetaSchema.parse(validated.meta || body);
      const group = validated.groups
        ? Array.isArray(validated.groups)
          ? validated.groups
          : [validated.groups]
        : [];
      const favorites = validated.favs || [];

      const bookmark = await prisma.marks.upsert({
        where: { tmdb_user: { tmdb: tmdbId, user: session.user } },
        update: { meta, groups: group, favs: favorites, updated: new Date() },
        create: {
          user: session.user,
          tmdb: tmdbId,
          meta,
          groups: group,
          favs: favorites,
          updated: new Date(),
        },
      });

      log.info('Bookmark created successfully', { userId, tmdbId });
      return {
        tmdb: bookmark.tmdb,
        meta: bookmark.meta,
        groups: bookmark.groups,
        favs: bookmark.favs,
        updated: bookmark.updated,
      };
    } catch (error) {
      log.error('Failed to create bookmark', {
        userId,
        tmdbId,
        error: error instanceof Error ? error.message : String(error),
      });
      if (error instanceof z.ZodError)
        throw createError({ statusCode: 400, message: JSON.stringify(error.issues, null, 2) });
      throw error;
    }
  } else if (event.method === 'DELETE') {
    log.info('Deleting bookmark', { userId, tmdbId });
    try {
      await prisma.marks.delete({ where: { tmdb_user: { tmdb: tmdbId, user: session.user } } });
      log.info('Bookmark deleted successfully', { userId, tmdbId });
    } catch (error) {
      log.error('Failed to delete bookmark', {
        userId,
        tmdbId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
    return { success: true, tmdb: tmdbId };
  }

  throw createError({ statusCode: 405, message: 'method not allowed' });
});
