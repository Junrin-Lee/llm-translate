# LLM Translate

**English** · [简体中文](./README.zh-CN.md)

> Selection, full-page, screenshot & text translation for the browser, powered entirely by **your own**
> OpenAI-compatible or Anthropic-compatible API key (BYOK). No account, no backend, no
> telemetry — all settings stay on your machine.

**Status:** Selection, full-page, screenshot, and text translation are fully working and covered by
E2E tests, with icon assets and the privacy policy in place. It currently runs by loading the unpacked
build in the browser's developer mode; the only remaining release chore is the first
manual submission to the Chrome Web Store / Edge Add-ons / Firefox Add-ons (AMO) — see the
[roadmap](docs/superpowers/plans/2026-07-06-llm-translate-roadmap.md).

## ✨ Features

- **Selection translation** — translate selected text in place via a streaming popup:
  - single words / short phrases → a **dictionary card** (phonetics, part of speech, senses, examples)
  - sentences / paragraphs → a **translation card**
  - copy, retry, switch target language (updates your default target language), drag the popup aside; toggle between dictionary and translation views
- **Full-page translation** — translate the readable body, two display modes:
  - **Bilingual** (default): translations inserted under each original block, original kept
  - **Translation-only**: replaces the original in place, restorable in one click
  - viewport-first lazy loading, follows SPA route changes and dynamic content, retry failed blocks (per-block or all at once), draggable in-page toolbar (progress / cancel / restore / mode toggle)
- **Screenshot translation** — translate the text inside an image via a streaming **translation card**:
  - from the popup or the right-click menu, drag-select a region over a frozen capture of the page; the translation streams in place (drag the card aside if it covers the original)
  - on restricted pages (the built-in PDF viewer, browser-internal pages) it falls back automatically to an extension page, which also accepts pasted / dropped / chosen images
  - requires the routed model to accept image input (errors link to Routing settings); a one-time privacy notice appears on first use
- **Text translation** — type or paste text in the popup and translate it with a streaming result:
  - the target language starts on your default and can be switched per use (a finished result re-translates on switch); `Ctrl/⌘ + Enter` to translate; pasted text translates right away, and typed text translates on its own 2 seconds after you stop typing; copy, retry
  - shares the selection pipeline: same routed model, same "Selection translation" prompt, same cache
- **Video subtitle translation** — translate the subtitles a video already has, overlaid on the player:
  - works on YouTube, bilibili, and any page with a `<video><track>`; a switch floats over the player whenever the subtitle track is not already in your target language, off by default, remembered per site
  - bilingual (translation under the original cue) or translation-only, its own setting switchable beside the player; translates a rolling window ahead of the playhead, so stopping halfway spends only what you watched; each cue is cached, so scrubbing back is free
  - no speech recognition: a video without a subtitle track has nothing to translate

<details>
<summary><b>More, for power users</b> — providers, routing, dual protocol, triggers, customization, cache (click to expand)</summary>

- **Providers, models and routing** — save connections (protocol / Base URL / key) separately from models (a model name on one connection, plus optional params), so swapping models on one gateway never means retyping the endpoint; set a global default and optionally override the model per feature (selection, page, screenshot, video subtitles); a one-click preset fills in bilibili's free Index-Translate public API
- **Dual protocol** — OpenAI-compatible (`/chat/completions`) and Anthropic-compatible (`/v1/messages`), hand-rolled lightweight client, no vendor SDK
- **Flexible triggers** — selection icon / instant / shortcut-only; page translation via the popup, keyboard shortcut, right-click menu, or an auto-translate site list
- **Customizable** — override the prompt templates (dictionary, selection, search, page, screenshot, video subtitles) and reset to default; UI language (Automatic / English / 中文); per-site disable list; JSON settings import/export (keys stripped by default)
- **Local cache** — content-keyed, LRU-evicted; re-translating a page after refresh is instant. View usage and clear it from settings.

</details>

## 🚀 Quick start

### 1. Install the extension

