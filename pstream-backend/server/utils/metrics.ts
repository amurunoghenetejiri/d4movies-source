import { Counter, Histogram, register } from 'prom-client';

function counter(name: string, help: string, labelNames: string[]): Counter<string> {
  return (register.getSingleMetric(name) as Counter<string> | undefined) ?? new Counter({ name, help, labelNames });
}

const sources = counter('sources', 'source attempts by outcome', ['status']);
const captchas = counter('captchas', 'captchas completed', ['success', 'kind']);
const content = counter('content', 'stream requests by outcome', ['status']);
const latency =
  (register.getSingleMetric('latency') as Histogram<string> | undefined) ??
  new Histogram({
    name: 'latency',
    help: 'request duration in seconds',
    labelNames: ['method', 'route', 'status'],
    buckets: [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
  });

export async function setupMetrics(): Promise<void> {}

export function recordProviderMetrics(items: Array<{ providerId: string; embedId?: string; status: string }>): void {
  for (const item of items) sources.inc({ status: item.status });
}

export function recordContentMetric(_cdn: string, status: string): void {
  content.inc({ status });
}

export function recordCaptchaMetrics(success: boolean, kind: 'register' | 'gate' = 'register'): void {
  captchas.inc({ success: String(success), kind });
}

export function recordHttpRequest(method: string, route: string, status: number, seconds: number): void {
  latency.observe({ method, route, status: String(status) }, seconds);
}

export function cleanMetricsOutput(text: string): string {
  return text;
}
