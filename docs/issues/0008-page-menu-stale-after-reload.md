# 0008: Context menu still shows "Restore original" after reload

**English** · [简体中文](./0008-page-menu-stale-after-reload.zh-CN.md)

- **Reported:** 2026-12-03
- **Status:** Fixed

## Symptom

Right-click a page, choose "Translate this page", let it finish, then reload. Right-click again: the LLM Translate submenu still says "Restore original" even though the page is back to the original text. Clicking it translates (the content script toggles on its real state), but the label is wrong.

## Root cause

The context-menu title is global and the background only rewrites it in two places ([src/entrypoints/background.ts](../../src/entrypoints/background.ts)):

1. on a `page-status-changed` message from the content script;
2. on `tabs.onActivated`, where it queries `get-page-status`.

The content script only sends `page-status-changed` when the status **changes** (`setState` in [src/ui/page/store.ts](../../src/ui/page/store.ts) compares against `previousStatus`). After a reload the fresh content script starts as `idle`, so there is nothing to report, and the tab never changes so `onActivated` does not fire. The menu stays on the previous document's `done` state. Any full (non-SPA) navigation has the same problem.

## Fix

The background now listens to `tabs.onUpdated`, only for the active tab of the **focused window** (it compares `tabId` with `tabs.query({ active: true, lastFocusedWindow: true })`). `tab.active` alone is not enough: it only means active within its own window, so a load in a background window would relabel the translated foreground page as "Translate this page":

- `status === 'loading'`: the old document is gone, reset the label to "Translate this page";
- `status === 'complete'`: call `refreshMenusForActiveTab()` to ask the content script for its real state. This covers bfcache restores (the old, translated DOM comes back) and auto-translate sites.

`changeInfo.status` does not need the `tabs` permission, so the manifest is unchanged.

## Verification

- New e2e regression test [e2e/page-menu.spec.ts](../../e2e/page-menu.spec.ts). Chrome has no getter for menu titles and Playwright cannot open the native menu, so the test wraps `contextMenus.update` in the service worker to record the last title written, then runs the real flow: send `translate-page`, wait for the mock LLM translations, assert "Restore original"; reload, assert "Translate this page".
- A second test in the same file covers two windows: after the foreground page is translated, it loads a page in an unfocused window (`windows.create({ focused: false })`) and asserts the menu was never written as "Translate this page".
- The first test fails on the unfixed code; the second fails on a version that only checks `tab.active` (recorded titles `["Translate this page", "Restore original", "Restore original"]`). Both pass with the current fix; the full `pnpm e2e` suite (17 tests) passes.
- `pnpm typecheck`, `biome check`, `vitest run` (286 tests) and `pnpm build` all pass.

## Intentionally left out

Because the menu title is a single global, switching focus between windows (`windows.onFocusChanged`) can briefly show the state of the other window's active tab. Out of scope here; revisit if reported.
