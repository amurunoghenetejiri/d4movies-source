import { sessionView } from '~/utils/views';
import { useAuth } from '~/utils/auth';
import { z } from 'zod';

const updateSessionSchema = z.object({
  device: z.string().max(500).min(1).optional(),
});

export default defineEventHandler(async event => {
  const sessionId = getRouterParam(event, 'sid');

  const currentSession = await useAuth().getCurrentSession();

  const targetedSession = await prisma.sessions.findUnique({
    where: { id: sessionId },
  });

  if (!targetedSession) {
    if (event.method === 'DELETE') {
      return { id: sessionId };
    }

    throw createError({
      statusCode: 404,
      message: 'session cannot be found',
    });
  }

  if (targetedSession.user !== currentSession.user) {
    throw createError({
      statusCode: 401,
      message:
        event.method === 'DELETE'
          ? 'Cannot delete sessions you do not own'
          : 'Cannot edit sessions other than your own',
    });
  }

  if (event.method === 'PATCH') {
    const validatedBody = await readValidatedBody(event, updateSessionSchema.parse);

    let updatedSession;
    try {
      updatedSession = validatedBody.device
        ? await prisma.sessions.update({
            where: { id: sessionId },
            data: { device: validatedBody.device },
          })
        : targetedSession;
    } catch (err: any) {
      if (err.code === 'P2002') {
        throw createError({
          statusCode: 409,
          message: 'a session with this device name already exists',
        });
      }
      throw err;
    }

    return { ...sessionView(updatedSession), current: updatedSession.id === currentSession.id };
  }

  if (event.method === 'DELETE') {
    await prisma.sessions.delete({
      where: { id: sessionId },
    });

    return { id: sessionId };
  }

  throw createError({
    statusCode: 405,
    message: 'method not allowed',
  });
});
