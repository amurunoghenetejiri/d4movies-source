import { prisma } from '#imports';
import { scopedLogger } from '~/utils/logger';

const log = scopedLogger('health');

const CACHE_MS = 5000;
const DB_TIMEOUT_MS = 3000;

let cached: { at: number; ok: boolean; error?: string } | null = null;

async function checkDatabase(): Promise<{ ok: boolean; error?: string }> {
  if (cached && Date.now() - cached.at < CACHE_MS) {
    return { ok: cached.ok, error: cached.error };
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      prisma.$queryRaw`SELECT 1`,
      new Promise((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('database timed out')), DB_TIMEOUT_MS);
      }),
    ]);
    cached = { at: Date.now(), ok: true };
  } catch (err) {
    cached = {
      at: Date.now(),
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    clearTimeout(timer);
  }

  return { ok: cached.ok, error: cached.error };
}

export default defineEventHandler(async event => {
  const db = await checkDatabase();

  if (!db.ok) {
    log.error('Database healthcheck failed', {
      evt: 'healthcheck_db_down',
      error: db.error,
    });
    setResponseStatus(event, 503);
    return { status: 'down' };
  }

  return { status: 'ok' };
});
