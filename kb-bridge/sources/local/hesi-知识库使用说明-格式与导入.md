---
title: Hesi 知识库（KB-Bridge）支持格式与导入方式
---

# Hesi 知识库（KB-Bridge）支持格式与导入方式

> Hesi 的知识库 = 独立运行的 KB-Bridge 服务（默认 `http://127.0.0.1:8900`），企业文档经索引后可供 AI 检索作答。

## 一、支持的文件格式

| 格式 | 是否支持 | 说明 |
|------|---------|------|
| `.md`（Markdown） | ✅ 内置 | 支持 frontmatter（`---title---`），标题取 frontmatter 或文件名 |
| `.txt`（纯文本） | ✅ 内置 | 标题取文件名 |
| `.pdf` | ⚠️ 需启用 | 需安装可选依赖 `pdf-parse` 后才解析；未装则跳过并告警 |
| `.docx`（Word） | ⚠️ 需启用 | 需安装可选依赖 `mammoth` |
| `.xlsx`（Excel） | ⚠️ 需启用 | 需安装可选依赖 `xlsx` 或 `exceljs`，每个 sheet 拆为一段 |
| `.doc` / `.ppt` / `.csv` 等其它 | ❌ 不支持 | 扫描时直接跳过 |

> 启用可选依赖：在 `kb-bridge/` 目录执行 `npm i pdf-parse mammoth xlsx`，重启服务生效。

## 二、导入方式（3 种）

### 方式 1：丢文件到本地源目录（推荐，最简单）
- 把文件放到 `kb-bridge/sources/local/`（支持子目录递归）。
- 服务每 60 秒自动扫描同步（`KB_BRIDGE_SYNC_MS` 可调），**无需重启、无需手动操作**。
- 适用于日常补充文档。

### 方式 2：定制化知识包（行业/专题包）
- 用 `kb-pack` CLI 创建：`kb-pack init <包名>` 生成脚手架，把文档放入 `docs/`、FAQ 填入 `faq.json`、同义词写入 `synonyms.json`。
- `kb-pack validate` 校验 → 放到 `kb-bridge/packs/` 下。
- 适用于行业方案（如财税、餐饮）或正式知识库产品，支持 scale 分级与签名分发。
- 注意：**packs/ 在服务启动时构建索引，新增/修改包后需重启 kb-bridge 服务**。

### 方式 3：MCP 工具触发同步
- 通过 MCP 连接器暴露的 `kb_sync` 工具手动触发同步（外部客户端场景）。

## 三、使用方式（3 条通路）

1. **Hesi 侧边栏「📚 知识库桥」按钮** → 打开白标问答页（http://127.0.0.1:8900），直接提问检索。
2. **Hesi AI 助手内置 `kb_search` 工具**（主通道）：向 AI 提问行业制度/规范类问题，AI 自动调用知识库检索并带出处作答，不依赖 MCP 连接器是否启用。
3. **MCP 连接器**：以 SSE 形态暴露 `kb_search / kb_fetch / kb_sync / kb_status` 四个工具，供其它 MCP 客户端接入。

## 四、注意事项

1. 服务未运行时：前端按钮打开的页面会连接失败；AI 的 `kb_search` 会提示「KB-Bridge 服务未启动」而不阻断对话。
2. 启动命令（Hesi 仓库根目录）：`npm run kb:serve`（默认 127.0.0.1:8900）；测试 `npm run kb:test`。
3. 检索切片：每 512 字符切块、50 字符重叠，BM25 中文 unigram+bigram 打分。
4. 符号链接不跟随、越界路径自动跳过（安全防护）。
5. 隐藏文件（`.` 开头）不索引；索引持久化在 `kb-bridge/data/index.json`。
6. 环境变量：`KB_BRIDGE_SOURCES`（本地源目录，默认 sources/local）、`KB_BRIDGE_PACKS`（知识包目录）、`KB_BRIDGE_TOKEN`（鉴权，生产必填；回环地址豁免）、`KB_BRIDGE_SYNC_MS`（同步间隔）。
