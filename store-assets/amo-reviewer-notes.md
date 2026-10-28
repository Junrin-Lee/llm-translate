# AMO reviewer notes (paste into "Notes to Reviewer")

Build environment: Node >= 20.19, pnpm 9.15.9 (pinned via package.json packageManager).

Reproduce the submitted xpi from the sources zip:

    pnpm install --frozen-lockfile
    pnpm zip:firefox
    # output: .output/llm-translate-<version>-firefox.zip

This repo is pnpm-only. `pnpm-lock.yaml` is the single authoritative lockfile;
please ignore any stray `package-lock.json` and do not run `npm install`.

The extension has no backend and no bundled remote code. All translation traffic
goes directly from the extension to the LLM endpoint the user configures
(OpenAI- or Anthropic-compatible). `<all_urls>` host permission: the content
script provides selection/page translation on any site, and the background
fetches the user-configured endpoint (see docs/adr/0001 in the sources zip).
`activeTab` permission: Screenshot Translation captures the current tab via
`captureVisibleTab` only when the user explicitly triggers it, which also keeps
that feature working after the optional `<all_urls>` access is revoked (ADR-0006).
`web_accessible_resources` lists one bundled script, `youtube-hook.js`, exposed
to youtube.com only: Video Subtitle Translation injects it into the page's own
JavaScript world to read the caption track list and the signed captions URL the
YouTube player requests, which the content script cannot see otherwise. It
reports those two values back over `postMessage` and makes no requests itself.
The content script's only network requests are same-site, key-less fetches of
subtitle files for that feature (ADR-0008).
`declarativeNetRequestWithHostAccess` carries one static rule
(`rules/index-translate.json`) that strips the `Origin` header on requests to
`index-translate.bilibili.com` only: that public API's gateway rejects the
`moz-extension://` / `chrome-extension://` origin with HTTP 412. Nothing else
is matched or modified.
