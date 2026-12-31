import { sessionView, userView } from '~/utils/views';
import { z } from 'zod';
import { useChallenge } from '~/utils/challenge';
import { useAuth } from '~/utils/auth';

const completeSchema = z.object({
  key: z.string(),
  challenge: z.object({
    code: z.string(),
    signature: z.string(),
  }),
  device: z.string().max(500).min(1),
});

export default defineEventHandler(async event => {
  const body = await readBody(event);

  const result = completeSchema.safeParse(body);
  if (!result.success) {
    throw createError({
      statusCode: 400,
      message: 'invalid request body',
    });
  }

  const challenge = useChallenge();
  await challenge.verifyChallengeCode(
    body.challenge.code,
    body.key,
    body.challenge.signature,
    'login',
    'mnemonic'
  );

  const user = await prisma.users.findUnique({
    where: { key: body.key },
  });

  if (!user) {
    throw createError({
      statusCode: 401,
      message: 'user cannot be found',
    });
  }

  await prisma.users.update({
    where: { id: user.id },
    data: { seen: new Date() },
  });

  const auth = useAuth();
  const userAgent = getRequestHeader(event, 'user-agent') || '';
  const session = await auth.makeSession(user.id, body.device, userAgent);
  const token = auth.makeSessionToken(session);

  return {
    user: userView(user),
    session: sessionView(session),
    token,
  };
});
