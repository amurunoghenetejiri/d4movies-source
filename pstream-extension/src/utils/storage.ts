import { Storage } from '@plasmohq/storage';
import { useStorage } from '@plasmohq/storage/hook';

import { MODIFIABLE_RESPONSE_HEADERS } from '~types/protocol';
import { makeUrlIntoDomain } from '~utils/domains';

export const modifiableResponseHeaders: readonly string[] = MODIFIABLE_RESPONSE_HEADERS;

const hostsWithCookiesAccess: RegExp[] = [
  /^(?:.*\.)?ee3\.me$/,
  /^(?:.*\.)?rips\.cc$/,
  /^(?:.*\.)?m4ufree\.(?:tv|to|pw)$/,
  /^(?:.*\.)?goojara\.to$/,
  /^(?:.*\.)?levidia\.ch$/,
  /^(?:.*\.)?wootly\.ch$/,
  /^(?:.*\.)?multimovies\.(?:sbs|online|cloud)$/,
];

export function canAccessCookies(host: string): boolean {
  if (hostsWithCookiesAccess.some((regex) => regex.test(host))) return true;
  return false;
}

export const storage = new Storage();

const DOMAINS_KEY = 'domains';

export const sweepStorage = async () => {
  const stray = Object.keys(await storage.getAll()).filter((key) => key !== DOMAINS_KEY);
  await Promise.all(stray.map((key) => storage.remove(key)));
};

const getDomainWhiteList = async () => (await storage.get<string[]>(DOMAINS_KEY)) ?? [];

const domainIsInWhitelist = async (domain: string) => {
  const whitelist = await getDomainWhiteList();
  return whitelist.includes(domain);
};

export function useDomainStorage() {
  return useStorage<string[]>(DOMAINS_KEY, (v) => v ?? []);
}

export const isDomainWhitelisted = async (url: string | undefined) => {
  if (!url) return false;
  const domain = makeUrlIntoDomain(url);
  if (!domain) return false;
  return domainIsInWhitelist(domain);
};

export const assertDomainWhitelist = async (url: string) => {
  const isWhiteListed = await isDomainWhitelisted(url);
  const currentDomain = makeUrlIntoDomain(url);
  if (!isWhiteListed)
    throw new Error(
      `${currentDomain} is not whitelisted. Open the extension and click on the power button to whitelist the site.`,
    );
};
