# DSH 员工端访问边界（http 局域网部署）

> 适用：员工通过 `http://<局域网 IP>:4264` 访问内嵌 DSH 面板时的已知边界。
> 背景：Hesi 以同源反向代理（`/dsh-web/*` → `127.0.0.1:{dshPort}`，见
> `lib/dsh/web-proxy.js`）内嵌 DSH。局域网 IP 是浏览器眼中的
> **不可信 origin（非安全上下文）**——http + 非 localhost 会触发一系列
> 安全上下文限制，本文记录已处理的边界与运维建议。

---

## 1. 快速结论

| 边界 | 现象 | 状态 |
|---|---|---|
| `crypto.randomUUID` 缺失 | `crypto.randomUUID is not a function`，选工作区/保存设置报错 | ✅ 代理层已注入 polyfill |
| `crypto.subtle` 缺失（mesh） | `[mesh] 身份生成失败：WebCrypto 不可用` | ✅ 根治：https（见 §5），http 下无法 polyfill |
| COOP 头被浏览器忽略 | 控制台警告 `Cross-Origin-Opener-Policy header has been ignored` | ✅ 无害，无需处理 |
| WebSocket 首连失败 | `[web-runtime] connection lost, retry #N` | ✅ 瞬态重连，已修复握手透传 |
| 插件/事件流 404 | `GET /plugins/events` 404 | ✅ 已加 `/plugins/*` 回源 |
| 员工刷新/关闭页面拖垮服务 | 全服务崩溃，全员 `ERR_CONNECTION_REFUSED` | ✅ 已加连接中止防护 |

---

## 2. 安全上下文（不可信 origin）边界

浏览器把 `http://<局域网 IP>:<port>`（非 `localhost`、非 `https`）视为
**不可信 origin（potentially trustworthy = false）**，会禁用/忽略：

| API / 特性 | http 局域网 IP 下 | https 或 localhost 下 |
|---|---|---|
| `crypto.randomUUID()` | ❌ `undefined` | ✅ 可用 |
| `crypto.subtle`（WebCrypto） | ❌ `undefined` | ✅ 可用 |
| `crypto.getRandomValues()` | ✅ **可用**（不受限） | ✅ 可用 |
| `Cross-Origin-Opener-Policy` / `Cross-Origin-Resource-Policy` 头 | ⚠️ 被浏览器**忽略** | ✅ 生效 |
| `isSecureContext` | `false` | `true` |

DSH 前端（Vite 产物）大量使用 `crypto.randomUUID()`：
- 消息 ID、RPC ID（`dsh-client-connection`）
- **工作区目录选择**（`dsh-client-runtime`，每次选目录生成 fresh UUID）
- 会话 ID（`dsh-client-ui-conversation`）

→ 缺失时表现为「选工作区报错、设置页无法操作」。

### 已处理：代理层注入 polyfill

`lib/dsh/web-proxy.js` 对 DSH 的 HTML 响应注入 `<script>` polyfill：
缺失 `randomUUID` 时用 `getRandomValues`（所有上下文可用）实现标准 UUID v4。

- 仅在 `typeof crypto.randomUUID !== 'function'` 时生效，原生存在不覆盖；
- 注入位置在 `<head` 之前，先于 DSH 所有 JS 执行；
- 不修改 DSH 包（`@deepseek-ai/*`），DSH 升级零影响。

**运维注意**：若 DSH 前端将来改用其它安全上下文 API（如 `crypto.subtle`），
同样会在此场景失效——需在 `injectPolyfill` 处扩展或升级 Hesi 到 HTTPS。

---

## 3. COOP 头被忽略（无害，勿当错误处理）

经代理的 `/dsh-web/*` 响应会携带 Hesi helmet 注入的
`Cross-Origin-Opener-Policy: same-origin`。在 http 局域网 origin 下，
Chrome 打印：

```
The Cross-Origin-Opener-Policy header has been ignored, because the URL's
origin was untrustworthy. ... Please deliver the response using the HTTPS
protocol. You can also use the 'localhost' origin instead.
```

**这是警告不是错误**——浏览器因 origin 不可信而忽略该头，不影响任何功能。
无需修改代码。若想消除该警告，只能让员工走 https 或 localhost（见 §5）。

---

## 4. WebSocket 事件流

DSH 前端硬编码 `ws://{origin}/api/events.mux`、`/api/events.host`（事件流）。
经 Hesi 代理转发到 DSH 端口。

### 已处理的两类问题

1. **握手响应头透传**：`forwardUpgrade` 曾跳过 `connection` 头，导致浏览器收到
   不完整的 101 → 判定握手失败 → 前端 `[web-runtime] connection lost, retry #N`
   循环。现改为**完整透传**（`Connection: Upgrade` + `Upgrade: websocket` +
   `Sec-WebSocket-Accept` 原样转发）。
2. **连接中止防护**：员工刷新/关闭页面时，代理向已断开 socket `write` 会抛
   `ECONNABORTED`。Hesi 全局 `uncaughtException` 曾把它当 FATAL 优雅关停
   **整个服务**（全员 `ERR_CONNECTION_REFUSED`）。现：
   - `web-proxy.js`：`safeWrite()` + `guardUpgradeSockets()` 消化单条连接异常；
   - `server.js`：`uncaughtException` 对 `ECONNABORTED/EPIPE/ECONNRESET/
     ERR_STREAM_DESTROYED` 降级为非致命警告。

