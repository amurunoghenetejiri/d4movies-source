import { sessionView, userView } from '~/utils/views';
import { useAuth } from '~/utils/auth';

export default defineEventHandler(async () => {
  const session = await useAuth().getCurrentSession();

  const user = await prisma.users.findUnique({
    where: { id: session.user },
  });

  if (!user) {
    throw createError({
      statusCode: 404,
      message: 'user not found',
    });
  }

  return {
    user: userView(user),
    session: sessionView(session),
  };
});
