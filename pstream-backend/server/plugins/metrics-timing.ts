import { defineNitroPlugin } from '#imports';
import { recordHttpRequest } from '../utils/metrics';
import { scopedLogger } from '../utils/logger';

const log = scopedLogger('metrics-middleware');

const EXCLUDED_PATHS = ['/metrics', '/ping.txt', '/favicon.ico', '/robots.txt', '/sitemap.xml'];

function getRoute(event: any): string {
  return event.context?.matchedRoute?.path ?? 'unmatched';
}

const requestStarts = new WeakMap<object, [number, number]>();

function finishRequest(event: any, statusCodeOverride?: number) {
  const start = requestStarts.get(event);
  if (!start) return;
  requestStarts.delete(event);

  const [seconds, nanoseconds] = process.hrtime(start);
  const duration = seconds + nanoseconds / 1e9;

  const method = event.method;
  const route = getRoute(event);
  const statusCode = statusCodeOverride ?? event.node.res.statusCode ?? 200;

  recordHttpRequest(method, route, statusCode, duration);

  log.debug('Recorded HTTP request metrics', {
    evt: 'http_metrics',
    method,
    route,
    statusCode,
    duration,
  });
}

export default defineNitroPlugin(nitroApp => {
  nitroApp.hooks.hook('request', event => {
    const path = event.path.split('?', 1)[0];
    if (path === '/torbox' || path === '/febbox' || EXCLUDED_PATHS.includes(path)) return;
    requestStarts.set(event, process.hrtime());
  });

  nitroApp.hooks.hook('afterResponse', event => {
    finishRequest(event);
  });

  nitroApp.hooks.hook('error', (error: any, { event }) => {
    if (!event) return;
    const statusCode = error?.statusCode ?? 500;
    finishRequest(event, statusCode);
  });
});
