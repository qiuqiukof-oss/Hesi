---
title: Hesi 知识库桥（KB-Bridge）使用方式
---

# Hesi 知识库桥（KB-Bridge）使用方式

> KB-Bridge = Hesi 的企业知识库桥接引擎，独立服务（默认 `http://127.0.0.1:8900`），把企业文档变成可检索、可被 AI 调用的知识库。零依赖、可离线、白标私有化。

## 一、启动与停止

在 Hesi 仓库根目录执行：

```bash
npm run kb:serve    # 启动知识库桥服务（默认 http://127.0.0.1:8900）
npm run kb:test     # 五包模拟检索测试（11 用例）
npm run kb:ci       # 包校验 + Recall 评测（CI 门禁）
npm run kb:eval     # 仅跑 Recall@K 评测
```

- 启动后服务构建索引并开启每 60 秒的本地源同步轮询。
- 停止：Ctrl+C（前台）或结束对应进程。
- Docker 部署：`kb-bridge/` 下提供 Dockerfile / docker-compose.yml，可离线容器化运行。

## 二、三种使用方式（接入 Hesi）

### 1. 前端问答页（独立页）
- Hesi 侧边栏「工具区」→「**📚 知识库桥**」按钮，新标签页打开白标问答页。
- 或直接访问 `http://127.0.0.1:8900`。
- 页面上直接提问，返回带出处的知识片段。
- 地址可用 `window.KB_BRIDGE_UI_URL` 覆盖。

### 2. AI 助手自动检索（主通道）
- Hesi AI 内置工具 **`kb_search`**：问企业制度/行业规范/财税/加盟/食安等垂直问题时，AI 自动调用知识库检索并带出处作答。
- 该通道不依赖 MCP 连接器是否启用，最可靠。
- 地址可用环境变量 `HESI_KB_BRIDGE_URL` 覆盖（默认 `http://127.0.0.1:8900`）。

### 3. MCP 连接器（外部客户端）
- KB-Bridge 以 SSE 形态注册为 Hesi 的 vendored MCP 连接器，暴露 `kb_search / kb_fetch / kb_sync / kb_status` 四个工具，供其它兼容 MCP 的客户端接入。

> 注意：前端按钮与 `kb_search` 都要求 KB-Bridge 服务**正在运行**。未运行时按钮页面连接失败；`kb_search` 会提示「KB-Bridge 服务未启动」而不阻断对话。

## 三、知识库内容管理

### 本地源（日常加文档，推荐）
- 把文件丢进 `kb-bridge/sources/local/`（支持子目录），**60 秒内自动建索引，无需重启**。
- 支持 `.md` / `.txt`（内置）；`.pdf` / `.docx` / `.xlsx` 需先 `npm i pdf-parse mammoth xlsx` 启用。

### 知识包（行业/专题方案）
- `kb-pack init <包名>` 建脚手架 → 填 `docs/` + `faq.json` + `synonyms.json` → `kb-pack validate` 校验 → 放入 `packs/`。
- 知识包带 `scale`（micro/small/medium/large/all）分级，可签名分发（`kb-pack build/sign`）。
- **注意：packs/ 在服务启动时构建索引，新增/修改包后需重启服务。**

### 同步与索引
- 本地源：每 60 秒轮询（`KB_BRIDGE_SYNC_MS` 可调）。
- 索引持久化：`kb-bridge/data/index.json`（运行态文件，可随时重建）。
- 检索切片：512 字符/块、50 字符重叠；BM25 中文 unigram+bigram 打分；同义词自动扩展（各包 `synonyms.json`）。

## 四、常用配置（环境变量）

| 变量 | 默认 | 说明 |
|------|------|------|
| `KB_BRIDGE_HOST` | `127.0.0.1` | 监听地址 |
| `KB_BRIDGE_PORT` | `8900` | 监听端口 |
| `KB_BRIDGE_TOKEN` | 空 | 鉴权 token（**生产必填**；回环地址豁免） |
| `KB_BRIDGE_PACKS` | `<root>/packs` | 知识包目录 |
| `KB_BRIDGE_SOURCES` | `<root>/sources/local` | 本地目录源 |
| `KB_BRIDGE_DATA` | `<root>/data` | 索引/许可持久化目录 |
| `KB_BRIDGE_WEBUI` | `<root>/webui` | Web UI 目录 |
| `KB_BRIDGE_QNA` | 关 | 服务端生成式问答（置 `1` 开启，需自担密钥风险） |
| `KB_BRIDGE_LICENSE_MAX` | 不限 | 许可企业数上限 |
| `KB_BRIDGE_SYNC_MS` | `60000` | 本地源同步轮询间隔 |
| `HESI_KB_BRIDGE_URL` | `http://127.0.0.1:8900` | Hesi 侧覆盖地址 |

## 五、白标与品牌

- Web UI 读 `webui/brand.json`（名称/Logo/主色/免责声明），可改品牌后私有化交付。
- 许可软闸（v1）：超限仅告警、离线签名校验，**绝不阻断启动**。

## 六、注意事项

1. **生产环境务必设置 `KB_BRIDGE_TOKEN`**（回环豁免，局域网访问需要）。
2. 服务未运行时前端按钮与 AI 检索不可用，但**不影响 Hesi 其它功能**。
3. 模拟数据包（packs/sme-*、tax-agency、restaurant）为虚构内容，可直接用于测试。
4. 符号链接不跟随、越界路径自动跳过（安全防护）；隐藏文件（`.` 开头）不索引。
5. 新增行业知识 = `kb-pack init` + 填内容即可，无需改引擎代码。
6. `kb-bridge/data/index.json` 是运行态文件（启动重建），提交代码前无需入库。
