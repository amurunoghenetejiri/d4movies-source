import type { H3Event } from 'h3';

export function makeUpstreamSignal(event: H3Event, headersTimeoutMs: number) {
  const timeoutController = new AbortController();
  const clientController = new AbortController();
  const timer = setTimeout(() => timeoutController.abort(), headersTimeoutMs);

  const res = event.node?.res;
  res?.once('close', () => {
    if (res && !res.writableFinished) clientController.abort();
  });

  const signal =
    typeof AbortSignal.any === 'function'
      ? AbortSignal.any([timeoutController.signal, clientController.signal])
      : timeoutController.signal;

  return {
    signal,
    headersReceived() {
      clearTimeout(timer);
    },
    clientDisconnected() {
      return clientController.signal.aborted;
    },
    timedOut() {
      return timeoutController.signal.aborted;
    },
    cleanup() {
      clearTimeout(timer);
    },
  };
}

export const UPSTREAM_STATUS_HEADER = 'X-Upstream-Status';

export function corsSafeStatus(status: number): number {
  return status === 502 || status === 504 ? 503 : status;
}

export function upstreamStatusHeaders(
  status: number,
  base: Record<string, string> = {},
): Record<string, string> {
  if (corsSafeStatus(status) === status) return base;
  return { ...base, [UPSTREAM_STATUS_HEADER]: String(status) };
}
