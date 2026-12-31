import { defineNitroPlugin } from '#imports';
import { setupMetrics } from '../utils/metrics';
import { scopedLogger } from '../utils/logger';

const log = scopedLogger('metrics-plugin');

export default defineNitroPlugin(async () => {
  try {
    await setupMetrics();
  } catch (error) {
    log.error('Failed to initialize metrics at startup', {
      error: error instanceof Error ? error.message : String(error),
    });
  }
});
