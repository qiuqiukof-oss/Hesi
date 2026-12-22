# Contributing to Hesi / 参与贡献

感谢你对 Hesi 的关注！欢迎提交 Issue 与 Pull Request。

## 行为准则

参与本项目即表示你同意遵守 [CODE_OF_CONDUCT.md](./CODE_OF_CONDUCT.md)。

## 开发环境

- Node.js **>= 20**（仓库不再内置便携 Node，请使用系统 Node）
- npm >= 10
- 可选：`git`、Chrome/Edge（浏览器自动化功能需要）

```bash
git clone https://github.com/qiuqiukof-oss/Hesi.git
cd Hesi
npm install          # 安装依赖（node-pty 等原生模块会按需构建）
npm run build        # 构建前端产物 public/bundle.js 与 public/lazy-chunks/
npm start            # 启动，默认 http://127.0.0.1:4264
```

首次启动前可按需复制配置：

```bash
cp .env.example .env   # 填入你的 LLM API Key 等；.env 已被 git 忽略
```

## 目录速览

| 路径 | 说明 |
| --- | --- |
| `server.js` | HTTP/HTTPS 服务入口 |
| `ws-handler.js`、`ws/` | WebSocket 终端与 Agent 调度 |
| `routes/` | REST API 路由 |
| `lib/` | 核心库（权限、审计、调度、记忆等） |
| `mcp/` | MCP Server 与工具 |
| `public/` | 前端源码与构建产物 |
| `test/`、`plans/` | 单元测试与场景回归脚本 |
| `kb-bridge/` | 知识库桥（独立的 MCP 服务） |

> `vendor/`（第三方连接器/专家库）、`node/`（便携 Node）、`tray/traybin/`
> （托盘原生二进制）与证书文件**不随开源仓库分发**，详见各目录说明。

## 提交 PR

1. 从 `main` 创建分支：`git checkout -b feat/your-feature`
2. 保持改动聚焦，补充或更新对应测试。
3. 提交前运行：

   ```bash
   npm run check:server   # 后端语法检查
   npm run lint           # ESLint
   npm run build          # 若改了 public/ 下的前端源码，必须重建并提交产物
   npm test               # 单元测试
   npm run plans          # 场景回归
   ```

   CI 会执行同样的检查，并校验 `public/bundle.js` 与 `public/lazy-chunks/`
   与源码一致（改了前端源码却没重建会导致 CI 失败）。
4. 提交信息建议使用 Conventional Commits 风格，例如
   `feat(terminal): ...`、`fix(auth): ...`、`docs: ...`。
5. 发起 Pull Request，说明动机、改动点与验证方式。

## 许可证

本项目采用 [MIT License](./LICENSE)。

提交 Pull Request 即表示你同意：你的贡献按 MIT License 授权，并确认你有权
提交这些代码。请勿提交来自其他项目的、许可证不兼容或未获授权的代码、
连接器配置、专家人设或其他素材。

## 安全问题

请**不要**通过公开 Issue 报告安全漏洞，改用
[GitHub Security Advisories](https://github.com/qiuqiukof-oss/Hesi/security/advisories/new)。
详见 [SECURITY.md](./SECURITY.md)。

---

## English (short)

- Use Node.js >= 20, run `npm install`, `npm run build`, `npm start`.
- Before opening a PR run `npm run check:server && npm run lint && npm test && npm run plans`.
  If you change anything under `public/` source, run `npm run build` and commit the
  rebuilt bundle (`public/bundle.js`, `public/lazy-chunks/`).
- By submitting a PR you agree to license your contribution under the MIT License
  and confirm you have the right to do so. Do not submit code or third-party
  assets (connectors, expert profiles, media) you are not allowed to redistribute.
- Report security issues privately via GitHub Security Advisories.
