---
name: inventory-ops
description_zh: 进销存（库存/采购/销售/调拨/盘点/组装/BOM/红冲/导入导出/报表）AI 助手标准操作流程 SOP。覆盖数据契约（金额一律「分」）、安全红线（只读+建草稿，绝不过账/作废/删除）、7 个 AI 工具用法、各业务场景标准步骤，以及 v0.9.x 修复后的正确行为（调拨均价 blend、负盘点流水符号、红冲完整回滚、单价按「分」入参）。
description: Inventory (stock/purchase/sales/transfer/stocktake/assembly/BOM/void/import-export/report) operation SOP for the AI assistant. Covers the cents contract, the read-only+draft safety boundary, the 7 AI tools, per-scenario flows, and post-fix behaviors (transfer avgCost blend, negative-stocktake movement sign, full void rollback, unitPriceCents in cents).
version: "1.0.0"
author: Hesi
---

# 进销存操作流程（Inventory Ops SOP）

本技能用于指导 AI 助手在 Hesi 进销存模块中正确、安全地执行操作。遵循本 SOP 可避免已修复的 4 类数字/逻辑缺陷复现。

## 0. 数据契约（铁律，违反会直接算错账）

- **金额一律以「分」(cents) 为单位存储与传递**。1 元 = 100 分。
  - `unitPriceCents` / `amountCents` / `avgCostCents` / `settleAmountCents` 都是「分」。
  - 向用户展示时除以 100：`(x / 100).toFixed(2)` 元。
- **`inventory_create_document` 的 `items[].unitPriceCents` 入参即「分」**，直接传分，**不要乘 100**（不要按「元」×100）。历史上因 AI 把「分」又 ×100，导致 `default` 仓库均价被放大 100 倍（如 90000 → 9000000）。
- **库存按仓库分键存储**：`product.stock[warehouseId] = { qty, avgCostCents }`。空仓键为 `''`（默认仓）。
- **移动加权平均**在每次入库时更新：新均价 = `(原数量×原均价 + 入库数量×入库单价) / (原数量 + 入库数量)`，结果四舍五入（保留整数分）。

## 1. 安全红线（不可逾越）

> AI 助手**只能读 + 创建草稿**，**绝不**直接调用过账/作废/删除。

- ✅ 允许：查库存、查预警、查报表、创建单据**草稿**（`status=draft`, `createdBy:'ai'`）、整理导入 CSV、视觉识别商品/生成特征。
- ❌ 禁止：过账（`/post`）、作废/红冲（`/void`）、删除单据/商品。这些必须由人工在进销存页面确认。
- 每次建单后必须明确告知用户：「草稿已创建，需人工在进销存页面确认后过账，AI 不会自动过账。」
- 审批：企业版中过账/作废/删除命中审批阈值会进入 pending，需老板（admin/leader）在审批面板批准；AI 不代办审批。

## 2. 可用的 AI 工具（inventory_*，共 7 个）

| 工具 | 用途 | 关键入参 |
|---|---|---|
| `inventory_query` | 自然语言查库存/成本；未命中列前 20 商品并附预警 | `question`（必填），`productName`（可选，自动从问题推断） |
| `inventory_low_stock` | 低库存预警清单（现存 ≤ 预警线 minStock） | 无 |
| `inventory_create_document` | 创建单据**草稿**（不过账，需人工确认） | `type`（必填），`items`（必填，含 productName+qty），`partnerName`/`warehouseId`/`date`/`remark` 可选 |
| `inventory_report` | 指定区间进销存汇总（期初/入/出/期末 + 金额） | `from`/`to`（YYYY-MM-DD，可选） |
| `inventory_prepare_import` | 把批量数据整理成标准可导入 CSV 并校验 | `kind`（product/partner/opening），`rows`（二维数组） |
| `inventory_identify_product` | 识别商品图片，返回 top-3 候选（置信度+匹配理由） | `imageUrl`（必填），`limit`（默认 3） |
| `inventory_generate_features` | 据图片生成视觉特征 key_features（≤6 条） | `imageUrl`（必填） |

支持的 `type`（以 `domain.DOC_RULES` 为准，常见）：`purchase_receipt`(采购入库)、`purchase_order`(采购订单)、`sales_out`(销售出库)、`sales_order`(销售订单)、`sales_return`(销售退货)、`purchase_return`(采购退货)、`transfer`(调拨)、`stocktake`(盘点)、`adjust`(其他调整)、`assembly`(组装)、`receipt`(收款)、`payment`(付款)。

- 收付款单（`receipt`/`payment`）不绑定商品，金额取 `amount`(元) 自动 ×100 或 `amountCents`(分)；明细 `unitPriceCents` 传「元」会被 ×100（仅收付款通道如此，商品单不要混用）。
- 建单明细上限 50 条；超过引导走 `inventory_prepare_import` 批量导入。

## 3. 标准操作流程（按场景）

### 3.1 查库存 / 查成本
- 优先用 `inventory_query`（用户问「X 还剩多少」「低于 50 的列出来」）。
- 返回结构：`仓 <wh>: <qty>（成本 <avgCostCents/100> 元）`。
- 不确定具体商品时，列出前 20 并附低库存预警，请用户确认。

