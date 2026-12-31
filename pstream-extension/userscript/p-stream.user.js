// ==UserScript==
// @name         P-Stream
// @namespace    https://codeberg.org/pee/extension
// @version      2.0.2
// @description  Routes source requests through your own browser, so sources that block servers still work. Userscript alternative to the P-Stream extension.
// @author       P-Stream
// @license      GPL-3.0-only
// @homepageURL  https://codeberg.org/pee/extension
// @supportURL   https://codeberg.org/pee/extension/issues
// @downloadURL  https://codeberg.org/pee/extension/raw/branch/main/userscript/p-stream.user.js
// @updateURL    https://codeberg.org/pee/extension/raw/branch/main/userscript/p-stream.user.js
// @icon         data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAABmJLR0QA/wD/AP+gvaeTAAAEe0lEQVRYhe2WTWxUZRiFn/PNUApUjRiJGgUE+QmJGiXRBIVIJBoXSvwjaFBYSHSh/JhIp6ad3k4Bp4UgEtToRhaCwpIFcSELRNHEn8SFKBGoiBFR0Qr0j3a+44J2LGWg08pOz+beeb/3vOfc9853vxf+69ClKLJpk0e2tjNVYgrmBsMVVhwtk7LpUgi/Y34ncDSO4OtkpVoviYHGJj9kewUwG0iXTTRHkPfgsHHYBpK1nhGCvxkuvxedYdjUNH/YWmD82r8wUHlJ/gMN+fiJYNZwuOW/N2D1ek8oFJiH422ybkDans1oG1IW+8Nh6MdBO5A0+5oQWST7KYtbBiz/UYEmZTL6K5cvvAdaCHQBvwHX98s7DowBqoATQAEYB/RcsAOr13tC7I4vEr0UGOXSVseegeVALnaGxark3RGRz6qqON3a7mPAlQCpgm7t7uZUaiSzCl3s43IqwxmfAArnlW1s9hRirDFaBIwYrENAaxypG/v2tm3lmnla9jv0bnNZmWmTWb9ggQpJ4gqNijlZ1UB70cC6dR7THmOdrJVARRnCRUiqravWmtV53x3xVmB8ibQTgqOGCX2dAU4JIGn27SH6PWDqUIT74deqCk1Mp4mt7W4Bri2T92doaPK9IXrvkMTFLqyllp4BfgTGtZ1hybJl6pI1lO9Cj3L5eBi4sXxxrcxWa2Pfz4Z8YYPQSuDQ9Ema1tLC6C77B2BsGdV+TsveZ6lcA8ey1dqYbPDYVHfcbGscZ88BgMnfHuKx+hptb2zyszbTZbpMnIj0MCVei+En5V7xTOQvSoi1IvZhRgFze2NRUq3t+cCdJQp+XJ8JswfGd+xw6kALD9t+A7j6n3y/KYCGfNwjmNO3IHtroSs8lyQ6DdDYVNhm64kyOuTQowm1tTramPdyE2dB+CYG3k5W6ZeGvO8X/qCYHTQnffaqV233GTg8bXJYvH8/yuW9UGKK7QfKEAdQTHMX8L6Jd4AWgAmRFY1515k4qTgBiE+zq7Q3DVDoYGeo5HtgCpA+0MJNoTJmQEvsiwq2CP403F5sgeN0APft8bO40nhzv/Gjh6gXAAJAkihaWtO7ON72d6AlgzxtW7Tuq5DuOacF4rLe284LU1WdrdGXRQMA7mArcHAQ0T5ErOeTGh3sNrcOWDsNIJectgyqz2a0oS9QNJAk6sHFLgzEbuBzzBHMzoDmZmu0JVnncRG/fa5EOHL2Ic/b2sdtPZrNKNc/eM5pGLt4N1RSC0zuZ3lffSbMG+gol/fNFLwTmNg/rhR7e2+v671+J2tLReCN6oxODaxzXpsamrxY9pZ+oR7j14PDLps2pbjKjvNBTzHgtBR8VZcJMwHeessjTp6k4qWX1DZQ46IGbGt1s7fbPH4xYilYWlRfra1D4Zw3lEpyoUNPI3YNSRw+yq5i21A4JQ0AJIk6Y4fm234F6Cmjzs+pHj0p6eJfjRIYfCZc6xkpxZctPQKMKpHyvaQH66p1YKjiZRkoGklclRrJLAdm4Hi1HE5Gsd+d7E4StQ9H/H8A/A26b+D5wEI5jwAAAABJRU5ErkJggg==
// @match        *://*/*
// @grant        GM_xmlhttpRequest
// @grant        GM_registerMenuCommand
// @grant        GM_getValue
// @grant        GM_setValue
// @noframes
// @grant        unsafeWindow
// @run-at       document-start
// @connect      *
// ==/UserScript==
(function () {
  'use strict';

  const VERSION = '2.0.2';

  const site = location.origin;
  if (!/^https?:\/\//.test(site)) return;
  const permission = `allowed:${site}`;
  const enabled = GM_getValue(permission, false) === true;
  GM_registerMenuCommand(`${enabled ? 'Disable' : 'Enable'} P-Stream on ${site}`, () => {
    GM_setValue(permission, !enabled);
    location.reload();
  });
  if (!enabled) return;

  const DEBUG = false;

  const MAX_BUFFERED_BYTES = 32 * 1024 * 1024;

  const pageWindow = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
  const gmXhr =
    typeof GM_xmlhttpRequest === 'function'
      ? GM_xmlhttpRequest
      : typeof GM !== 'undefined' && typeof GM.xmlHttpRequest === 'function'
        ? GM.xmlHttpRequest
        : null;

  const log = DEBUG ? (...a) => console.debug('[p-stream]', ...a) : () => {};
  const warn = (...a) => console.warn('[p-stream]', ...a);

  const DEFAULT_CORS_HEADERS = {
    'access-control-allow-origin': '*',
    'access-control-allow-methods': 'GET, POST, PUT, DELETE, PATCH, OPTIONS',
    'access-control-allow-headers': '*',
  };

  const MODIFIABLE_RESPONSE_HEADERS = [
    'access-control-allow-origin',
    'access-control-allow-methods',
    'access-control-allow-headers',
    'content-security-policy',
    'content-security-policy-report-only',
    'content-disposition',
  ];

  const HOST_BLOCKLIST = new Set(['fsharetv.co', 'lmscript.xyz']);

  const streamRules = new Map();
  const blobUrls = new Map();
  const elementBlobs = new WeakMap();
  const inflight = new Map();

  let patched = false;

  const requestOrigin = (() => {
    try {
      const { origin, href } = pageWindow.location;
      if (origin && origin !== 'null') return origin;
      if (href) return new URL(href).origin;
    } catch {
    }
    return '*';
  })();

  const absolute = (input) => {
    if (!input) return null;
    try {
      return new URL(input, pageWindow.location.href).toString();
    } catch {
      return null;
    }
  };

  const isSameOrigin = (url) => {
    try {
      return new URL(url).origin === requestOrigin;
    } catch {
      return false;
    }
  };

  const makeFullUrl = (url, ops = {}) => {
    let left = ops.baseUrl ?? '';
    let right = url;
    if (left.length > 0 && !left.endsWith('/')) left += '/';
    if (right.startsWith('/')) right = right.slice(1);
    const full = left + right;
    if (!/^https?:\/\//i.test(full)) throw new Error(`Invalid URL: ${full}`);
    const parsed = new URL(full);
    Object.entries(ops.query ?? {}).forEach(([k, v]) => parsed.searchParams.set(k, v));
    return parsed.toString();
  };

  const parseHeaders = (raw) => {
    const headers = {};
    (raw || '')
      .split(/\r?\n/)
      .forEach((line) => {
        const idx = line.indexOf(':');
        if (idx === -1) return;
        const key = line.slice(0, idx).trim().toLowerCase();
        if (/^set-cookie2?$/.test(key)) return;
        const value = line.slice(idx + 1).trim();
        headers[key] = headers[key] ? `${headers[key]}, ${value}` : value;
      });
    return headers;
  };

  const buildResponseHeaders = (raw, ruleHeaders, withCredentials) => {
    const headers = { ...DEFAULT_CORS_HEADERS, ...(ruleHeaders ?? {}), ...parseHeaders(raw) };
    if (withCredentials) {
      headers['access-control-allow-credentials'] = 'true';
      if (!headers['access-control-allow-origin'] || headers['access-control-allow-origin'] === '*') {
        headers['access-control-allow-origin'] = requestOrigin;
      }
    }
    return headers;
  };

  const toBuffer = (response) =>
    response.response instanceof ArrayBuffer
      ? response.response
      : new TextEncoder().encode(response.responseText ?? '').buffer;

  const normalizeBody = (body) => {
    if (body == null) return undefined;
    if (body instanceof URLSearchParams) return body.toString();
    if (typeof body === 'string' || body instanceof FormData || body instanceof Blob) return body;
    if (body instanceof ArrayBuffer || ArrayBuffer.isView(body)) return body;
    if (typeof body === 'object') return JSON.stringify(body);
    return body;
  };

  const mapBodyToPayload = (body, bodyType) => {
    if (body == null) return undefined;
    if (bodyType === 'FormData') {
      const form = new FormData();
      body.forEach(([k, v]) => form.append(k, v));
      return form;
    }
    if (bodyType === 'URLSearchParams') return new URLSearchParams(body);
    if (bodyType === 'object') return JSON.stringify(body);
    return body;
  };

  const gmRequest = ({ probe, ...options }) =>
    new Promise((resolve, reject) => {
      if (!gmXhr) {
        reject(new Error('GM_xmlhttpRequest unavailable'));
        return;
      }
      const handle = gmXhr({
        ...options,
        anonymous: !options.withCredentials,
        ...(probe && {
          onreadystatechange: (res) => {
            if (res.readyState < 2 || res.status !== 200) return;
            handle?.abort?.();
            resolve({ ...res, response: new ArrayBuffer(0), responseText: '' });
          },
        }),
        onload: resolve,
        onerror: reject,
        ontimeout: () => reject(new Error('timeout')),
      });
    });

  const wantsCredentials = (url, mode, flag = false) => {
    if (!url) return false;
    if (flag) return true;
    if (mode === 'omit') return false;
    if (mode === 'include') return true;
    return !mode || mode === 'same-origin' ? isSameOrigin(url) : true;
  };

  const ruleFor = (url) => {
    const target = absolute(url);
    if (!target) return null;
    let host;
    try {
      host = new URL(target).hostname;
    } catch {
      return null;
    }
    if (HOST_BLOCKLIST.has(host)) return null;
    for (const rule of streamRules.values()) {
      if (rule.targetDomains?.some((d) => host === d || host.endsWith(`.${d}`))) return rule;
      if (rule.targetRegex) {
        try {
          if (new RegExp(rule.targetRegex).test(target)) return rule;
        } catch {
        }
      }
    }
    return null;
  };

  const releaseBlob = (element) => {
    const url = elementBlobs.get(element);
    if (!url) return;
    try {
      URL.revokeObjectURL(url);
    } catch {
    }
    blobUrls.delete(url);
    elementBlobs.delete(element);
  };

  const sweepBlobs = () => {
    const live = new Set();
    try {
      pageWindow.document.querySelectorAll('video, audio').forEach((el) => {
        const own = elementBlobs.get(el);
        if (own) live.add(own);
        if (el.src?.startsWith('blob:')) live.add(el.src);
      });
    } catch {
    }
    blobUrls.forEach((_, url) => {
      if (live.has(url)) return;
      try {
        URL.revokeObjectURL(url);
      } catch {
      }
      blobUrls.delete(url);
    });
  };

  const proxyMedia = async (url, element) => {
    const target = absolute(url);
    if (!target) return null;
    if (inflight.has(target)) return inflight.get(target);
    const rule = ruleFor(target);
    if (!rule) return null;

    const expected = element ? element.src || element.getAttribute('src') : null;
    const promise = (async () => {
      try {
        const response = await gmRequest({
          url: target,
          method: 'GET',
          headers: rule.requestHeaders,
          responseType: 'arraybuffer',
          withCredentials: isSameOrigin(url),
        });

        const headers = parseHeaders(response.responseHeaders);
        const type = headers['content-type'] || '';
        if (
          /mpegurl|dash\+xml/i.test(type) ||
          /\.(m3u8|mpd)(\?|$)/i.test(target)
        )
          return null;

        const size = Number(headers['content-length']) || 0;
        if (size > MAX_BUFFERED_BYTES) return null;

        const buffer = toBuffer(response);
        if (buffer.byteLength > MAX_BUFFERED_BYTES) return null;

        if (element) {
          const current = element.src || element.getAttribute('src');
          if (current !== expected && current !== target) return null;
        }

        const blobUrl = URL.createObjectURL(
          new Blob([buffer], { type: type || 'application/octet-stream' }),
        );
        blobUrls.set(blobUrl, true);
        if (element) elementBlobs.set(element, blobUrl);
        return blobUrl;
      } catch (err) {
        log('media proxy failed, using original src', err);
        return null;
      }
    })();

    inflight.set(target, promise);
    try {
      return await promise;
    } finally {
      inflight.delete(target);
    }
  };

  const patchFetch = () => {
    const nativeFetch = pageWindow.fetch.bind(pageWindow);
    pageWindow.fetch = async (input, init = {}) => {
      const target = absolute(typeof input === 'string' ? input : input?.url);
      const rule = target && ruleFor(target);
      if (!rule) return nativeFetch(input, init);

      const initHeaders =
        init.headers instanceof Headers ? Object.fromEntries(init.headers.entries()) : init.headers;
      const withCredentials = wantsCredentials(target, init.credentials);
      try {
        const response = await gmRequest({
          url: target,
          method: init.method || 'GET',
          data: normalizeBody(init.body),
          headers: { ...(rule.requestHeaders ?? {}), ...(initHeaders ?? {}) },
          responseType: 'arraybuffer',
          withCredentials,
        });
        return new Response(toBuffer(response), {
          status: response.status,
          statusText: response.statusText ?? '',
          headers: buildResponseHeaders(response.responseHeaders, rule.responseHeaders, withCredentials),
        });
      } catch (err) {
        log('proxied fetch failed, falling back to native', err);
        return nativeFetch(input, init);
      }
    };
  };

  const patchXhr = () => {
    const NativeXHR = pageWindow.XMLHttpRequest;
    const EVENTS = [
      'readystatechange',
      'load',
      'error',
      'timeout',
      'abort',
      'loadend',
      'progress',
      'loadstart',
    ];

    const emit = (xhr, type, event = new Event(type)) => {
      try {
        xhr[`on${type}`]?.call(xhr, event);
      } catch (err) {
        warn('handler threw', err);
      }
      (xhr._listeners.get(type) || []).forEach((cb) => {
        try {
          cb.call(xhr, event);
        } catch (err) {
          warn('listener threw', err);
        }
      });
    };

    class ProxyXHR {
      static UNSENT = 0;
      static OPENED = 1;
      static HEADERS_RECEIVED = 2;
      static LOADING = 3;
      static DONE = 4;

      constructor() {
        this._native = new NativeXHR();
        this._useNative = true;
        this._listeners = new Map();
        this._headers = {};
        this._responseHeaders = {};
        this._rule = null;
        this._url = '';
        this._method = 'GET';
        this._readyState = 0;
        this._status = 0;
        this._statusText = '';
        this._response = null;
        this._responseText = '';
        this._responseURL = '';
        this._mime = '';
        this._aborted = false;
        this.responseType = '';
        this.withCredentials = false;
        this.timeout = 0;
        this.upload = this._native.upload;
      }

      get readyState() {
        return this._useNative ? this._native.readyState : this._readyState;
      }
      get status() {
        return this._useNative ? this._native.status : this._status;
      }
      get statusText() {
        return this._useNative ? this._native.statusText : this._statusText;
      }
      get response() {
        return this._useNative ? this._native.response : this._response;
      }
      get responseText() {
        return this._useNative ? this._native.responseText : this._responseText;
      }
      get responseURL() {
        return this._useNative ? this._native.responseURL : this._responseURL;
      }

      addEventListener(type, cb) {
        if (!this._listeners.has(type)) this._listeners.set(type, []);
        this._listeners.get(type).push(cb);
        if (this._useNative) this._native.addEventListener(type, cb);
      }

      removeEventListener(type, cb) {
        const list = this._listeners.get(type);
        if (list) {
          const i = list.indexOf(cb);
          if (i !== -1) list.splice(i, 1);
        }
        if (this._useNative) this._native.removeEventListener(type, cb);
      }

      open(method, url, async = true, user, password) {
        this._method = method;
        const target = absolute(url);
        this._url = target ?? url;
        this._rule = target ? ruleFor(target) : null;
        this._useNative = !this._rule;
        if (this._useNative) return this._native.open(method, url, async, user, password);
        this._readyState = ProxyXHR.OPENED;
        emit(this, 'readystatechange');
        return undefined;
      }

      setRequestHeader(name, value) {
        if (this._useNative) return this._native.setRequestHeader(name, value);
        this._headers[name] = value;
        return undefined;
      }

      getResponseHeader(name) {
        if (this._useNative) return this._native.getResponseHeader(name);
        return this._responseHeaders[name?.toLowerCase?.() ?? ''] ?? null;
      }

      getAllResponseHeaders() {
        if (this._useNative) return this._native.getAllResponseHeaders();
        return Object.entries(this._responseHeaders)
          .map(([k, v]) => `${k}: ${v}`)
          .join('\r\n');
      }

      overrideMimeType(mime) {
        if (this._useNative) return this._native.overrideMimeType(mime);
        this._mime = mime;
        return undefined;
      }

      abort() {
        if (this._useNative) return this._native.abort();
        this._aborted = true;
        clearTimeout(this._timeout);
        this._retry?.abort();
        this._readyState = ProxyXHR.UNSENT;
        emit(this, 'abort');
        return undefined;
      }

      _bindNative() {
        if (this._bound) return;
        this._bound = true;
        EVENTS.forEach((type) =>
          this._native.addEventListener(type, (event) => emit(this, type, event)),
        );
      }

      _sendNative(body) {
        this._useNative = true;
        this._native.withCredentials = this.withCredentials;
        this._native.responseType = this.responseType;
        this._native.timeout = this.timeout;
        this._bindNative();
        this._native.send(body);
      }

      _retryNatively(body) {
        const xhr = new NativeXHR();
        this._retry = xhr;
        xhr.open(this._method, this._url, true);
        xhr.withCredentials = this.withCredentials;
        xhr.responseType = this.responseType || 'text';
        xhr.timeout = this.timeout;
        Object.entries(this._headers).forEach(([k, v]) => {
          try {
            xhr.setRequestHeader(k, v);
          } catch {
          }
        });

        const finish = (type) => {
          if (this._aborted) return;
          if (type === 'load') {
            this._responseHeaders = parseHeaders(xhr.getAllResponseHeaders());
            this._responseURL = xhr.responseURL || this._url;
            this._status = xhr.status;
            this._statusText = xhr.statusText;
            this._response = xhr.response;
            this._responseText =
              !xhr.responseType || xhr.responseType === 'text' ? xhr.responseText : '';
            this._readyState = ProxyXHR.HEADERS_RECEIVED;
            emit(this, 'readystatechange');
            this._readyState = ProxyXHR.LOADING;
            emit(this, 'readystatechange');
          } else {
            this._status = 0;
            this._statusText = '';
          }
          this._readyState = ProxyXHR.DONE;
          emit(this, 'readystatechange');
          emit(this, type);
          emit(this, 'loadend');
        };

        xhr.onload = () => finish('load');
        xhr.onerror = () => finish('error');
        xhr.ontimeout = () => finish('timeout');
        xhr.send(body);
      }

      async send(body = null) {
        if (this._useNative) return this._sendNative(body);
        if (!this._rule) this._rule = ruleFor(this._url);
        if (!this._rule) return this._sendNative(body);

        const buffered = this.responseType === 'arraybuffer' || this.responseType === 'blob';
        const withCredentials = wantsCredentials(
          this._url,
          this.withCredentials ? 'include' : undefined,
          this.withCredentials,
        );

        try {
          emit(this, 'loadstart');
          const request = gmRequest({
            url: this._url,
            method: this._method || 'GET',
            data: normalizeBody(body),
            headers: { ...(this._rule.requestHeaders ?? {}), ...this._headers },
            responseType: buffered ? 'arraybuffer' : 'text',
            withCredentials,
          });
          const response = await (this.timeout
            ? Promise.race([
                request,
                new Promise((_, reject) => {
                  this._timeout = setTimeout(() => reject(new Error('timeout')), this.timeout);
                }),
              ])
            : request);

          clearTimeout(this._timeout);
          if (this._aborted) return undefined;
          if (response.status === 0) return this._retryNatively(body);

          this._responseHeaders = buildResponseHeaders(
            response.responseHeaders,
            this._rule.responseHeaders,
            withCredentials,
          );
          this._responseURL = response.finalUrl || this._url;
          this._status = response.status;
          this._statusText = response.statusText ?? '';

          this._readyState = ProxyXHR.HEADERS_RECEIVED;
          emit(this, 'readystatechange');
          this._readyState = ProxyXHR.LOADING;
          emit(this, 'readystatechange');

          const buffer = toBuffer(response);
          if (this.responseType === 'arraybuffer') {
            this._response = buffer;
          } else if (this.responseType === 'blob') {
            this._response = new Blob([buffer], {
              type: this.getResponseHeader('content-type') || this._mime || 'application/octet-stream',
            });
          } else {
            const text = new TextDecoder().decode(buffer);
            this._responseText = text;
            if (this.responseType === 'json') {
              try {
                this._response = JSON.parse(text);
              } catch {
                this._response = null;
              }
            } else {
              this._response = text;
            }
          }

          this._readyState = ProxyXHR.DONE;
          emit(this, 'readystatechange');
          emit(this, 'load');
          emit(this, 'loadend');
        } catch (err) {
          clearTimeout(this._timeout);
          if (this._aborted) return undefined;
          log('GM request threw, retrying natively', err);
          this._retryNatively(body);
        }
        return undefined;
      }
    }

    pageWindow.XMLHttpRequest = ProxyXHR;
  };

  const patchMedia = () => {
    const proto = pageWindow.HTMLMediaElement?.prototype;
    if (!proto) return;

    const descriptor = Object.getOwnPropertyDescriptor(proto, 'src');
    if (descriptor?.set) {
      Object.defineProperty(proto, 'src', {
        ...descriptor,
        set(value) {
          releaseBlob(this);
          const result = descriptor.set.call(this, value);
          if (typeof value === 'string' && !value.startsWith('blob:')) {
            proxyMedia(value, this)
              .then((proxied) => {
                if (proxied && this.src === value) descriptor.set.call(this, proxied);
              })
              .catch(() => {});
          }
          return result;
        },
      });
    }

    const setAttribute = proto.setAttribute;
    proto.setAttribute = function patchedSetAttribute(name, value) {
      if (String(name).toLowerCase() === 'src' && typeof value === 'string') {
        releaseBlob(this);
        proxyMedia(value, this)
          .then((proxied) => {
            if (proxied && this.getAttribute('src') === value)
              setAttribute.call(this, name, proxied);
          })
          .catch(() => {});
      }
      return setAttribute.call(this, name, value);
    };

    const observe = () => {
      const root = pageWindow.document.body || pageWindow.document.documentElement;
      if (!root) {
        setTimeout(observe, 100);
        return;
      }
      new MutationObserver((mutations) => {
        mutations.forEach((mutation) =>
          mutation.removedNodes.forEach((node) => {
            if (node.nodeType !== 1) return;
            if (node instanceof pageWindow.HTMLMediaElement) releaseBlob(node);
            node.querySelectorAll?.('video, audio').forEach(releaseBlob);
          }),
        );
      }).observe(root, { childList: true, subtree: true });
    };

    if (pageWindow.document.readyState === 'loading') {
      pageWindow.document.addEventListener('DOMContentLoaded', observe);
    } else {
      observe();
    }

    pageWindow.addEventListener('pagehide', () => {
      blobUrls.forEach((_, url) => {
        try {
          URL.revokeObjectURL(url);
        } catch {
        }
      });
      blobUrls.clear();
    });
  };

  const patchAll = () => {
    if (patched) return;
    patched = true;
    patchFetch();
    patchXhr();
    patchMedia();
  };

  const handlers = {
    hello: async () => ({
      success: true,
      version: VERSION,
      allowed: true,
      hasPermission: true,
    }),

    makeRequest: async (body) => {
      if (!body) throw new Error('No request body found in the request.');
      const url = makeFullUrl(body.url, body);
      const host = new URL(url).hostname;
      if (HOST_BLOCKLIST.has(host)) throw new Error(`Request blocked: ${host}`);

      const withCredentials = wantsCredentials(url, body.credentials, body.withCredentials);
      const range = Object.entries(body.headers ?? {}).find(([k]) => /^range$/i.test(k))?.[1];
      const response = await gmRequest({
        url,
        method: body.method || 'GET',
        headers: body.headers,
        data: mapBodyToPayload(body.body, body.bodyType),
        responseType: 'arraybuffer',
        withCredentials,
        probe: /^bytes=0-\d{1,4}$/.test(String(range ?? '')),
      });

      const headers = buildResponseHeaders(response.responseHeaders, null, withCredentials);
      const text = new TextDecoder().decode(toBuffer(response));
      let parsed = text;
      if (headers['content-type']?.includes('application/json')) {
        try {
          parsed = JSON.parse(text);
        } catch {
          parsed = text;
        }
      }

      return {
        success: true,
        response: {
          statusCode: response.status,
          headers,
          finalUrl: response.finalUrl || url,
          body: parsed,
        },
      };
    },

    prepareStream: async (body) => {
      if (!body) throw new Error('No request body found in the request.');
      sweepBlobs();
      const responseHeaders = {};
      Object.entries(body.responseHeaders ?? {}).forEach(([k, v]) => {
        const key = k.toLowerCase();
        if (MODIFIABLE_RESPONSE_HEADERS.includes(key)) responseHeaders[key] = v;
      });
      streamRules.set(body.ruleId, { ...body, responseHeaders });
      patchAll();
      return { success: true };
    },

    openPage: async (body) => {
      if (body?.redirectUrl) pageWindow.location.href = body.redirectUrl;
      return { success: true };
    },
  };

  pageWindow.addEventListener('message', async (event) => {
    if (event.source !== pageWindow) return;
    const { name, instanceId, relayed } = event.data ?? {};
    if (relayed || !Object.hasOwn(handlers, name)) return;

    let result;
    try {
      result = await handlers[name](event.data.body);
    } catch (err) {
      result = { success: false, error: err instanceof Error ? err.message : String(err) };
    }
    pageWindow.postMessage({ name, instanceId, body: result, relayed: true }, '/');
  });

  log(`loaded v${VERSION}`);
})();
