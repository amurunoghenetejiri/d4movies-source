import type { PlasmoMessaging } from '@plasmohq/messaging';

import type { BaseRequest } from '~types/request';
import type { BaseResponse } from '~types/response';
import { isChallenge, solveChallenge } from '~utils/challenge';
import { removeDynamicRules, setDynamicRules } from '~utils/declarativeNetRequest';
import { isFirefox } from '~utils/extension';
import { makeFullUrl } from '~utils/fetcher';
import { assertDomainWhitelist, canAccessCookies } from '~utils/storage';

const MAKE_REQUEST_RULE_BASE = 23498;
const MAKE_REQUEST_RULE_SLOTS = 64;
const freeRuleIds = Array.from({ length: MAKE_REQUEST_RULE_SLOTS }, (_, i) => MAKE_REQUEST_RULE_BASE + i);
const ruleWaiters: Array<(id: number) => void> = [];

removeDynamicRules([...freeRuleIds]).catch(() => {});

function takeRuleId(): Promise<number> {
  const id = freeRuleIds.shift();
  if (id !== undefined) return Promise.resolve(id);
  return new Promise((resolve) => {
    ruleWaiters.push(resolve);
  });
}

function releaseRuleId(id: number) {
  const next = ruleWaiters.shift();
  if (next) next(id);
  else freeRuleIds.push(id);
}

export interface Request extends BaseRequest {
  baseUrl?: string;
  headers?: Record<string, string>;
  method?: string;
  query?: Record<string, string>;
  readHeaders?: Record<string, string>;
  url: string;
  body?: any;
  bodyType?: 'string' | 'FormData' | 'URLSearchParams' | 'object';
}

type Response<T> = BaseResponse<{
  response: {
    statusCode: number;
    headers: Record<string, string>;
    finalUrl: string;
    body: T;
  };
}>;

const mapBodyToFetchBody = (body: Request['body'], bodyType: Request['bodyType']): BodyInit => {
  if (bodyType === 'FormData') {
    const formData = new FormData();
    body.forEach(([key, value]: [any, any]) => {
      formData.append(key, value.toString());
    });
    return formData;
  }
  if (bodyType === 'URLSearchParams') {
    return new URLSearchParams(body);
  }
  if (bodyType === 'object') {
    return JSON.stringify(body);
  }
  if (bodyType === 'string') {
    return body;
  }
  return body;
};

const handler: PlasmoMessaging.MessageHandler<Request, Response<any>> = async (req, res) => {
  try {
    if (!req.sender?.tab?.url) throw new Error('No tab URL found in the request.');
    if (!req.body) throw new Error('No request body found in the request.');

    const url = makeFullUrl(req.body.url, req.body);
    await assertDomainWhitelist(req.sender.tab.url);

    const ruleId = await takeRuleId();
    let response: globalThis.Response;
    try {
      await setDynamicRules({
        ruleId,
        targetDomains: [new URL(url).hostname],
        requestHeaders: req.body.headers,
        responseHeaders: {
          ...(canAccessCookies(new URL(url).hostname) && {
            'Access-Control-Allow-Credentials': 'true',
          }),
        },
      });

      const request = req.body;
      const send = () =>
        fetch(url, {
          referrerPolicy: 'no-referrer',
          method: request.method,
          headers: request.headers,
          body: mapBodyToFetchBody(request.body, request.bodyType),
        });
      response = await send();
      const target = new URL(url);
      if (
        (await isChallenge(response, target.hostname, req.sender.tab.url)) &&
        (await solveChallenge(
          (req.body.method ?? 'GET').toUpperCase() === 'GET' ? url : `${target.origin}/`,
          req.sender.tab.windowId,
        ))
      )
        response = await send();
    } finally {
      await removeDynamicRules([ruleId]).catch(() => {});
      releaseRuleId(ruleId);
    }
    const contentType = response.headers.get('content-type');
    const range = Object.entries(req.body.headers ?? {}).find(([k]) => /^range$/i.test(k))?.[1];
    const ignoredProbe = response.status === 200 && /^bytes=0-\d{1,4}$/.test(String(range ?? ''));
    if (ignoredProbe) await response.body?.cancel().catch(() => {});
    const body = ignoredProbe
      ? ''
      : contentType?.includes('application/json')
        ? await response.json()
        : await response.text();

    const final = new URL(response.url);
    const cookies =
      canAccessCookies(final.hostname) && final.origin === new URL(url).origin
        ? await (chrome || browser).cookies.getAll({
            url: response.url,
            ...(isFirefox() && { firstPartyDomain: final.hostname }),
          })
        : null;

    res.send({
      success: true,
      response: {
        statusCode: response.status,
        headers: {
          ...Object.fromEntries([...response.headers.entries()].filter(([key]) => !/^set-cookie2?$/i.test(key))),
          ...(cookies && {
            'Set-Cookie': cookies.map((cookie) => `${cookie.name}=${cookie.value}`).join(', '),
          }),
        },
        body,
        finalUrl: response.url,
      },
    });
  } catch (err) {
    res.send({
      success: false,
      error: err instanceof Error ? err.message : String(err),
    });
  }
};

export default handler;
