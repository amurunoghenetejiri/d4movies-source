import { z } from 'zod';
import { recordContentMetric } from '~/utils/metrics';

const item = z.object({ cdn: z.string().min(1).max(120), status: z.enum(['success', 'failed']) });
const many = z.object({ items: z.array(item).min(1).max(50) });

export default defineEventHandler(async event => {
  const raw = await readBody(event).catch(() => null);
  const batch = many.safeParse(raw);
  const single = item.safeParse(raw);
  if (!batch.success && !single.success) throw createError({ statusCode: 400, message: 'Invalid request body' });
  const entries = batch.success ? batch.data.items : [single.data];
  for (const entry of entries) recordContentMetric(entry.cdn, entry.status);
  return { success: true };
});
