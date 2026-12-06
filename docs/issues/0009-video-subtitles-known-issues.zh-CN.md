# 0009: 视频字幕翻译暂不修复的已知问题

[English](./0009-video-subtitles-known-issues.md) · **简体中文**

- **报告时间:** 2026-12-06
- **状态:** 三项未修；一项前提不成立，已关闭

第 1 至 3 项来自 `feat/video-subtitles` 第六轮代码审查（Code Reviewer，item 20）和随后的真机冒烟（Tester，item 21）。这三项都有本地复现，真机上都没有出现，提到的日志都在那轮审查的附件 `subtitle-review-0696156-evidence.tar.gz` 里，复跑方法见附件中的 `reproduce.md`。第 4 项来自本分支第八轮代码审查，有本地复现，没有对真实网关试过。

## 1. 回拖后，第一条正在显示的字幕之后的一句可能整句漏翻

**触发条件。** 在 30 秒处发出的批次 `[A, F]` 还没返回，用户回拖到 10 秒，此时 A 仍在屏幕上。B 从 11 秒开始、13 秒结束；F 在新窗口之外。`seek()` 会保留在途批次，因为它含有新位置需要的第一条（A），也含有 10 秒处所有待翻的正在显示的字幕。如果这个批次到 13 秒之后才返回，B 已经结束，而 `nextIndex()` 会跳过已结束的字幕，B 就再也不会被请求。

**代码位置。** `src/video/orchestrator.ts` 的 `seek()`（决定保留还是丢弃在途批次）以及 `nextIndex()` / `notOver()`。

**本地证据。** `spec-review-0696156.log:70-72`，场景 `seek-keeps-batch-until-return-while-new-cue-expires`：回拖后批次一直是 `[["A","F"]]`，11 秒和 13 秒时都没有任何译文。

**真机结果。** bilibili 和 YouTube 的长、短视频上都没有复现。要触发，需要一次请求慢于下一条字幕结束前的那段间隔。

**修复方向。** 决定保留在途批次之前，再看新位置接下来要用到的字幕：如果几秒内就要开始的待翻字幕不在批次里，或者批次大部分已落在新窗口之外，就丢弃它重新发。

## 2. 首批较短时，下一批带的上下文不完全是上一批的末尾

**触发条件。** 会话启动（或跳进度）后重新开窗，首批很短，比如只有 `[A]`。首批会用轨道里它前面的几条（`[X, Y, Z]`）作上下文，而这几条也被记进了“已发送”记录。于是第二批 `[B]` 带的上下文是 `[Y, Z, A]`；按 ADR-0008，它应当带上一批的末尾（`[A]`）。

**代码位置。** `src/video/orchestrator.ts` 中 `pump()` 维护的 `sent`；ADR 见 `docs/adr/0008-video-subtitle-translation.zh-CN.md` 中滚动窗口一条。

**本地证据。** `spec-review-0696156.log:74`，场景 `context-seed-leaks-into-second-batch`：先是 `{"texts":["A"],"context":["X","Y","Z"]}`，然后是 `{"texts":["B"],"context":["Y","Z","A"]}`。

**真机结果。** 冒烟无法观察到这一点。对译文质量的影响没有测过。

**修复方向。** 把给首批补位的上下文和“实际发出的字幕”分开记：`sent` 只记批次里的文本，补位上下文只在 `sent` 为空时使用。

## 3. 已关闭：“匿名 `dm/view` 列表对有 CC 的视频可能为空”

前提不成立。真机确认，匿名的 `x/v2/dm/view` 接口只在视频没有 CC 时返回空列表（`BV1xx411c79H`、`BV1Es411u7yd`）；试过的有 CC 的视频都返回了字幕轨。不需要额外的页面信号来补救。

以后如果确实需要页面信号，可靠的是 `.bpx-player-ctrl-subtitle`（播放器的字幕按钮），它只在视频有 CC 时存在。`.bpx-player-subtitle-wrap` 有没有字幕都存在，不能用。

## 4. 正文为 `error: null, code: 503` 的 HTTP 200，“测试连接”仍显示连接成功

**触发条件。** 在设置页点“测试连接”，网关返回 HTTP 200，JSON 正文是 `{"error":null,"code":503,"message":"upstream overloaded"}`，页面仍显示连接成功。这一项来自 `feat/video-subtitles` 第八轮代码审查；翻译请求本身会把这种正文当作失败。

**代码位置。** `src/llm/http.ts` 的 `assertProbeBody()`：2xx 正文在三种情况下判失败：不是 JSON；解析结果不是对象，比如 `null`、字符串或数字；顶层 `error` 有值。数组不论内容都会放行，`[]` 在两种协议下都返回 `{"ok":true}`。顶层 `code` 不会被读取。两个适配器的 `testConnection()` 都调用它（`src/llm/openai.ts`、`src/llm/anthropic.ts`）。本分支没有改动这段代码。

**本地证据。** 用桩 fetch 返回这个正文构造 `createClient()`：`openai` 和 `anthropic` 两种协议的 `testConnection()` 都在一次请求后返回 `{"ok":true}`。

**真机结果。** 没有对真实网关试过。

**修复方向。** 在 `assertProbeBody()` 里用 `errorInPayload()` 读取解析后的正文（和 `errorInBody()` 处理翻译回复的方式一样），有返回值就抛出，让测试连接按相同错误码失败，并带上 provider 的原文。