- **Chrome / Edge** (and Chromium browsers like Brave, Arc) — grab the latest `…-chrome.zip` or `…-edge.zip` from [Releases](https://github.com/Junrin-Lee/llm-translate/releases), unzip it into a folder you'll keep, then open `chrome://extensions`, turn on **Developer mode**, and click **Load unpacked** to select that folder.
- **Firefox** — coming to Firefox Add-ons (AMO) soon for one-click install; to try it now, load it temporarily per [Install on Firefox](docs/INSTALL.md#install-on-firefox).

For screenshots, updating, and troubleshooting (e.g. "loaded it but there's no toolbar icon"), see the full [install guide](docs/INSTALL.md).

### 2. Configure a provider and a model

A provider is one endpoint plus one key. A model picks a model name on a provider, so several models can share one provider without you retyping anything.

1. Click the extension icon → **Open settings**, go to **Providers**
2. **Add provider** and fill in:
   - **Protocol**: OpenAI-compatible or Anthropic-compatible
   - **Base URL**: e.g. `https://api.openai.com/v1`, `https://api.anthropic.com`, or your compatible gateway
   - **API key**: your own key (stored only on this device)
3. Click **Test connection** to verify the endpoint and key
4. Go to **Models**, click **Add model**, pick the provider, then type the model name or click "Fetch models" to choose from the list. **Test model** sends one tiny request through it.
5. The first model becomes the global default; with several, assign per-feature models under **Routing**. Adding another model on the same provider only takes step 4.

### 3. Translate

- **Selection**: select text on any page → click the icon (or press `Ctrl/⌘ + Shift + S`)
- **Page**: click the extension icon → "Translate this page", or press `Ctrl/⌘ + Shift + P`, or use the right-click menu
- **Text**: click the extension icon → "Text translation", type or paste, pick the target language, press `Ctrl/⌘ + Enter`
- **Video subtitles**: open a captioned video on YouTube, bilibili, or any page with a `<track>` → click **Translate subtitles** on the player's top-right corner; it stays on for that site
- **Auto-translate a site**: open the popup and tick **Always translate** for the current site — its pages then translate automatically on load
- Shortcuts can be rebound at `chrome://extensions/shortcuts`

| ![Selection translation: streaming popup with a dictionary / translation card](store-assets/screenshots/01-selection.png) | ![Full-page translation: bilingual mode inserts the translation under each original block](store-assets/screenshots/02-page-bilingual.png) |
| :--: | :--: |
| ![Screenshot translation: drag-select a region over a frozen page capture; the translation streams in a card](store-assets/screenshots/09-screenshot.png) | ![Text translation: type or paste text in the popup, pick a target language, and the translation streams below](store-assets/screenshots/10-text.png) |

<details>
<summary>🎬 <b>Watch the demos</b> (click to expand) — selection · full-page · screenshot</summary>

<br>

**Selection translation**

<video src="https://github.com/Junrin-Lee/llm-translate/raw/master/assets/videos/%E5%88%92%E8%AF%8D%E7%BF%BB%E8%AF%91.mp4" controls muted width="100%"></video>

**Full-page translation**

<video src="https://github.com/Junrin-Lee/llm-translate/raw/master/assets/videos/%E5%85%A8%E6%96%87%E7%BF%BB%E8%AF%91.mp4" controls muted width="100%"></video>

**Screenshot translation**

<video src="https://github.com/Junrin-Lee/llm-translate/raw/master/assets/videos/%E6%88%AA%E5%9B%BE%E7%BF%BB%E8%AF%91.mp4" controls muted width="100%"></video>

</details>

## ⚙️ Settings

The settings page uses a sidebar: **Providers**, **Models**, **Routing**, **Translation**, **Prompts**,
**Backup**, **Cache**. The Translation section covers target language, interface language,
selection trigger, the per-site disable list, and the sites where video subtitle translation stays on.

| ![Providers settings: protocol / Base URL / key](store-assets/screenshots/03-providers.png) | ![Routing: assign a model per feature (selection, page, screenshot)](store-assets/screenshots/04-routing.png) |
| :--: | :--: |
| ![Translation: target language, interface language, selection trigger, per-site disable list](store-assets/screenshots/05-translation.png) | ![Prompts: override the dictionary / selection / full-page / screenshot templates, reset to default](store-assets/screenshots/06-prompts.png) |
| ![Backup: export settings as JSON (keys stripped by default) and import](store-assets/screenshots/07-backup.png) | ![Cache: view selection / page entry counts and clear](store-assets/screenshots/08-cache.png) |

## 🔒 Privacy & security

- All configuration and API keys live in `storage.local` and are **never synced or uploaded** — the only network request goes to the API endpoint **you** configure, carrying the text to translate. See [ADR-0002](docs/adr/0002-local-only-storage.md).
- All LLM network requests are made only from the background service worker; the content script and page context never touch your key.
- Page translations are written to the DOM with `textContent` only (LLM output is treated as untrusted input — XSS-safe); there is no `innerHTML` / `eval` anywhere in the codebase.
- Settings export **strips** API keys by default; keys are included only if you explicitly opt in (with a plain-text warning).

Full policy: [docs/privacy-policy.md](docs/privacy-policy.md).

## 🛠️ Development

> This section is for contributors and anyone building from source. If you just want to use the extension, the [Quick start](#-quick-start) above is all you need.

### Requirements

- Node.js 20 (v20.19+)
- pnpm 9.x — pinned via `packageManager`. If `pnpm` is missing:
  ```sh
  corepack prepare pnpm@9.15.9 --activate
  ```
  (pnpm 10/11 require Node 22+, so stay on pnpm 9 with Node 20.)

### Commands

```sh
pnpm dev          # Chrome: launches a browser with the extension, hot-reloads
pnpm dev:edge     # Edge
pnpm dev:firefox  # Firefox

pnpm build        # production build → .output/chrome-mv3/
pnpm build:edge   # → .output/edge-mv3/

pnpm zip          # store upload package → .output/llm-translate-<version>-chrome.zip
pnpm zip:edge     # → .output/llm-translate-<version>-edge.zip
pnpm zip:firefox  # → .output/llm-translate-<version>-firefox.zip

pnpm verify:firefox  # build Firefox MV3 & assert the generated manifest
pnpm sign:firefox    # build & self-sign an unlisted .xpi (needs .env — see INSTALL Option C)

pnpm test         # vitest unit suite
pnpm e2e          # Playwright end-to-end (loads the built extension)
pnpm e2e:firefox  # Selenium smoke suite against a real Firefox
pnpm typecheck    # tsc --noEmit
pnpm lint         # biome (lint + format check)
pnpm format       # biome autofix

pnpm screenshots  # regenerate the store screenshots in store-assets/
```

> The `.zip` is only for uploading to the store dashboards — you don't drag it into the
> browser. For local install use "Load unpacked" above. Chromium browsers (Edge/Brave/Arc)
> can also install the published Chrome Web Store listing directly.

> Firefox commands require Firefox ≥128 and build Manifest V3, same as Chrome/Edge — see
> [ADR-0005](docs/adr/0005-firefox-mv3-with-permission-onboarding.md). `pnpm e2e:firefox`
> downloads a matching Firefox + geckodriver on first run via Selenium Manager (needs network).

## 📁 Project layout

```
.
├── src/
│   ├── brand.ts              product naming (single source of truth — import BRAND, never hardcode)
│   ├── languages.ts          target-language list
│   ├── permissions.ts        <all_urls> host-access helpers behind Permission Onboarding (Firefox, ADR-0005)
│   ├── i18n/                 in-app en/zh catalogs + t() / useT() (not browser.i18n)
│   ├── llm/                  dual-protocol client: types, sse, base-url, openai, anthropic, http, client
│   ├── storage/              local-only settings, resolve/fallback, import/export: schema, index, import-export
│   ├── prompts/              default templates (dictionary / selection / search / page / screenshot / video) + interpolation
│   ├── segmenter/            full-page DOM segmenter (block-level units)
│   ├── selection/            selection classification + dictionary parsing: classify, dict-result
│   ├── translator/           orchestrate / batch / cache / DOM inject: orchestrator, batch, cache, inject
│   ├── video/                video subtitles: adapter interface, WebVTT / json3 parsers, rolling-window orchestrator, site adapters (track, youtube, bilibili)
│   ├── messaging/            background message protocol + request handler + port client: protocol, handler, port-client
│   ├── ui/
│   │   ├── selection/        selection icon, popup (dictionary / translation cards)
│   │   ├── page/             in-page toolbar, page-translation store / controller
│   │   ├── video/            subtitle overlay + per-site toggle, video store / controller
│   │   └── PermissionBanner  site-access warning banner (popup + settings) for Permission Onboarding
│   └── entrypoints/          background, content, popup/, options/, onboarding/, youtube-hook (WXT entrypoints)
├── tests/                    vitest suites mirroring src/
├── e2e/                      Playwright specs + mock LLM server + fixtures
├── e2e-firefox/              Selenium (vitest) smoke + permission-onboarding suite against a real Firefox
├── scripts/                  tooling: store screenshot capture, Firefox manifest verification
├── store-assets/             listing copy (Chrome + AMO), permission justifications, screenshots
└── docs/                     install guide, CONTEXT glossary, ADRs, privacy policy, roadmap
```

## 🗺️ Roadmap

| Milestone | Scope | Status |
|---|---|---|
| M0 | Scaffold (WXT + React + TS, Biome, CI, four entrypoints) | ✅ |
| M1 | Dual-protocol client + provider management UI | ✅ |
| M2 | Selection translation (icon / popup / dictionary + translation cards / shortcut) | ✅ |
| M3 | Full-page translation (segment / batch / lazy / bilingual & replace / SPA / cache) | ✅ |
| M4 | Settings polish (prompt editor, import/export, cache clearing, in-app i18n) | ✅ |
| M5 | Release (E2E, icons, privacy policy, brand finalized) | 🚧 only store submission left |
| M6 | Firefox / AMO support (MV3 + Permission Onboarding, Selenium smoke) | 🚧 built; AMO submission left |
| M7 | Video subtitle translation (YouTube / bilibili / `<track>`, Index-Translate preset) | ✅ built ([ADR-0008](docs/adr/0008-video-subtitle-translation.md)); store screenshot left |

Full task breakdown in the roadmap ([core](docs/superpowers/plans/2026-07-06-llm-translate-roadmap.md),
[Firefox](docs/superpowers/plans/2026-07-09-firefox-support.md)).
Architectural decisions in [docs/adr/](docs/adr/); glossary in [CONTEXT.md](CONTEXT.md).
