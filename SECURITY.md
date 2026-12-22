# Security Policy / 安全策略

## Supported Versions / 支持的版本

| Version | Supported |
| ------- | --------- |
| 0.10.x  | ✅        |
| < 0.10  | ❌        |

Only the latest `main` branch and the current stable release receive security
updates. 仅最新的 `main` 分支与当前稳定版会收到安全更新。

## Reporting a Vulnerability / 报告漏洞

Please report security issues **privately** — do not open a public issue.

- Use GitHub Security Advisories: [Report a vulnerability](https://github.com/qiuqiukof-oss/Hesi/security/advisories/new)
- Or contact the maintainer via the repository owner's GitHub profile.

We aim to acknowledge reports within 72 hours. 我们力争在 72 小时内确认收到报告。

### Disclosure / 披露

- 漏洞披露流程见仓库根目录的 [`security.txt`](./security.txt)
  （同时由 `/.well-known/security.txt` 与 `/security.txt` 提供）。
- 目前**未设立现金奖励计划**（没有 bounty 预算），但会公开致谢披露者。
- 确认漏洞后会尽快修复、发布补丁版本并发布安全通告。

## Operational Notes / 运维安全提示

- Hesi can launch local CLI tools — including AI agents such as opencode /
  Claude / Codex — inside a browser-served terminal and control a browser via
  CDP. **Treat it like a local shell**: run it only on trusted networks or
  `localhost`, and do not expose the port publicly.
- Set `QCLI_ACCESS_TOKEN` (and preferably HTTPS) before exposing Hesi to any
  non-loopback network. See the "安全部署" section in [`README.md`](./README.md).
- Never commit `.env` or `.env.local`; only `.env.example` is tracked.
- 开源仓库不包含便携 Node（`node/`）、托盘原生二进制（`tray/traybin/`）、
  证书文件（`hesi-certs/*.pem`）以及第三方连接器/专家库（`vendor/`）。
  请在本机使用 `hesi-certs/gen-cert.bat` 生成自己的证书。
