import type { PlasmoMessaging } from '@plasmohq/messaging';

import type { PrepareStreamBody } from '~types/protocol';
import type { BaseResponse } from '~types/response';
import { removeDynamicRules, setDynamicRules } from '~utils/declarativeNetRequest';
import { assertDomainWhitelist, modifiableResponseHeaders } from '~utils/storage';

type Request = PrepareStreamBody;

const streamRule = (tab: number, slot: number) => 30000 + tab * 3 + slot;
chrome.tabs.onRemoved.addListener((tab) => {
  removeDynamicRules([1, 2, 3].map((slot) => streamRule(tab, slot))).catch(() => {});
});

const handler: PlasmoMessaging.MessageHandler<Request, BaseResponse> = async (req, res) => {
  try {
    if (!req.sender?.tab?.url) throw new Error('No tab URL found in the request.');
    if (!req.body) throw new Error('No request body found in the request.');

    req.body.responseHeaders = Object.keys(req.body.responseHeaders ?? {})
      .filter((key) => modifiableResponseHeaders.includes(key.toLowerCase()))
      .reduce(
        (obj, key) => {
          obj[key] = (req.body?.responseHeaders ?? {})[key];
          return obj;
        },
        {} as Record<string, string>,
      );

    await assertDomainWhitelist(req.sender.tab.url);
    const tabId = req.sender.tab.id;
    if (tabId === undefined || tabId < 0 || ![1, 2, 3].includes(req.body.ruleId))
      throw new Error('Invalid stream rule.');
    await setDynamicRules(
      { ...req.body, ruleId: streamRule(tabId, req.body.ruleId) },
      new URL(req.sender.tab.url).hostname,
      tabId,
    );
    res.send({
      success: true,
    });
  } catch (err) {
    res.send({
      success: false,
      error: err instanceof Error ? err.message : String(err),
    });
  }
};

export default handler;
