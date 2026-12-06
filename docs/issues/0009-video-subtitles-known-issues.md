# 0009: Video subtitles: known issues left open

**English** · [简体中文](./0009-video-subtitles-known-issues.zh-CN.md)

- **Reported:** 2026-12-06
- **Status:** Open (three items); one premise closed

Items 1 to 3 came out of the sixth code review of `feat/video-subtitles` (Code Reviewer, item 20) and the real-site smoke that followed it (Tester, item 21). Each of them has a local reproduction; none showed up on the real sites. That review's attachment `subtitle-review-0696156-evidence.tar.gz` holds the logs they name and `reproduce.md`, which says how to rerun them. Item 4 came out of the eighth code review of the branch: it has a local reproduction and has not been tried against a real gateway.

## 1. A seek back can leave the cue after the one showing untranslated

**Trigger.** A batch `[A, F]` is in flight, sent from the 30 s mark. The viewer drags back to 10 s, where A is still on screen. B starts at 11 s and ends at 13 s; F is outside the new window. `seek()` keeps the batch in flight, because it holds the first cue the new position needs (A) and every pending cue showing at 10 s. If the batch comes back only after 13 s, B is already over: `nextIndex()` skips cues that have ended, so B is never asked for.

**Code.** `src/video/orchestrator.ts`, `seek()` (the keep-or-drop check for the batch in flight) and `nextIndex()` / `notOver()`.

**Local evidence.** `spec-review-0696156.log:70-72`. Scenario `seek-keeps-batch-until-return-while-new-cue-expires`: after the seek the batches stay `[["A","F"]]`, and at 11 s and 13 s nothing is translated.

**Real site.** Not reproduced, on long or short videos (bilibili and YouTube). The window needs a request slower than the gap before the next cue ends.

**Fix direction.** Before keeping the batch in flight, also check the cues the new position will need next: drop the batch if a pending cue that starts within the next few seconds is not in it, or if most of it now lies outside the new window.

## 2. The context after a short first batch is not entirely the tail of that batch

**Trigger.** A session (or a seek) opens the window and the first batch is short, say `[A]`. The first batch takes the cues before it in the track (`[X, Y, Z]`) as context, and those go into the record of what was sent. The second batch `[B]` then gets `[Y, Z, A]` as context, where ADR-0008 says it should carry the tail of the previous batch (`[A]`).

**Code.** `src/video/orchestrator.ts`, the `sent` record in `pump()`; ADR: `docs/adr/0008-video-subtitle-translation.md`, decision on the rolling window.

**Local evidence.** `spec-review-0696156.log:74`, scenario `context-seed-leaks-into-second-batch`: `{"texts":["A"],"context":["X","Y","Z"]}` then `{"texts":["B"],"context":["Y","Z","A"]}`.

**Real site.** Not observable from the smoke. The effect on translation quality has not been measured.

**Fix direction.** Keep the context that seeds the first batch apart from the record of cues actually sent: `sent` holds only batch texts, and the seed is used only while `sent` is empty.

## 3. Closed: "the anonymous `dm/view` list may be empty for videos with CC"

The premise does not hold. On the real site, the anonymous `x/v2/dm/view` endpoint returned an empty list only for videos without CC (`BV1xx411c79H`, `BV1Es411u7yd`); every video with CC that was tried listed its tracks. No page signal is needed to make up for it.

If a page signal is ever needed, `.bpx-player-ctrl-subtitle` (the player's subtitle button) exists only when the video has CC. `.bpx-player-subtitle-wrap` is present with or without subtitles and cannot be used.

## 4. "Test connection" reports success for a 200 body that carries `error: null, code: 503`

**Trigger.** On the settings page, "Test connection" gets an HTTP 200 whose JSON body is `{"error":null,"code":503,"message":"upstream overloaded"}`. The page shows the connection as working. Found in the eighth code review of `feat/video-subtitles`; the translation requests themselves read this body as a failure.

**Code.** `src/llm/http.ts`, `assertProbeBody()`: it fails a 2xx body that is not JSON, that parses to a non-object value such as `null`, a string or a number, or whose top-level `error` is set. An array passes, whatever it holds: `[]` returns `{"ok":true}` for both protocols. The top-level `code` is never read. Both adapters call it from `testConnection()` (`src/llm/openai.ts`, `src/llm/anthropic.ts`). This branch does not change that code.

**Local evidence.** A `createClient()` with a stub fetch that answers this body: for `openai` and for `anthropic`, `testConnection()` returns `{"ok":true}` after one request.

**Real site.** Not tried against a real gateway.

**Fix direction.** In `assertProbeBody()`, read the parsed body with `errorInPayload()` (as `errorInBody()` does for a translation reply) and throw what it returns, so the probe fails with the same code and the provider's message.
