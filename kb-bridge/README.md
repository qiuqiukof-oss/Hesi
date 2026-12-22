# KB-Bridge（知识库桥 + 定制化知识包）

行业无关的企业知识库桥接引擎，配合「定制化知识包（pack）」模板，让新行业/新客户只需填内容、不动引擎代码即可上线检索。零依赖、可离线、白标私有化交付。

当前状态：**M0 引擎 + M1 MCP(SSE) + M2 白标 Web UI / Docker + M2.5 冷启动行业包**，已可本地跑通检索，并已接入 Hesi（前端入口 + AI 感知）。

## 在 Hesi 中的接入方式（3 条路径）

KB-Bridge 是一个独立服务（默认 `http://127.0.0.1:8900`），与 Hesi 主进程解耦。Hesi 侧通过三种方式与它协作：

1. **前端入口（独立问答页）**：Hesi 侧边栏「工具区」在「内容工作区」按钮**紧邻右侧**新增 `📚 知识库桥` 按钮，点击在新标签页打开 KB-Bridge 白标 Web UI（`public/index.html` 的 `data-tool="kb-bridge"` + `public/app/sidebar.js` 的 case）。URL 可用 `window.KB_BRIDGE_UI_URL` 覆盖，默认 `http://127.0.0.1:8900`。
2. **AI 感知（内置工具，主通道）**：Hesi AI 助手注册了内置工具 `kb_search`（`routes/ai-tools/builtin/kb-bridge.js`，在 `routes/ai-tools/builtin/index.js` 的 `registerAll` 中注册）。用户问财税/行业 SOP/加盟/食安/会员营销等垂直问题时，AI 会调用 `/api/search` 取带出处的知识片段作答。该通道**不依赖 MCP 连接器是否启用**，最可靠。可用 `HESI_KB_BRIDGE_URL` 覆盖地址。
3. **MCP 连接器（外部客户端）**：KB-Bridge 同时以 SSE 形态注册为 Hesi 的 vendored MCP 连接器（`vendor/connectors/kb_bridge/mcp.json` + `connector-meta.json`，`type:"sse"`, `url:http://127.0.0.1:8900/mcp`），供其它兼容 MCP 的客户端接入，暴露 `kb_search / kb_fetch / kb_sync / kb_status` 四个工具。

> 注意：前端按钮与 `kb_search` 工具都要求 KB-Bridge 服务**正在运行**（见下方「运行」）。未运行时，按钮打开的页面会连接失败；`kb_search` 会明确提示「KB-Bridge 服务未启动」而不阻断对话。

## 目录结构

```
kb-bridge/
├── package.json
├── schema/
│   └── pack.schema.json        # 知识包元数据校验规范（scale 含 micro/small/medium/large/all）
├── lib/
│   ├── bm25.js                 # 零依赖 BM25 内核（提取自 Hesi index-store，MIT 署名）
│   ├── scanner.js              # 扫描 packs/，解析 pack.json + docs + faq
│   ├── local-scanner.js        # 扫描 sources/local 本地目录源（512+50 切片、防符号链接逃逸）
│   ├── enhance.js              # 同义词扩展（collectSynonyms / expandQuery）—— 差异化核心
│   ├── engine.js               # 聚合 packs+local，构建内存索引，search/fetch/sync/status
│   ├── license.js              # 许可软闸（v1）：超限告警、离线签名校验，绝不阻断启动
│   ├── parsers.js              # .md/.txt 内置；.pdf/.docx/.xlsx 可选依赖懒加载
│   ├── kbpack.js               # 知识包工具库（init/validate/lint/build/sign）
│   ├── mcp-server.js           # 零依赖 MCP SSE 服务器（initialize/ping/tools/list/tools/call）
│   └── server.js               # HTTP 服务：Web UI + /api/search + /mcp(SSE) + 品牌
├── bin/
│   ├── kbpack.js               # kb-pack CLI
│   └── kb-server.js            # kb-server 服务入口（构建索引 → 启动 → 轮询同步）
├── pack-template/              # 新包脚手架（kb-pack init 的源）
├── packs/
│   ├── sme-medium/             # 中型企业通用知识库（模拟，7 文档 + 12 FAQ）
│   ├── sme-small/              # 小型企业通用知识库（模拟，4 文档 + 8 FAQ）
│   ├── sme-micro/              # 微型企业通用知识库（模拟，4 文档 + 6 FAQ）
│   ├── tax-agency/             # 财税代账行业包（M2 深包，6 文档 + 20 FAQ + 术语/同义词/脚本/工作流）
│   └── restaurant/             # 餐饮连锁行业包（M2.5 冷启动证明，4 文档 + 10 FAQ）
├── webui/                      # 白标 Web UI（原生 ESM，无需构建）
│   ├── index.html / brand.json / assets/ / src/
├── scripts/
│   └── check-packs.js          # CI 校验所有 packs/
├── test/
│   ├── simulate.js             # 加载五包跑代表性查询的模拟测试（11 用例）
│   ├── mcp-smoke.cjs           # MCP(SSE) 握手/initialize/tools/list/tools/call 冒烟
│   └── eval/
│       ├── qrels.json          # 28+ 标注查询与相关文档
│       └── recall.js           # Recall@K 评测（验收：top-5 ≥ 0.7）
├── Dockerfile / docker-compose.yml
└── README.md
```

