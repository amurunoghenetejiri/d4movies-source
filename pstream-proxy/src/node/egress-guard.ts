import dns from 'node:dns';
import net from 'node:net';
import { Agent, buildConnector, setGlobalDispatcher } from 'undici';

import { isPrivateAddress } from '@/utils/ssrf';

function blocked(host: string): Error {
  return Object.assign(
    new Error(`egress to a private address refused (${host})`),
    {
      code: 'EPRIVATEADDR',
    },
  );
}

type LookupCallback = (
  err: NodeJS.ErrnoException | null,
  address: string | dns.LookupAddress[],
  family?: number,
) => void;

const DNS_TTL_MS = 60_000;
const DNS_MAX = 2000;
const dnsCache = new Map<string, { at: number; list: dns.LookupAddress[] }>();

function answer(
  list: dns.LookupAddress[],
  options: dns.LookupOptions,
  callback: LookupCallback,
) {
  const family =
    options.family === 4 || options.family === 6 ? options.family : 0;
  const pick = family ? list.filter((a) => a.family === family) : list;
  if (!pick.length)
    return callback(
      Object.assign(new Error('no address of that family'), {
        code: 'ENOTFOUND',
      }),
      [],
    );
  if (options.all) return callback(null, pick);
  return callback(null, pick[0].address, pick[0].family);
}

export function guardedLookup(
  hostname: string,
  options: dns.LookupOptions,
  callback: LookupCallback,
): void {
  const hit = dnsCache.get(hostname);
  if (hit && Date.now() - hit.at < DNS_TTL_MS)
    return answer(hit.list, options, callback);
  dns.lookup(hostname, { all: true }, (err, addresses) => {
    if (err) return callback(err, []);
    const list = addresses as dns.LookupAddress[];
    if (!list.length)
      return callback(
        Object.assign(new Error(`no address for ${hostname}`), {
          code: 'ENOTFOUND',
        }),
        [],
      );
    if (list.some((a) => isPrivateAddress(a.address)))
      return callback(blocked(hostname), []);
    dnsCache.set(hostname, { at: Date.now(), list });
    if (dnsCache.size > DNS_MAX)
      dnsCache.delete(dnsCache.keys().next().value as string);
    return answer(list, options, callback);
  });
}

const baseConnect = buildConnector({
  lookup: guardedLookup as never,
  timeout: 8_000,
});

export const guardedConnect: buildConnector.connector = (opts, callback) => {
  const host = opts.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host) && isPrivateAddress(host)) {
    callback(blocked(host), null);
    return;
  }
  baseConnect(opts, callback);
};

export default defineNitroPlugin(() => {
  setGlobalDispatcher(
    new Agent({
      connect: guardedConnect,
      keepAliveTimeout: 30_000,
      keepAliveMaxTimeout: 120_000,
    }),
  );
});
