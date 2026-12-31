# P-Stream Extension

Lets [P-Stream](https://codeberg.org/pee) reach sources that block servers, by
making those requests from your own browser: your address, your headers, your
cookies. This can reach sources that block shared servers; it does not
guarantee that a source has a working video.

## Install

Install the extension from your browser's store:

- **Chrome, Edge, Brave and other Chromium browsers**: [Chrome Web Store](https://chromewebstore.google.com/detail/p-stream-enchanced/geimjiobahmbkmaigaafjnoanebpmlmj)
- **Firefox, desktop and Android**: [Firefox Add-ons](https://addons.mozilla.org/en-US/firefox/addon/p-stream-extension-v1/)

Safari, Orion and iOS are not supported.

Then open P-Stream's setup, or **Settings → Connections**, and allow the site
when asked. Other sites can be allowed with the power button in the extension's
popup.

Rather not install an extension? Use the
[userscript](https://codeberg.org/pee/extension/src/branch/main/userscript), or
the [desktop app](https://codeberg.org/pee/desktop), which has all of this built
in.

## Build

Requires Node.js 22+ and pnpm 10+.

```bash
pnpm install
pnpm build              # Chromium, in build/chrome-mv3-prod
pnpm build:firefox      # Firefox, in build/firefox-mv3-prod
pnpm package            # Chromium .zip
pnpm package:firefox    # Firefox .xpi
```

**Chromium**: open `chrome://extensions`, turn on Developer mode, press
**Load unpacked** and pick `build/chrome-mv3-prod`.

**Firefox**: open `about:debugging#/runtime/this-firefox`, press **Load
Temporary Add-on** and pick `build/firefox-mv3-prod/manifest.json`. Release
versions of Firefox only install signed `.xpi` files.

## Permissions

| Permission              | Why                                                 |
| ----------------------- | --------------------------------------------------- |
| `declarativeNetRequest` | Set the headers a source needs                      |
| `cookies`               | Send cookies to the few hosts that need them        |
| `activeTab`             | Know which tab a message came from                  |
| `storage`               | Remember the sites you allowed                      |
| `<all_urls>`            | Optional, asked for only when you allow a site      |

Only allow sites you trust. Providers can see your public IP and receive the
cookies needed for their requests. The extension has no server of its own.
Use the popup's power button to revoke a site's access.

## License

[GPL-3.0](https://codeberg.org/pee/extension/src/branch/main/LICENSE)
