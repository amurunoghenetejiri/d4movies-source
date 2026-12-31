import { isChrome } from '~utils/extension';
import { sweepStorage } from '~utils/storage';

sweepStorage().catch(() => {});

if (isChrome()) {
  chrome.runtime.onStartup.addListener(() => {
    chrome.runtime.reload();
  });
} else {
  browser.runtime.onStartup.addListener(() => {
    browser.runtime.reload();
  });
}
