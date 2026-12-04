# 0008: 刷新页面后右键菜单仍显示「还原原文」

[English](./0008-page-menu-stale-after-reload.md) · **简体中文**

- **报告时间:** 2026-12-03
- **状态:** 已修复

## 现象

右键页面点「翻译此页」，翻译完成后刷新页面，再次右键，LLM Translate 子菜单里仍是「还原原文」，而页面实际已经是原文。点下去会触发翻译（内容脚本按真实状态 `toggle`），但菜单文字是错的。

## 根因

右键菜单的标题是全局的，只由 background 在两个时机改写（[src/entrypoints/background.ts](../../src/entrypoints/background.ts)）：

1. 收到内容脚本发来的 `page-status-changed`；
2. `tabs.onActivated`（切换标签页）时主动查询 `get-page-status`。

内容脚本只在状态**发生变化**时才发 `page-status-changed`（[src/ui/page/store.ts](../../src/ui/page/store.ts) 的 `setState`，比较 `previousStatus`）。刷新后新的内容脚本以 `idle` 初始化，没有任何变化可报；当前标签页也没有切换，`onActivated` 不触发。结果菜单停在上一个文档留下的 `done`，即「还原原文」。整页跳转（非 SPA）同理。

## 修复

background 新增 `tabs.onUpdated` 监听，只处理**聚焦窗口**里的活动标签页（用 `tabs.query({ active: true, lastFocusedWindow: true })` 比对 `tabId`）。不能只看 `tab.active`，它只表示该标签页在自己窗口里处于活动状态，否则后台窗口的页面一加载，前台已翻译页面的菜单就会被改回「翻译此页」：

- `status === 'loading'`：旧文档已被替换，菜单直接重置为「翻译此页」；
- `status === 'complete'`：再走一次 `refreshMenusForActiveTab()` 向内容脚本查询真实状态，覆盖 bfcache 恢复（旧文档带着已翻译 DOM 回来）和自动翻译站点两种情况。

`changeInfo.status` 不需要 `tabs` 权限，manifest 无需改动。

## 验证

- 新增 e2e 回归用例 [e2e/page-menu.spec.ts](../../e2e/page-menu.spec.ts)。Chrome 没有读取菜单标题的 API，Playwright 也打不开原生菜单，所以用例在 service worker 里包装 `contextMenus.update` 记录最后写入的标题，然后走真实流程：发 `translate-page`，等 mock LLM 译文注入，断言标题为 "Restore original"；刷新页面后断言标题回到 "Translate this page"。
- 同文件第二个用例覆盖双窗口：前台页面翻译完成后，用 `windows.create({ focused: false })` 在后台窗口加载页面，断言期间菜单从未被写成 "Translate this page"。
- 第一个用例在未修复代码上失败；第二个用例在只判断 `tab.active` 的写法上失败（菜单记录为 `["Translate this page", "Restore original", "Restore original"]`）。两个用例在当前实现上都通过；`pnpm e2e` 全量 17 个用例通过。
- `pnpm typecheck`、`biome check`、`vitest run`（286 个用例）、`pnpm build` 均通过。

## 有意留白

菜单标题是全局单例，跨窗口切换焦点（`windows.onFocusChanged`）时也可能短暂显示另一个窗口活动标签页的状态。本次不在范围内，有反馈再补。
