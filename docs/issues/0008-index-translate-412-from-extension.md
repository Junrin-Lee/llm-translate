# 0008 — The Index-Translate preset fails every request with HTTP 412 when called from the extension

**English** · [简体中文](./0008-index-translate-412-from-extension.zh-CN.md)

- **Reported:** 2026-10-28, by the maintainer after adding the Index-Translate preset and pressing "Test model"
- **Status:** Fixed
- **Verified by:** a Playwright run of the built extension pressing "Test model" against the live gateway (412 before, "Connected · 470ms" after); the unit, e2e and Firefox manifest checks

## Symptom

"Test model" on the preset's `Index-Translate-35B-A3B` card shows `Request failed (412): <!DOCTYPE html>…`, a bilibili error page titled "出错啦!". The maintainer assumed the empty API key was the cause.

## Root cause

The key is not involved: the gateway accepts `Authorization: Bearer EMPTY`, `Bearer` with no token, and no header at all (all 200 from a plain HTTP client). The same POST made from a web page in a real browser, with the browser's full header set, is also 200.

The one thing an extension's background request has that neither of those has is `Origin: chrome-extension://<id>`, which Chrome adds to every cross-origin POST from a service worker. bilibili's gateway rejects that origin with 412. Nothing in the extension can leave that header out of a `fetch`.

## Evidence

| Request | Result |
|---------|--------|
| Plain client, `Bearer EMPTY` / `Bearer` / no header | 200 |
| Browser page on `https://www.youtube.com`, `fetch` POST | 200 (CORS allowed) |
| Extension background, as built | 412, HTML page |
| Extension background with the `Origin` header removed by a declarativeNetRequest rule | 200, "Connected · 470ms" |

## Fix

- `public/rules/index-translate.json`: one static `modifyHeaders` rule that removes `origin` on `xmlhttprequest` requests to `||index-translate.bilibili.com/`.
- `wxt.config.ts`: `declarativeNetRequestWithHostAccess` permission and `declarative_net_request.rule_resources`. The "with host access" variant adds no permission warning beyond the `<all_urls>` access already granted; Firefox's manifest check passes.
- `store-assets/justifications.md`, `store-assets/amo-reviewer-notes.md`, ADR-0008: the rule and why it exists.

The preset's provider still carries no key, and none is needed; the hint under the Base URL says so.

## Lessons

- "412 with an HTML body" from bilibili is its gateway, not the model. Compare the request from three origins (plain client, browser page, extension) before touching anything else.
- A preset that points at a third-party gateway needs a test from inside the built extension, not from the terminal: the terminal cannot send the headers Chrome adds.
