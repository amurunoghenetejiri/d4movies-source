import { z } from 'zod';
import { recordProviderMetrics } from '~/utils/metrics';

const item = z.object({
  status: z.enum(['success', 'notfound', 'failed']),
  source: z.string().max(40),
  embed: z.string().max(40).optional(),
});

const body = z.object({ items: z.array(item).min(1).max(10) });

export default defineEventHandler(async event => {
  const parsed = body.safeParse(await readBody(event).catch(() => null));
  if (!parsed.success) throw createError({ statusCode: 400, message: 'Invalid request body' });
  recordProviderMetrics(parsed.data.items.map(({ source, embed, status }) => ({ providerId: source, embedId: embed, status })));
  return { success: true };
});
