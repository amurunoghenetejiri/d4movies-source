import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const source = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), 'p-stream.user.js'),
  'utf8',
);

const listeners = [];
const posted = [];
const requests = [];

const page = {
  location: { origin: 'https://example.com', href: 'https://example.com/watch' },
  document: { readyState: 'complete', addEventListener() {}, querySelectorAll: () => [] },
  addEventListener: (type, cb) => type === 'message' && listeners.push(cb),
  postMessage: (data) => posted.push(data),
  fetch: async () => new Response(''),
  XMLHttpRequest: class {},
  HTMLMediaElement: undefined,
};
page.window = page;

const gm = (options) => {
  requests.push(options);
  options.onload({
    status: 200,
    statusText: 'OK',
    finalUrl: options.url,
    responseHeaders: 'Content-Type: application/json\r\nX-Upstream: yes\r\nSet-Cookie: private',
    response: new TextEncoder().encode(JSON.stringify({ ok: true })).buffer,
    responseText: JSON.stringify({ ok: true }),
  });
};

const load = new Function('location', 'GM_getValue', 'GM_setValue', 'GM_registerMenuCommand', 'unsafeWindow', 'GM_xmlhttpRequest', 'Event', 'MutationObserver', source);
load(page.location, () => false, () => {}, () => {}, page, gm);
assert.equal(listeners.length, 0, 'unapproved sites have no relay');
load(
  page.location,
  (key) => key === 'allowed:https://example.com',
  () => {},
  () => {},
  page,
  gm,
  class {
    constructor(type) {
      this.type = type;
    }
  },
  class {
    observe() {}
  },
);

assert.equal(listeners.length, 1, 'exactly one message listener registered');

async function send(name, body) {
  const before = posted.length;
  await listeners[0]({ source: page, data: { name, instanceId: 'test', body } });
  for (let i = 0; i < 50 && posted.length === before; i += 1)
    await new Promise((r) => setImmediate(r));
  const reply = posted[posted.length - 1];
  assert.ok(reply, `${name} produced a reply`);
  assert.equal(reply.name, name);
  assert.equal(reply.relayed, true, 'reply is marked relayed so it is not re-handled');
  assert.equal(reply.instanceId, 'test', 'instanceId is echoed back');
  return reply.body;
}

const hello = await send('hello');
assert.equal(hello.success, true);
assert.equal(hello.allowed, true);
assert.equal(hello.hasPermission, true);
assert.match(hello.version, /^\d+\.\d+\.\d+$/);

const made = await send('makeRequest', {
  url: '/api/thing',
  baseUrl: 'https://source.example',
  query: { a: '1' },
  headers: { Referer: 'https://source.example/' },
});
assert.equal(made.success, true);
assert.equal(made.response.statusCode, 200);
assert.equal(made.response.headers['set-cookie'], undefined);
assert.equal(requests.at(-1).anonymous, true);
assert.deepEqual(made.response.body, { ok: true }, 'JSON body is parsed, not left as text');
assert.equal(requests.at(-1).url, 'https://source.example/api/thing?a=1');
assert.equal(requests.at(-1).headers.Referer, 'https://source.example/');
assert.equal(
  made.response.headers['access-control-allow-origin'],
  '*',
  'permissive CORS is synthesised for the page',
);

const blocked = await send('makeRequest', { url: 'https://fsharetv.co/x' });
assert.equal(blocked.success, false);
assert.match(blocked.error, /blocked/i);

const prepared = await send('prepareStream', {
  ruleId: 1,
  targetDomains: ['source.example'],
  responseHeaders: {
    'Access-Control-Allow-Origin': '*',
    'Set-Cookie': 'stolen=1',
    'Strict-Transport-Security': 'max-age=0',
  },
});
assert.equal(prepared.success, true);

const bad = await send('prepareStream', undefined);
assert.equal(bad.success, false);
assert.ok(bad.error);

const before = posted.length;
await listeners[0]({ source: page, data: { name: 'notAThing', body: {} } });
assert.equal(posted.length, before, 'unknown message names are ignored');

await listeners[0]({ source: page, data: { name: 'hello', relayed: true } });
assert.equal(posted.length, before, 'already-relayed messages are ignored');

console.log('ok — protocol, url building, CORS synthesis, host blocklist,');
console.log('     header allowlist, error replies and loop guards all hold');
