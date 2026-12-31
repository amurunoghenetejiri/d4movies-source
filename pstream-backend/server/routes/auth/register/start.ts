import { z } from 'zod';
import { useChallenge } from '~/utils/challenge';
import { isCaptchaEnabled, verifyCaptcha } from '~/utils/captcha';

const startSchema = z.object({
  captcha: z.string().optional(),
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

  if (isCaptchaEnabled()) {
    const ip = getRequestIP(event, { xForwardedFor: true });
    if (!(await verifyCaptcha(result.data.captcha, ip))) {
      throw createError({
        statusCode: 400,
        message: 'captcha verification failed',
      });
    }
  }

  const challenge = useChallenge();
  const challengeCode = await challenge.createChallengeCode('registration', 'mnemonic');

  return {
    challenge: challengeCode.code,
  };
});
