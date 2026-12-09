# Changelog

## 1.1.0 — 2026-12-09

- **修 CDN 源站探测的核心 bug**：指定源站 IP 的那一次读取此前可能根本没走源站。Node ≥ 19 会保活全局 agent，前面两次 CDN 读取在该 hostname 上留下了一条复用连接，于是第三次请求直接复用，`lookup` 从未被调用——填一个不存在的源站 IP 也显示「成功」。现在该路径强制 `agent: false`，真正拨号到被钉住的地址。附带一个断网可复现的回归脚本 `test/probe-pin.mjs`。
- 源站读取增加三级回退：先带证书校验读 https，证书不匹配则跳校验重试（结果靠内容指纹比对），443 无响应时再回退到 80 端口。政府站点常见的「公网 https、源站只开 80」现在能读到了，并且每条回退都会在 `originNote` 里说明。
- `test/smoke.mjs` 之外新增 `test/probe-pin.mjs`，`npm test` 会一并跑。

## 1.0.1 — 2026-11-10

- README 补三张真实界面截图（中文 / English 各一节），并新增 `screenshots.json` 供插件市场详情页渲染。
- `package.json` 的 `author` / `repository` / `homepage` / `bugs` 填成真实值（此前是占位符）。
- 截图不进 npm 包，安装体积不变。

## 1.0.0 — 2026-11-10

首次发布。

- 侧边栏「发包台」面板：请求构建器、环境变量、集合树、历史、响应查看器、cURL 互转、CDN 源站探测。
- agent 工具 `http_request_desktop`，与面板共用同一条发送引擎。
- host 侧 `/api/dsh-postman-desktop` 路由族：`store` / `send` / `curl` / `history` / `probe` / `health`，同源校验。
- 零运行时依赖，只用 `node:` 内置模块；前端纯 `React.createElement`，无构建步骤。
