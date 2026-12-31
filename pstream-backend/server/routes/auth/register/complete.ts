import { sessionView, userView } from '~/utils/views';
import { z } from 'zod';
import { useChallenge } from '~/utils/challenge';
import { useAuth } from '~/utils/auth';
import { uuidv7 } from 'uuidv7';
import { generateRandomNickname } from '~/utils/nickname';

const completeSchema = z.object({
  key: z.string(),
  challenge: z.object({
    code: z.string(),
    signature: z.string(),
  }),
  ns: z.string().optional().default('default'),
  device: z.string().max(500).min(1),
  profile: z.object({
    icon: z.string(),
    primary: z.string(),
    secondary: z.string(),
  }),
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
    'registration',
    'mnemonic'
  );

  const existingUser = await prisma.users.findUnique({
    where: { key: body.key },
  });

  if (existingUser) {
    throw createError({
      statusCode: 409,
      message: 'a user with this public key already exists',
    });
  }

  const userId = uuidv7();
  const now = new Date();
  const nickname = generateRandomNickname();

  const ns = result.data.ns;

  const user = await prisma.users.create({
    data: {
      id: userId,
      ns,
      key: body.key,
      nick: nickname,
      created: now,
      seen: now,
      perms: [],
      profile: result.data.profile,
    },
  });

  const auth = useAuth();
  const userAgent = getRequestHeader(event, 'user-agent');
  const session = await auth.makeSession(user.id, body.device, userAgent);
  const token = auth.makeSessionToken(session);

  return {
    user: userView(user),
    session: sessionView(session),
    token,
  };
});
