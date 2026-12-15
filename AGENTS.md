# AGENTS.md — md-live-watch 协作指南

`md-live-watch` 是零依赖本地文档实时监视器：Agent 原地修改 Markdown 或代码/差异文件时，浏览器页面通过 SSE 自动热刷新，按「上次已阅」基线高亮块级与代码行级变更，并支持代码块一键复制、嵌套面包屑与方案大纲树进度打卡。

## 目录与模块

| 路径 | 职责 |
|---|---|
| `server.js` | Node 标准库 HTTP/SSE 服务（默认端口 `7788`，可用 `MDW_PORT` 覆盖）；单实例复用（`.port`）；300ms 轮询防抖；内存保留最多 100 版快照；无连接 90 分钟自动退出 |
| `public/index.html` | 单页骨架与顶栏/侧边栏控件 |
| `public/app.js` | Markdown/代码/Diff 渲染、块/行级变更比对、锚点 slug 跳转、嵌套面包屑（`S.trail`）、文件目录未读红点（`sessionStorage`）、方案大纲树章节/外链子文件打卡（`mdw:secDone`/`mdw:done`，`localStorage`）、SSE 监听 |
| `public/style.css` | 亮/暗双主题与布局样式（`data-theme="light|dark"`） |
| `public/vendor/` | 离线前端依赖（`marked`、`highlight.js`、`diff`、`mermaid`），**保持完全离线可用，勿改为在线 CDN** |
| `mdwatch.vbs` | 无黑窗启动器，读取同目录 `node.path` 拉起 `server.js` |
| `install.ps1` / `install.bat` / `uninstall.bat` | 写入 `node.path` 并在 `HKCU` 注册右键菜单、「打开方式」与桌面快捷方式 |
| `demo/simulate-agent.js` | 模拟 Agent 连续 3 轮改稿的测试脚本 |
| `PLAN.md` | 后续体验优化迭代计划（P1~P5，含改动范围与验收标准） |

## 关键接口（`server.js`）

- `GET /api/ping` / `/api/state` / `/api/open?path=...&notify=1` / `/api/file?path=...&v=...` / `/api/events` (SSE)
- `GET /api/resolve?base=...&href=...` & `POST /api/resolveBatch`：解析相对路径、`file://`、Windows 路径、无扩展名补 `.md`、`#L行号`；区分 `MD_EXTS`（Markdown）、`VIEW_EXTS`（可站内高亮预览的代码/diff/patch/文本）、`external`（系统默认打开）
- `GET /api/asset?base=...&src=...`：代理 Markdown 内引用的本地相对图片
- `GET /api/quit`：优雅退出后台服务

## 开发约束

1. **零外部运行时依赖**：后端仅用 Node 内置模块，前端保持原生 JS/CSS + `public/vendor/` 离线资源，不要引入需要打包构建的框架或 `node_modules`。
2. **目录扫描范围保持克制**：`SCAN_EXTS` 仅自动扫 `.md`/`.markdown`/`.mdx`，`.txt`、代码与 `.diff`/`.patch` 文件仅在文档链接引用（`POST /api/resolveBatch`）或手动打开时按需纳入跟踪，并在文件项上记录 `source`（`scan`/`manual`/`link`/`view`）；「文件」页签只列主动监视的主方案与手动打开的文件，避免扫描大工程卡顿和 `.txt` 片段噪音。
3. **`.gitignore` 产物勿入库**：本机运行生成的 `.port`、`node.path` 和 `demo/需求示例-改动方案.md` 均已忽略，提交前用 `git status` 确认工作区干净。

## 验证与热重启规范

1. **语法检查**（每次改动必跑）：
   ```powershell
   node --check server.js
   node --check public/app.js
   ```
2. **隔离测试，别直接打断用户正在看的 `7788` 窗口**：
   - 使用 `MDW_PORT=7799` 启动独立测试实例验证：
     ```powershell
     $env:MDW_PORT='7799'; node server.js demo --no-browser
     ```
   - 跑 `node demo/simulate-agent.js` 或在浏览器访问 `http://127.0.0.1:7799/` 实测（确认控制台 0 报错）。
3. **确认无误后平滑重启 `7788`**（如需让当前服务生效）：
   - 先读 `http://127.0.0.1:7788/api/state` 记住当前打开的文件，再调 `http://127.0.0.1:7788/api/quit` 停止旧服务，最后用 `--no-browser` 拉起新服务并 `/api/open` 恢复文件；已打开的浏览器页签会在 SSE 重连检测到 `session` 变更后自动刷新。
4. **Git 同步**：改动验收通过后提交到 `main` 并推送 `origin`（`https://github.com/teemoslayer/md-live-watch`），避免多 AI 本地副本分叉。
