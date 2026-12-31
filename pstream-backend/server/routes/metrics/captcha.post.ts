import { z } from 'zod';
import { recordCaptchaMetrics } from '~/utils/metrics';

const body = z.object({
  success: z.boolean(),
  kind: z.enum(['register', 'gate']).optional(),
});

export default defineEventHandler(async event => {
  const parsed = body.safeParse(await readBody(event).catch(() => null));
  if (!parsed.success) throw createError({ statusCode: 400, message: 'Invalid request body' });
  recordCaptchaMetrics(parsed.data.success, parsed.data.kind ?? 'gate');
  return true;
});
