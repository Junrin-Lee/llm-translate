# 0007 — Video Subtitle Translation on YouTube: no toggle after in-site navigation, stacked cues and a stuck error state after reload, translation-only overlay, cues drawn too high

**English** · [简体中文](./0007-video-subtitles-youtube-smoke.zh-CN.md)

- **Reported:** 2026-10-27, by the maintainer on the first hands-on smoke of the `feat/video-subtitles` branch in a real Chrome, on `https://www.youtube.com/watch?v=8pCccpKjjos`
- **Status:** Fixed (all five); one environment question left open, see "Open"
- **Verified by:** the maintainer on the same video after each fix; the e2e suite (`e2e/video-fixture.spec.ts`, 6 specs); and a Playwright run of the built extension that reaches the watch page through YouTube's own search and reports the toggle state

## Symptom

Five problems surfaced in a row, each visible only once the previous one was out of the way:

| # | Problem |
|---|---------|
| 1 | Opening an English video from YouTube's search results shows no "Translate subtitles" switch. Opening the same URL directly shows it |
| 2 | The overlay showed only the translation, never the original line. The maintainer expected bilingual and did not want the video to depend on the page-translation mode at all |
| 3 | Cues were drawn well above where YouTube draws its own |
| 4 | With the site remembered as on, reloading the page auto-started and then stacked three or four cues on top of each other; switching off and on again fixed it |
| 5 | After the fix for 4, the same reload showed the switch in red with YouTube's native captions still visible, and nothing of ours |

The extension's Errors page also listed `Unsafe attempt to load URL chrome-extension://<id>/youtube-hook.js` and several `content-scripts/content.css` failures from UUID-shaped origins.

## Root cause

**1.** `src/ui/video/store.ts` learned about navigation from the history patch in `src/ui/page/store.ts`, which wraps `history.pushState` in the content script's isolated world. YouTube calls `pushState` from its own world, where that wrapper does not exist, and it keeps the same `<video>` element across watch pages, so the `MutationObserver` that re-probes on new `video`/`track` nodes never fired either. The probe result from the search page ("no video") stuck.

**2.** By design at the time (ADR-0008): the overlay followed `general.pageMode`, and the only control for that setting was the page-translation toolbar. The maintainer's setting was translation-only.

**3.** `.llmt-video` is `position: fixed` with `padding-bottom: 6%`. Percentage padding resolves against the containing block's width, which for a fixed element is the viewport, so on a 2000 px wide window the cues sat 120 px up.

**4.** Auto-start raced the player. `loadTrack()` nudges the CC button so the player requests its captions and the hook can see the signed URL; right after a page load the player ignores that click, the 5 s capture window expired, and the store fell back to the cue-by-cue path. That path gave each cue an end of `start + 6 s` and kept every cue from the last 30 s, so fast speech stacked.

**5.** Two follow-on gaps in the fallback: the one-shot retry of the whole track waited for a `playing` event that had already fired before `start()` finished, so it never ran; and `suppressNative(true)` ran once at start, before the player had built `.ytp-caption-window-container`, so the native captions were never hidden.

**Errors page.** The `content.css` entries come from content scripts left behind in tabs that were open when the extension was reloaded: WXT serves that stylesheet with `use_dynamic_url`, whose random origin changes on every reload, so the orphaned scripts' requests fail. Harmless. The `youtube-hook.js` entry is a real refusal to load the MAIN-world hook and is the reason every start had been taking the degraded path; see "Open".

## Evidence

- Probing the live page in a real browser: the video lists an `en-US` uploaded track and an `en` auto track 500 ms after the SPA navigation, so detection logic was right and simply never re-ran.
- A Playwright script loading the built extension: toggle present on a direct load, absent after navigating from `/results`, present after the fix (`docs/plan.md` §14 V6 notes the harness and its limit).
- The stacked screenshot shows four cues, each in the bilingual pair, which only the cue-by-cue path can produce (the window path shows the cues active at the playhead).
- Red switch plus native captions: `status === 'error'` with `.ytp-caption-window-container` still visible.

## Fix

- **1** — `src/ui/video/store.ts`: re-probe on capture-phase `loadedmetadata` / `emptied` / `canplay` / `play` / `playing` on `document`, on YouTube's `yt-navigate-finish`, and on a short retry ladder (1.5 s, 4 s, 10 s) while nothing was found; stop first when the URL changed. `src/video/adapters/youtube.ts`: `detect()` returns null while the player still answers for the previous video id. Spec: "a media reload on a new URL (SPA navigation) restarts detection and keeps translating".
- **2** — `general.videoMode` (bilingual / translation-only, default bilingual), its own radio group in Translation settings and a mode button beside the player switch; import validates it. ADR-0008 amended. Spec: "translation-only mode shows the translation alone", including flipping back from the in-player button.
- **3** — `src/ui/video/VideoOverlay.tsx` computes `paddingBottom` as 4% of the video's height.
- **4** — `src/video/adapters/youtube.ts`: wait for `loadedmetadata` before nudging CC, nudge again after 2.5 s, 8 s capture window. Adapters report an empty cue when the player clears its caption area, and the store shows only the current cue on the cue-by-cue path.
- **5** — The whole-track retry runs on a `timeupdate` ladder (2 s, 8 s, 20 s) and switches to the window path on success; `suppressNative(true)` is re-applied on every refresh; failures are logged as `[llm-translate] video subtitles: …` so the next report can quote the cause.
- Also: the YouTube hook bridge is one per page (each probe used to inject the script again), and the uploaded track is matched to the auto track by primary language (`en-US` vs `en`), so the better track wins.

Commits: `b6491ef`, `a1d5ee3`, `4114a8b`, `3fee4cf`, `8e7bedb`, `46ef17a`, `b7c22f2`.

## Open

Why the maintainer's Chrome refused `youtube-hook.js` with "Domains, protocols and ports must match" is not established. The built manifests expose it for `*://*.youtube.com/*`, and the same build loads it without error in Playwright's Chromium. After the fixes above the feature works there regardless, because the degraded path now behaves and the whole-track read is retried, but if the error returns the first things to check are the page console line `[llm-translate] video subtitles: YouTube hook unavailable` and whether more than one copy of the extension is loaded.

## Lessons

- A content-script history patch is blind to the page's own `pushState`. Media events in the capture phase are the reliable navigation signal for video pages.
- A degraded path must still look right: "show whatever the player shows, one cue at a time" was the missing rule.
- A retry keyed to an event that may already have happened is not a retry. Key it to something that keeps happening (`timeupdate`) with a time ladder.
- Anything the player builds after we start (caption layer, CC button) has to be handled idempotently on every refresh, not once.
