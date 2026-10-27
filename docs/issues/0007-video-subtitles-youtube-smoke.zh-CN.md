# 0007 — YouTube 上的视频字幕翻译:站内跳转后无开关、刷新后字幕堆叠并卡在错误态、只显示译文、字幕位置偏高

[English](./0007-video-subtitles-youtube-smoke.md) · **简体中文**

- **报告时间:** 2026-10-27,维护者在真实 Chrome 中首次手工冒烟 `feat/video-subtitles` 分支,视频为 `https://www.youtube.com/watch?v=8pCccpKjjos`
- **状态:** 已修复(五项全部);一个环境问题待定,见"待定"
- **验证方式:** 维护者每修一项后在同一条视频上复测;e2e 套件(`e2e/video-fixture.spec.ts`,6 条);以及一段 Playwright 脚本,加载构建产物、经 YouTube 站内搜索进入视频页并上报开关状态

## 现象

五个问题依次出现,每个都要等上一个解决后才看得到:

| # | 问题 |
|---|------|
| 1 | 从 YouTube 搜索结果点进一条英文视频,看不到「翻译字幕」开关;直接打开同一个 URL 则有 |
| 2 | 叠加层只显示译文,从不显示原文。维护者要的是双语,而且不希望视频跟全文翻译的模式挂钩 |
| 3 | 字幕画得比 YouTube 自己的字幕高出一截 |
| 4 | 站点已记住开启时,刷新页面会自动开始,然后三四条字幕叠在一起;关掉再打开就正常 |
| 5 | 修完 4 之后,同样的刷新让开关变成红色,YouTube 原生字幕仍然可见,我们的字幕一条也没有 |

扩展的 Errors 页面还列出了 `Unsafe attempt to load URL chrome-extension://<id>/youtube-hook.js`,以及若干来源为 UUID 形状的 `content-scripts/content.css` 失败。

## 根因

**1.** `src/ui/video/store.ts` 依赖 `src/ui/page/store.ts` 的 history 补丁感知导航,那个补丁包的是内容脚本隔离世界里的 `history.pushState`。YouTube 在自己的世界里调用 `pushState`,那里没有这层包装;而且它在不同视频页之间复用同一个 `<video>` 元素,所以靠新增 `video`/`track` 节点触发重探测的 `MutationObserver` 也从未触发。搜索页那次"没有视频"的探测结果就一直留着。

**2.** 当时的设计如此(ADR-0008):叠加层跟随 `general.pageMode`,而改这个设置的唯一入口是全文翻译的工具条。维护者的设置正好是仅译文。

**3.** `.llmt-video` 是 `position: fixed`,写了 `padding-bottom: 6%`。百分比内边距按包含块的宽度解析,fixed 元素的包含块是视口,在 2000 px 宽的窗口上字幕就被抬高了 120 px。

**4.** 自动开始和播放器抢跑。`loadTrack()` 会点一下 CC 按钮让播放器去请求字幕、好让钩子看到签名 URL;页面刚加载时播放器会忽略这次点击,5 秒的捕获窗口过期,store 退到逐条路径。那条路径给每条字幕的结束时间是 `start + 6 s`,还保留最近 30 秒内的所有字幕,语速快就叠起来。

**5.** 降级路径里还有两个缺口:整条轨道的一次性重试等的是 `playing` 事件,而它在 `start()` 完成之前就已经触发过,于是重试从未执行;`suppressNative(true)` 只在启动时跑一次,那时播放器还没生成 `.ytp-caption-window-container`,原生字幕从未被隐藏。

**Errors 页面。** `content.css` 那些条目来自扩展重新加载时仍开着的标签页里残留的内容脚本:WXT 用 `use_dynamic_url` 提供这份样式表,它的随机来源每次重新加载都会变,残留脚本的请求于是失败。无害。`youtube-hook.js` 那条是真的拒绝加载 MAIN world 钩子,也是此前每次启动都走降级路径的原因;见"待定"。

## 证据

- 在真实浏览器里探测该页面:站内跳转 500 ms 后视频就列出了 `en-US` 上传轨和 `en` 自动轨,说明判定逻辑没错,只是再也没跑过。
- 加载构建产物的 Playwright 脚本:直接打开有开关,从 `/results` 跳转后没有,修复后有(`docs/plan.md` §14 V6 记录了这个 harness 及其限制)。
- 堆叠的截图里有四条字幕、每条都是双语对,只有逐条路径会这样(窗口路径只显示播放位置上的字幕)。
- 红色开关加原生字幕:`status === 'error'` 且 `.ytp-caption-window-container` 仍可见。

## 修复

- **1** — `src/ui/video/store.ts`:在 `document` 捕获阶段监听 `loadedmetadata` / `emptied` / `canplay` / `play` / `playing`,监听 YouTube 的 `yt-navigate-finish`,探测无果时按 1.5 s、4 s、10 s 阶梯重试;URL 变了先停掉。`src/video/adapters/youtube.ts`:播放器还在返回上一个视频 id 时 `detect()` 返回 null。用例:"a media reload on a new URL (SPA navigation) restarts detection and keeps translating"。
- **2** — 新增 `general.videoMode`(双语 / 仅译文,默认双语),设置页 Translation 区有单选,播放器开关旁有模式按钮;导入时校验。ADR-0008 已修订。用例:"translation-only mode shows the translation alone",含从播放器按钮切回。
- **3** — `src/ui/video/VideoOverlay.tsx` 把 `paddingBottom` 按视频高度的 4% 计算。
- **4** — `src/video/adapters/youtube.ts`:点 CC 前先等 `loadedmetadata`,2.5 s 后再点一次,捕获窗口 8 s。适配器在播放器清空字幕区时上报一条空 cue,逐条路径只显示当前一条。
- **5** — 整条轨道改为 `timeupdate` 驱动的阶梯重试(2 s、8 s、20 s),成功后切到窗口路径;每次刷新重新执行 `suppressNative(true)`;失败以 `[llm-translate] video subtitles: …` 打到控制台,下次报告可以直接引用原因。
- 另外:YouTube 钩子每页只建一条通道(之前每次探测都重复注入脚本);上传轨与自动轨按主语言匹配(`en-US` 对 `en`),质量更好的轨道才会被选中。

提交:`b6491ef`、`a1d5ee3`、`4114a8b`、`3fee4cf`、`8e7bedb`、`46ef17a`、`b7c22f2`。

## 待定

维护者的 Chrome 为什么以 "Domains, protocols and ports must match" 拒绝 `youtube-hook.js`,尚未查明。构建出的 manifest 对 `*://*.youtube.com/*` 开放了该资源,同一份构建在 Playwright 的 Chromium 里加载无误。上述修复之后功能在那边已经可用,因为降级路径现在表现正常、整条轨道也会重试;但若错误再现,先看页面控制台的 `[llm-translate] video subtitles: YouTube hook unavailable`,以及是否同时加载了不止一份扩展。

## 经验

- 内容脚本的 history 补丁看不到页面自己的 `pushState`。对视频页来说,捕获阶段的媒体事件才是可靠的导航信号。
- 降级路径也要好看:"播放器显示什么就显示什么,一次一条"是当时缺的那条规则。
- 绑在一个可能已经发生过的事件上的重试不是重试。要绑在持续发生的事情上(`timeupdate`)并配时间阶梯。
- 播放器在我们启动之后才构建的东西(字幕层、CC 按钮),必须在每次刷新时幂等地处理,而不是只处理一次。
