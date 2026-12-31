import { uuidv7 } from 'uuidv7';
import { useAuth } from '~/utils/auth';
import { z } from 'zod';

const groupOrderSchema = z.array(z.string()).max(30);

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
    const groupOrder = await prisma.groups.findUnique({
      where: { user: userId },
    });

    return {
      sort: groupOrder?.sort || [],
    };
  }

  if (method === 'PUT') {
    const validatedGroupOrder = await readValidatedBody(event, groupOrderSchema.parse);

    const groupOrder = await prisma.groups.upsert({
      where: { user: userId },
      update: {
        sort: validatedGroupOrder,
        updated: new Date(),
      },
      create: {
        id: uuidv7(),
        user: userId,
        sort: validatedGroupOrder,
      },
    });

    return {
      sort: groupOrder.sort,
    };
  }

  throw createError({
    statusCode: 405,
    message: 'method not allowed',
  });
});