`retry #1` 出现在打开面板瞬间属正常（引擎启动竞态），指数退避重连后恢复；
持续递增的 `retry #N` 才需排查。

---

## 5. 建议：局域网部署用 HTTPS（mesh 加密的唯一解）

安全上下文限制的**根治方案**是让员工走 https（或 localhost）。Hesi 企业模式
支持内置 TLS。**mesh 通讯的身份生成依赖 `crypto.subtle`，http 局域网下
无法 polyfill（Ed25519/ECDH/AES-GCM 是浏览器原生实现），https 是唯一解。**

```bash
# .env
AUTH_MODE=enterprise
HOST=0.0.0.0                          # 让局域网同事可达
HESI_SSL_CERT=hesi-certs/server.pem   # mkcert 带 IP SAN 生成
HESI_SSL_KEY=hesi-certs/server-key.pem
HESI_HTTP_REDIRECT_PORT=80            # http 自动 301 到 https
```

- https 下 `crypto.randomUUID`、`crypto.subtle` 全部原生可用，polyfill 自动跳过；
- COOP 警告消失；
- mesh 加密通讯（依赖 WebCrypto secure context）可用。
- 代价：员工浏览器需信任 mkcert 根 CA（分发 `rootCA.pem` 安装）；
  未安装时首次访问点一次「高级 → 继续访问」即可——**实测即使证书不受信任，
  https 仍是安全上下文**（`isSecureContext: true`、`crypto.subtle` 可用），
  只是地址栏显示「不安全」。

### ⚠️ 落地时踩过的两个真实坑（2026-08-16 实测）

1. **`server-key.pem` 缺失 → https 静默回退 http**。`hesi-certs/server-key.pem`
   是私钥，`.gitignore` 刻意不入库（只留 `server.pem` 公钥证书）。新部署/换机后
   `hesi-certs/` 里只有 `server.pem`，server-factory 读不到 key → 启动日志打印
   `-> http://...` 并回退纯 http。此时员工访问 `https://<IP>:4264` 直接
   **TLS 握手失败进不去**（不是证书警告，是服务压根没起 https）。
   **修复**：用随包分发的 `hesi-certs/gen-cert.bat <服务器IP>` 重新生成
   （或直接 `mkcert -cert-file server.pem -key-file server-key.pem 127.0.0.1 localhost <IP>`，
   CAROOT 根 CA 已存在时无需 `-install`）。
2. **bash 环境残留 `HESI_HTTPS=0` / `HOST=127.0.0.1` 覆盖 .env**。dotenv 默认
   不覆盖已存在的环境变量——测试时 export 过 `HESI_HTTPS=0` 的 shell 里重启
   服务会一直回退 http；`HOST=127.0.0.1` 会让局域网同事连不上。
   **检查**：`env | grep -E "HESI_HTTPS|^HOST"`，干净启动用
   `env -u HESI_HTTPS -u HOST node server.js`。

### 判断 https 是否生效

```bash
# 启动日志应显示 https/wss
grep -E "listening|-> " server.log
#   Hesi listening on 0.0.0.0:4264
#   -> https://0.0.0.0:4264
#   -> WebSocket: wss://0.0.0.0:4264

# https 实测（局域网 IP 应为 secure context）
curl -sk https://127.0.0.1:4264/health   # 200 JSON
```

> 若内网受控、接受现状（polyfill 已覆盖 randomUUID），可维持 http——
> 仅 mesh 加密等依赖 `crypto.subtle` 的功能不可用（与 Hesi 自身在
> http 局域网下的限制一致，见 `lib/csp.js` 注释）。员工端会看到
> `[mesh] 身份生成失败：WebCrypto 不可用`——这是设计边界，不是 bug。

---

## 6. 相关文件

| 文件 | 职责 |
|---|---|
| `lib/dsh/web-proxy.js` | 同源反向代理：`/dsh-web/*` 静态、`/api/*` 回源、`/plugins/*` 回源、WebSocket 透传、CSP 剥离、randomUUID polyfill、连接中止防护 |
| `server.js` | 挂载代理/回源中间件、upgrade 转发钩子、`uncaughtException` 连接中止白名单 |
| `ws-handler.js` | upgrade 路由跳过 DSH 通道（`/dsh-web`、`/api/events.*`） |
| `lib/dsh/runtime.js` | DSH 子进程生命周期、`getActualPort()`（代理取端口） |
| `public/components/chat/side-panels.js` | iframe 指向同源 `/dsh-web/` |

## 7. 验证方法

```bash
# 1) polyfill 已注入：经代理的 HTML 应包含 randomUUID 脚本
curl -s http://127.0.0.1:4264/dsh-web/ | grep -c "randomUUID"

# 2) WebSocket 链路（101 握手完整）
node -e "const ws=require('ws');const s=new ws('ws://127.0.0.1:4264/api/events.mux');s.on('open',()=>{console.log('OK');s.close();process.exit(0)});s.on('error',e=>{console.log('FAIL',e.message);process.exit(1)})"

# 3) /plugins/events 回源（应返回 SSE 流而非 404）
curl -s --max-time 2 http://127.0.0.1:4264/plugins/events | head -c 80
```

员工端实测：局域网 IP 打开 DSH 面板 → 选工作区 → 设置各子选项，
应与 localhost 表现一致。
