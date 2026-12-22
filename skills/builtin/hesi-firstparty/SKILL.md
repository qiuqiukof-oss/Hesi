---
name: hesi-firstparty
description_zh: Hesi 内置一方功能调用手册：多维表格(Bitable)、内容工作区(Workspace)、Agnes 创作台(图像/视频生成)、Mesh 加密通讯。含真实 REST 端点与调用示例，供需要读写这些 Hesi 自身数据时检索。
description_en: How to call Hesi's own first-party features (Bitable, Content Workspace, Agnes image/video generation, Mesh) via REST/tools, with real endpoints and examples.
version: "1.0.0"
author: Hesi
---

# Hesi 内置一方功能调用手册

本手册覆盖 Hesi **自身**的四项功能如何由 AI 直接调用（非外部连接器/技能市场）。

## 0. 获取服务地址
- 优先调用 `get_self_info` 工具获取 `baseUrl`（默认 `http://127.0.0.1:4264`）。
- 下文以 `$BASE` 指代该地址；调用统一走内置 `exec_terminal` 工具执行 `curl`。

## 1. 多维表格 (Bitable)
结构化数据表：建表、CRUD 记录、表内全文检索（BM25）。
- 列出所有表：`GET $BASE/api/tables`
- 创建表：`POST $BASE/api/tables`，body `{"name":"...","fields":[...]}`
- 读取记录：`GET $BASE/api/tables/:id/records`
- 新增记录：`POST $BASE/api/tables/:id/records`，body `{"fields":{"列名":"值"}}`
- 更新/删除记录：`PUT/DELETE $BASE/api/tables/:id/records/:rid`
- 表内搜索（BM25 对一行所有单元格打分）：`GET $BASE/api/tables/:id/search?q=关键词`
- 调用示例：
  `curl -s "$BASE/api/tables" | head -c 2000`

## 2. 内容工作区 (Content Workspace)
长期内容资产：文档与知识图谱节点，支持检索、关联、导出。
- 入口信息：`GET $BASE/api/workspace`
- 内容节点（文档/知识图谱）：
  - 列表：`GET $BASE/api/workspace-nodes`
  - 搜索：`GET $BASE/api/workspace-nodes/search?q=关键词`
  - 读取节点：`GET $BASE/api/workspace-nodes/:id`
  - 读写节点内容：`GET/PUT $BASE/api/workspace-nodes/:id/content`
  - 创建/更新节点：`POST/PUT $BASE/api/workspace-nodes/:id`
  - 标签/关联：`GET $BASE/api/workspace-nodes/:id/tags`、`GET $BASE/api/workspace-nodes/:id/links`
  - 导出 PPTX：`GET $BASE/api/workspace-nodes/:id/export-pptx`
- 注意：`/api/workspaces`（复数）是**团队工作区**，属另一套，勿混淆。
- 具体子路径以实际路由为准，先 `GET` 探测而非臆测字段。

## 3. Agnes 创作台 (图像/视频生成)
已有专用工具，直接调用，无需 REST：
- 生成图片：`generate_image`（参数 prompt / size / quality / negativePrompt）
- 生成视频：`generate_video`（参数 prompt / style / numFrames / frameRate）
- 未配置 `AGNES_API_KEY` 时如实告知用户，不要伪造或编造生成结果。

## 4. Mesh 加密通讯
P2P 端到端加密通讯/协同网络，由 Hesi 内部 Mesh 协议栈处理。
- 当前无独立 REST 入口，AI 暂不能直接调用；可在对话中提示用户「在 Mesh 中发起/同步」。
- 后续版本将提供专用接口。