## 运行

从 Hesi 仓库根目录（脚本已注册）：

```bash
npm run kb:serve       # 启动 KB-Bridge 服务（默认 http://127.0.0.1:8900）
npm run kb:test        # 五包模拟检索测试（11 用例）
npm run kb:ci          # check-packs(5) + recall 评测，CI 门禁
npm run kb:eval        # 仅跑 Recall@K 评测
```

启动后：
- 浏览器打开 `http://127.0.0.1:8900` 即白标问答页；
- 在 Hesi 侧边栏点 `📚 知识库桥` 同样打开该页；
- 直接对 Hesi AI 提问财税/行业制度类问题，AI 会自动调用 `kb_search`。

### 环境变量（kb-server）

| 变量 | 默认 | 说明 |
|------|------|------|
| `KB_BRIDGE_HOST` | `127.0.0.1` | 监听地址 |
| `KB_BRIDGE_PORT` | `8900` | 监听端口 |
| `KB_BRIDGE_TOKEN` | 空 | 鉴权 token（生产必填；回环地址豁免） |
| `KB_BRIDGE_PACKS` | `<root>/packs` | 行业包目录 |
| `KB_BRIDGE_SOURCES` | `<root>/sources/local` | 本地目录源 |
| `KB_BRIDGE_DATA` | `<root>/data` | 索引/许可持久化目录 |
| `KB_BRIDGE_WEBUI` | `<root>/webui` | Web UI 目录 |
| `KB_BRIDGE_QNA` | 关 | 服务端生成式问答（置 `1` 开启，需自担密钥风险） |
| `KB_BRIDGE_LICENSE_MAX` | 不限 | 许可企业数上限 |
| `KB_BRIDGE_SYNC_MS` | `60000` | 本地源同步轮询间隔 |

Hesi 侧覆盖地址：`HESI_KB_BRIDGE_URL`（默认 `http://127.0.0.1:8900`）、前端 `window.KB_BRIDGE_UI_URL`。

## 设计要点

- **BM25 内核零依赖**，CJK unigram+bigram，k1=1.5/b=0.75，与 Hesi 检索基线一致。
- **知识包自描述**：`pack.json` 含 `scale`（micro/small/medium/large/all），检索可按企业规模/包隔离。
- **引擎与内容解耦**：新增行业 = `kb-pack init` + 填 docs/faq + `validate`，引擎代码不动。
- **同义词扩展（差异化核心）**：`enhance.js` 收集各包 `synonyms.json`，命中同义词组时把组内词并入查询 token（同义词算命中，不改打分权重）。
- **白标私有化**：Web UI 读 `brand.json`（名称/Logo/主色/免责声明），Docker 离线部署，`data/` 不入库。
- **许可软闸（v1）**：超限仅告警、离线签名校验，绝不阻断启动。
- **模拟数据全公开**：`packs/*` 均为虚构企业/行业制度，不含任何真实数据，可直接用于测试。

## 后续

- 检索增强：embedding 混合检索、`kb_qna` 服务端 RAG（当前 `KB_BRIDGE_QNA` 默认关）。
- 包市场：签名分发 + 在线更新（配合 `kbpack sign/build`）。
- 多租户：基于 `license` 的企业级隔离与配额。
