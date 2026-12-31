# P-Stream Userscript

Does the same job as the
[extension](https://codeberg.org/pee/extension), without installing one. Use
one or the other, not both: two things answering the same message gives
unpredictable results.

## Install

1. Install [Violentmonkey](https://violentmonkey.github.io/) or
   [Tampermonkey](https://www.tampermonkey.net/).
2. Open
   [`p-stream.user.js`](https://codeberg.org/pee/extension/raw/branch/main/userscript/p-stream.user.js)
   and confirm the install prompt.
3. On your P-Stream site, open the userscript manager and choose **Enable P-Stream** for that address. The page reloads. Use the same menu to revoke access.

Your userscript manager keeps it up to date. Safari, Orion and iOS are not
supported.

## Compared to the extension

|                                  | Extension                   | Userscript                                     |
| -------------------------------- | --------------------------- | ---------------------------------------------- |
| Browsers                         | Chromium browsers, Firefox  | Supported browsers with Violentmonkey or Tampermonkey |
| Source requests                  | Yes                         | Yes                                            |
| Headers on the player's requests | Every request               | Playlists and segments, small direct videos    |
| Answers                          | Only the sites you allow    | Only the sites you allow                       |
| Updates                          | Through the browser's store | Through your userscript manager                |

The extension can ask the browser itself to change headers. A userscript
cannot, so it changes them inside the page instead, which covers how nearly
every source plays. A large video loaded directly is left alone rather than
pulled into memory.

## Privacy

The script loads on pages to offer its enable command, but handles requests
only after you approve that exact site address. Only enable sites you trust.
Requests run from your device, so providers can see your public IP.

## License

[GPL-3.0](https://codeberg.org/pee/extension/src/branch/main/LICENSE)
