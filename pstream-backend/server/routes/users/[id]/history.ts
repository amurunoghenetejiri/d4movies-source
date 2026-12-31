import { useAuth } from '~/utils/auth';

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
    const items = await prisma.history.findMany({
      where: { user: userId },
      orderBy: { at: 'desc' },
      select: {
        tmdb: true,
        eid: true,
        eno: true,
        sid: true,
        sno: true,
        meta: true,
        duration: true,
        watched: true,
        at: true,
        done: true,
      },
    });

    return items.map(item => ({
      tmdb: item.tmdb,
      episode: {
        id: item.eid === '\n' ? undefined : item.eid || undefined,
        number: item.eno || undefined,
      },
      season: {
        id: item.sid === '\n' ? undefined : item.sid || undefined,
        number: item.sno || undefined,
      },
      meta: item.meta,
      duration: item.duration.toString(),
      watched: item.watched.toString(),
      at: item.at.toISOString(),
      done: item.done,
    }));
  }

  throw createError({
    statusCode: 405,
    message: 'method not allowed',
  });
});
