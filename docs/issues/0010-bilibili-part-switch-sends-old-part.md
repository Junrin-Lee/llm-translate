# 0010: Switching parts on bilibili sends the old part's subtitles

**English** · [简体中文](./0010-bilibili-part-switch-sends-old-part.zh-CN.md)

- **Reported:** 2026-12-06
- **Status:** Fixed

## Symptom

On a multi-part bilibili video with translation on, clicking another part sent translation requests for the part being left, after the click and before the URL changed, ahead of any request for the new part. When the shortcut was pressed right after the click, the extension also fetched the old part's subtitle file. Later requests were all for the new part. In the same flow the floating toggle disappeared for a moment and came back on the new part.

## Root cause

bilibili does not change the URL first. When a part in the list is clicked, the player resets the same `<video>` element at once, and pushes the new URL only after the new media's metadata is in. Recorded on the real site with the extension loaded (times in ms after the click):

| t | event | URL |
|---|---|---|
| 86 | `emptied` (and `abort`, `timeupdate` at 0) | still `?p=1` |
| 268 | `loadedmetadata` | still `?p=1` |
| 270 | `pushState` | `?p=2` |
| 366 | `canplay` | `?p=2` |

The same `<video>` element is kept: no node is removed or added.

The store saw `emptied` on the same URL and treated it as a reload. The session's `timeupdate` listener then ticked the window translator at 0, and the cues from the start of the old part went out (`ids 0-19`, `20-34` in the recording; a single cue when the earlier ones were already translated). A shortcut start in that gap found the probe's candidate for `?p=1` still matching the URL, and read that part's subtitle file. Only `canplay`, on the new URL, revealed the navigation.

The toggle's short absence has a different cause: a navigation hides the toggle until the probe of the new URL confirms a track (500 ms debounce plus two API calls), then the remembered site starts again. That is by design and stays.

## Fix

| Commit | Change |
|---|---|
| f5f3ead | `src/ui/video/store.ts`: `emptied` on the session's video sets a hold. Requests wait on it, and `start()` waits on it before reading the track. `canplay` / `playing` release it after the navigation check, so a new URL stops the session first. Every request also checks the URL its session started on, and a late probe compares a running session with the URL of now (a session left two parts behind is stopped too). |
| 9f1157b | A passive probe no longer hides the toggle of a session that has taken over, and a shortcut start places the toggle on this player while it loads. |
| acd3eca | The media event handler takes the event target as it is. |

## Verification

- Unit tests in `tests/video/store.test.ts` replay the order above (`emptied` and `timeupdate` at 0 before the URL changes, then `loadedmetadata`, URL change, `canplay`). They fail before the fix: the old part's first cue is requested, and a start in the gap reads the old part's track.
- Real site, `BV1FK4y1U7cJ` P1 → P2, target language English, local mock LLM, three runs per build. Before the fix every run sent P1 requests between `emptied` and `pushState`, and the shortcut case also fetched P1's subtitle file. After the fix no P1 request or file fetch follows `emptied`; the first request after the click is for P2.
- The toggle, sampled every 100 ms after click plus shortcut: hidden for 300 to 600 ms after `pushState`, then back on the new part, before and after the fix.

## Left as is

The hold is released on `canplay` or `playing`. If bilibili ever pushes the URL after `canplay`, the requests waiting at that moment go out for the old part; the URL check stops the session at the first request after the push.
