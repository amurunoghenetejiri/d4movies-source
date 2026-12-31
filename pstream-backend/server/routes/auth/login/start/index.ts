import { z } from 'zod';
import { useChallenge } from '~/utils/challenge';

const startSchema = z.object({
  key: z.string(),
});

export default defineEventHandler(async event => {
  const body = await readBody(event);

  const result = startSchema.safeParse(body);
  if (!result.success) {
    throw createError({
      statusCode: 400,
      message: 'invalid request body',
    });
  }

  const user = await prisma.users.findUnique({
    where: { key: body.key },
    select: { id: true },
  });

  if (!user) {
    throw createError({
      statusCode: 401,
      message: 'user cannot be found',
    });
  }

  const challenge = useChallenge();
  const challengeCode = await challenge.createChallengeCode('login', 'mnemonic');

  return {
    challenge: challengeCode.code,
  };
});
