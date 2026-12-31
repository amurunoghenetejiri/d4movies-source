import { useAuth } from '~/utils/auth';
import { z } from 'zod';

const bookmarkMetaSchema = z.object({
  title: z.string(),
  year: z.number().nullable().optional(),
  poster: z.string().optional(),
  type: z.enum(['movie', 'show']),
});

const bookmarkDataSchema = z.object({
  tmdb: z.string(),
  meta: bookmarkMetaSchema,
  groups: z.union([z.string(), z.array(z.string())]).optional(),
  favs: z.array(z.string()).optional(),
});

export default defineEventHandler(async event => {
  const userId = event.context.params?.id;
  const method = event.method;

  const session = await useAuth().getCurrentSession();

  if (session.user !== userId) {
    throw createError({
      statusCode: 403,
      message: 'cannot access other user information',
    });
  }

  if (method === 'GET') {
    const bookmarks = await prisma.marks.findMany({
      where: { user: userId },
      select: {
        tmdb: true,
        meta: true,
        groups: true,
        favs: true,
        updated: true,
      },
    });

    return bookmarks.map((bookmark: any) => ({
      tmdb: bookmark.tmdb,
      meta: bookmark.meta,
      groups: bookmark.groups,
      favs: bookmark.favs,
      updated: bookmark.updated,
    }));
  }

  if (method === 'PUT') {
    const validatedBody = await readValidatedBody(
      event,
      z.array(bookmarkDataSchema).max(10000).parse
    );

    const now = new Date();
    const upserts = validatedBody.map((item: any) => {
      const normalizedGroup = item.groups
        ? Array.isArray(item.groups)
          ? item.groups
          : [item.groups]
        : [];

      const normalizedFavoriteEpisodes = item.favs || [];

      return prisma.marks.upsert({
        where: {
          tmdb_user: {
            tmdb: item.tmdb,
            user: userId,
          },
        },
        update: {
          meta: item.meta,
          groups: normalizedGroup,
          favs: normalizedFavoriteEpisodes,
          updated: now,
        },
        create: {
          tmdb: item.tmdb,
          user: userId,
          meta: item.meta,
          groups: normalizedGroup,
          favs: normalizedFavoriteEpisodes,
          updated: now,
        },
      });
    });

    if (upserts.length === 0) return [];

    const bookmarks = await prisma.$transaction(upserts);

    return bookmarks.map((bookmark: any) => ({
      tmdb: bookmark.tmdb,
      meta: bookmark.meta,
      groups: bookmark.groups,
      favs: bookmark.favs,
      updated: bookmark.updated,
    }));
  }

  throw createError({
    statusCode: 405,
    message: 'method not allowed',
  });
});
