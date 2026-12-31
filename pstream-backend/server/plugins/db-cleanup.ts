import { defineNitroPlugin } from '#imports';
import { prisma } from '../utils/prisma';
import { scopedLogger } from '../utils/logger';

const log = scopedLogger('db-cleanup');

async function runCleanup() {
  try {
    const now = new Date();

    const deletedCodes = await prisma.codes.deleteMany({
      where: {
        expires: {
          lt: now,
        },
      },
    });

    const deletedSessions = await prisma.sessions.deleteMany({
      where: {
        expires: {
          lt: now,
        },
      },
    });

    await prisma.torbox.deleteMany({ where: { until: { lte: now } } });
    if (deletedCodes.count > 0 || deletedSessions.count > 0) {
      log.info('Database maintenance cleaned expired records', {
        expiredCodesPurged: deletedCodes.count,
        expiredSessionsPurged: deletedSessions.count,
      });
    }
  } catch (err) {
    log.warn('Database maintenance cleanup skipped or encountered error', {
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

export default defineNitroPlugin(() => {
  setTimeout(() => {
    runCleanup().catch(() => {});
  }, 5000);

  const interval = setInterval(runCleanup, 30 * 60 * 1000);

  if (process.env.NODE_ENV === 'test') {
    clearInterval(interval);
  }
});
