import { sessionView } from '~/utils/views';
import { useAuth } from '~/utils/auth';

export default defineEventHandler(async event => {
  const userId = getRouterParam(event, 'id');

  const session = await useAuth().getCurrentSession();

  if (session.user !== userId) {
    throw createError({
      statusCode: 403,
      message: 'cannot access sessions for other users',
    });
  }

  const sessions = await prisma.sessions.findMany({ where: { user: userId } });
  return sessions.map(sessionView);
});
