import { EventEmitter } from 'node:events';
import { createServer, Server } from 'node:http';
import type { H3Event } from 'h3';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { makeUpstreamSignal } from '@/utils/upstream';

function mockEvent(): {
  event: H3Event;
  res: EventEmitter & { writableFinished: boolean };
} {
  const res = Object.assign(new EventEmitter(), { writableFinished: false });
  return { event: { node: { res } } as unknown as H3Event, res };
}

let hangingServer: Server;
let hangingUrl = '';
let okServer: Server;
let okUrl = '';

beforeAll(async () => {
  hangingServer = createServer(() => {
  });
  okServer = createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('ok');
  });
  await new Promise<void>((r) => hangingServer.listen(0, '127.0.0.1', r));
  await new Promise<void>((r) => okServer.listen(0, '127.0.0.1', r));
  hangingUrl = `http://127.0.0.1:${(hangingServer.address() as { port: number }).port}/`;
  okUrl = `http://127.0.0.1:${(okServer.address() as { port: number }).port}/`;
});

afterAll(async () => {
  await new Promise<void>((r) => hangingServer.close(() => r()));
  await new Promise<void>((r) => okServer.close(() => r()));
});

describe('makeUpstreamSignal', () => {
  it('aborts a hung upstream at the headers timeout and reports timedOut()', async () => {
    const { event } = mockEvent();
    const up = makeUpstreamSignal(event, 300);
    const start = Date.now();
    let threw = false;
    try {
      await fetch(hangingUrl, { signal: up.signal });
    } catch {
      threw = true;
    } finally {
      up.cleanup();
    }
    const elapsed = Date.now() - start;
    expect(threw).toBe(true);
    expect(up.timedOut()).toBe(true);
    expect(up.clientDisconnected()).toBe(false);
    expect(elapsed).toBeLessThan(2000);
  });

  it('does NOT abort a healthy upstream, and headersReceived() disarms the timer', async () => {
    const { event } = mockEvent();
    const up = makeUpstreamSignal(event, 1000);
    const res = await fetch(okUrl, { signal: up.signal });
    up.headersReceived();
    await new Promise((r) => setTimeout(r, 100));
    const body = await res.text();
    up.cleanup();
    expect(body).toBe('ok');
    expect(up.timedOut()).toBe(false);
    expect(up.clientDisconnected()).toBe(false);
  });

  it('aborts the upstream when the client disconnects before we finish', async () => {
    const { event, res } = mockEvent();
    const up = makeUpstreamSignal(event, 30000);
    const fetchPromise = fetch(hangingUrl, { signal: up.signal });
    res.writableFinished = false;
    res.emit('close');
    let threw = false;
    try {
      await fetchPromise;
    } catch {
      threw = true;
    } finally {
      up.cleanup();
    }
    expect(threw).toBe(true);
    expect(up.clientDisconnected()).toBe(true);
    expect(up.timedOut()).toBe(false);
  });

  it('does NOT abort when the connection closes after we have already finished responding', async () => {
    const { event, res } = mockEvent();
    const up = makeUpstreamSignal(event, 30000);
    res.writableFinished = true;
    res.emit('close');
    const response = await fetch(okUrl, { signal: up.signal });
    const body = await response.text();
    up.cleanup();
    expect(body).toBe('ok');
    expect(up.clientDisconnected()).toBe(false);
  });
});
