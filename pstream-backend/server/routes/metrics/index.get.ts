import { register } from 'prom-client';
import { cleanMetricsOutput, setupMetrics } from '../../utils/metrics';

export default defineEventHandler(async event => {
  await setupMetrics();
  event.node.res.setHeader('Content-Type', register.contentType);
  return cleanMetricsOutput(await register.metrics());
});
