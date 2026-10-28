# 0008 — Index-Translate 预设在扩展里调用时所有请求都返回 HTTP 412

[English](./0008-index-translate-412-from-extension.md) · **简体中文**

- **报告时间:** 2026-10-28,维护者添加 Index-Translate 预设后点「测试模型」
- **状态:** 已修复
- **验证方式:** 用 Playwright 加载构建产物、对线上网关点「测试模型」(修复前 412,修复后 "Connected · 470ms");单测、e2e 与 Firefox manifest 校验

## 现象

预设生成的 `Index-Translate-35B-A3B` 卡片上点「测试模型」,显示 `Request failed (412): <!DOCTYPE html>…`,正文是 bilibili 标题为"出错啦!"的错误页。维护者以为是 API Key 为空导致。

## 根因

和 Key 无关:网关接受 `Authorization: Bearer EMPTY`、没有 token 的 `Bearer`、以及完全不带该头的请求(普通 HTTP 客户端三种都是 200)。同一个 POST 在真实浏览器的网页里发、带浏览器完整的请求头,也是 200。

扩展后台的请求比这两者多出的唯一东西是 `Origin: chrome-extension://<id>`,Chrome 会给 service worker 发出的每个跨域 POST 加上它。bilibili 的网关对这个来源直接回 412。扩展代码里没有任何办法让 `fetch` 不带这个头。

## 证据

| 请求 | 结果 |
|------|------|
| 普通客户端,`Bearer EMPTY` / `Bearer` / 不带头 | 200 |
| `https://www.youtube.com` 网页里 `fetch` POST | 200(CORS 放行) |
| 扩展后台,原样 | 412,HTML 页面 |
| 扩展后台,用 declarativeNetRequest 规则去掉 `Origin` 头 | 200,"Connected · 470ms" |

## 修复

- `public/rules/index-translate.json`:一条静态 `modifyHeaders` 规则,对发往 `||index-translate.bilibili.com/` 的 `xmlhttprequest` 请求移除 `origin`。
- `wxt.config.ts`:加 `declarativeNetRequestWithHostAccess` 权限和 `declarative_net_request.rule_resources`。"with host access" 变体在已有 `<all_urls>` 的前提下不会新增权限警告;Firefox manifest 校验通过。
- `store-assets/justifications.md`、`store-assets/amo-reviewer-notes.md`、ADR-0008:说明这条规则及其原因。

预设的 Provider 仍然不带 Key,也不需要;Base URL 下方的提示写明了这一点。

## 经验

- bilibili 返回"带 HTML 正文的 412"是网关在拦,不是模型的问题。先对比三个来源(普通客户端、浏览器网页、扩展)发同一请求的结果,再动别的。
- 指向第三方网关的预设必须在构建好的扩展里测,终端里测不出来:终端发不出 Chrome 自动加的那些请求头。
