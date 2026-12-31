import type { PlasmoMessaging } from '@plasmohq/messaging';

import type { OpenPageBody } from '~types/protocol';
import type { BaseResponse } from '~types/response';
import { isChrome } from '~utils/extension';

type Request = OpenPageBody;

const handler: PlasmoMessaging.MessageHandler<Request, BaseResponse> = async (req, res) => {
  try {
    if (!req.sender?.tab?.id) throw new Error('No tab ID found in the request.');
    if (!req.body) throw new Error('No body found in the request.');

    const searchParams = new URLSearchParams();
    searchParams.set('redirectUrl', req.body.redirectUrl);
    const url = (chrome || browser).runtime.getURL(`/tabs/${req.body.page}.html?${searchParams.toString()}`);

    if (isChrome()) {
      await chrome.tabs.update(req.sender.tab.id, {
        url,
      });
    } else {
      await browser.tabs.update(req.sender.tab.id, { url });
    }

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