### 3.2 低库存预警
- 用 `inventory_low_stock`。展示 `现存 / 预警线`。
- 若预警项多，可建议「创建采购订单草稿」补货（见 3.3）。

### 3.3 创建单据草稿
1. 解析意图 → 选 `type`。
2. 解析商品（`productName`/编码/条码）、数量、单价（分）、往来单位、仓库。
3. 调 `inventory_create_document`。AI 自动按 name/code/barcode 匹配商品；匹配不到明确报错。
4. **必须告知**：草稿 `<no>` 已建，金额 `<元>`，需人工确认过账。

> 调拨单需 `toWarehouseId`（目标仓）。盘点单 `stocktake` 用实际数量（可负，表示报损/盘亏）。组装单 `assembly` 只填成品行，BOM 配件自动展开扣减。

### 3.4 过账 / 审批（人工）
- AI 不执行。引导用户到进销存页面点「过账」；企业版超阈值会进审批，老板在「审批面板」批准后方真正过账。
- 过账影响：库存数量、移动加权平均成本、流水记录、应收应付账户。

### 3.5 作废 / 红冲（人工，必填原因）
- 红冲 = 用反向流水完整回滚原单对库存与成本的影响。
- AI 不执行；提醒用户：红冲必须填原因，且（企业版）需审批。

### 3.6 BOM 组装
- 先确认 BOM 已配置（`/boms` 或商品 BOM 页）。
- 组装单只列成品 + 数量；过账时系统按 BOM 自动扣配件库存，成品入库成本 = Σ配件成本 + 组装费（均摊到每件）。

### 3.7 盘点 / 库存调整
- 盘点单 `stocktake`：填实际数量。正差=盘盈入库，负差=报损出库。
- **负盘点（报损）正确行为**：过账后流水 `qty` 为正（方向 out），`unitCostCents` 为正（按原均价）；红冲后数量与均价**完整回到过账前**。

### 3.8 批量导入 / 导出
- 导入：用 `inventory_prepare_import` 整理 `kind=product|partner|opening` 的标准行 → 校验 → 输出 CSV → 用户在「进销存 → 批量导入」粘贴确认（`/import/preview` 预览、`/import/commit` 提交）。
- 导出：`/export?kind=product|partner|opening|document|movement` 下载 CSV（带 UTF-8 BOM，Excel 中文不乱码）。

### 3.9 报表 / 应收应付
- `inventory_report`（区间汇总）、`/reports/summary|sales|purchase|accounts`、`/dashboard`。
- 应收应付：`/reports/accounts` 含账龄 `agingByPartner(asOf)`。

### 3.10 视觉识别 / 特征
- `inventory_identify_product`：返回候选后**必须经人工确认**才能建单/挂图。
- `inventory_generate_features`：生成特征文本，由用户人工保存到商品档案；AI 不自动写库。

## 4. 已修复行为（建立本 SOP 时修正，AI 不得复现旧错）

| # | 缺陷（旧行为） | 正确行为（现已修复） |
|---|---|---|
| 1 | 调拨入**非空**仓：`toWh.avgCostCents = 原仓均价`（覆盖） | 加权 blend：`(目标仓原数量×原均价 + 调拨数量×原仓均价) / 总数量` |
| 2 | 负盘点流水 `qty`/`unitCost` 为负（符号错） | 流水 `qty` 为正（方向 out），`unitCost` 为正 |
| 3 | 红冲反向用原 `m.qty`/原符号，负盘点单红冲后数据更糟 | 红冲用 `Math.abs(m.qty)` 反向，数量与均价完整回滚 |
| 4 | AI 建单 `unitPriceCents` 被按「元」×100（均价放大 100 倍） | 入参即「分」，直接取整，不再 ×100 |

验证脚本：`scripts/inv_audit.mjs`（覆盖场景 1 调拨 blend / 场景 2 负盘点+红冲回滚 / 场景 3 组装成本一致），改完核心逻辑后重跑应全绿。

## 5. 常见错误（务必避免）
- 把 `unitPriceCents` 当「元」传；展示时忘了 ÷100。
- AI 自行调用过账/作废（越权红线）。
- 调拨/盘点/红冲忽略「按仓库分键」「移动加权平均」「符号方向」三件事。
- 用商品单的 `unitPriceCents` 传「元」（那是收付款通道的约定，勿混用）。
- 大批量（>50 行）硬塞 `inventory_create_document` 而非引导批量导入。

## 6. API 速查（人工/后端参考，AI 仅触发读与建草稿通道）
- 商品：`GET /api/inventory/products`、`POST /products`、`GET /products/stock`（快照）
- 草稿：`POST /api/inventory/documents`、`GET /documents/:id`、`PUT /documents/:id`
- 过账（人工）：`POST /documents/:id/post`；作废（人工）：`POST /documents/:id/void`
- 预警：`GET /alerts/low-stock`；流水：`GET /movements`
- 导入：`POST /import/preview`、`POST /import/commit`；导出：`GET /export?kind=`
- 报表：`GET /reports/summary|sales|purchase|accounts`、`GET /dashboard`
- 审批（老板）：`GET /approvals`、`POST /approvals/:id/approve|reject|cancel`
