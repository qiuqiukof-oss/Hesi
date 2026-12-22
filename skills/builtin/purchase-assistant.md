---
name: purchase-assistant
description_zh: AI 采购助理场景包——低库存自动生成采购建议草稿，bot 推送员工确认后过账。覆盖触发（定时任务/主动询问）、完整步骤（查低库存→查商品→建采购单草稿→确认过账）、数据准确保障（金额一律「分」、建议量=max(预警线-现存,0)、商品必须存在、只建草稿绝不过账）。
description: AI purchasing assistant scenario pack — low-stock auto-draft purchase documents, bot pushes for confirmation, then manual posting. Covers triggers, full steps (low-stock query → product query → draft purchase doc → confirm post), data accuracy guards (cents contract, suggested qty = max(minStock - onHand, 0), product must exist, draft-only never post).
tools:
  - inventory_low_stock
  - inventory_query
  - inventory_create_document
keywords:
  - 补货
  - 缺货
  - 库存不足
  - 采购建议
  - 采购单
  - 订货
  - 进货
  - 低库存
version: "1.0.0"
author: Hesi
---

# AI 采购助理（Purchase Assistant SOP）

本场景包用于指导 AI 助手完成「低库存 → 采购建议 → 人工确认过账」的完整采购执行闭环。**AI 只负责查数、建草稿、推建议；过账永远是人工动作**（网页确认或 bot 确认指令）。

## 一、触发方式

| 触发 | 场景 | 说明 |
|------|------|------|
| 定时任务（推荐） | 每日 8:30 低库存巡检 | 自动化模板调用 `inventory_low_stock`，AI 汇总后 bot 推送采购员 |
| 主动询问 | 采购员问「今天要补什么」 | 走「查低库存 → 出建议」流程 |
| bot 命令 | 微信发「采购建议」 | 同主动询问，回复推送到微信 |

## 二、标准步骤（严格按序）

### 步骤 1：查低库存清单
调用 `inventory_low_stock`（无需参数）。
- 输出：商品名/编码/现存数量/预警线（minStock）。
- **数据准确保障**：以工具返回为准，禁止编造或猜测库存数字。

### 步骤 2：逐项查商品详情（补建议量需要）
对低库存清单中每项调用 `inventory_query`（按 code 或 name）。
- 必须取到：`minStock`（预警线）、`maxStock`（上限，可选）、`purchasePriceCents`（采购价，分）。
- **数据准确保障**：商品查不到时如实报告「未找到商品 X」，不得臆造价格或库存。

### 步骤 3：计算建议采购量
```
建议量 = max(minStock - 当前现存, 0)
```
- 结果必须为正整数；若现存 ≥ 预警线则该项无需采购（跳过）。
- 如商品设了 maxStock，建议量再限制为 `min(建议量, maxStock - 当前现存)`，避免超量。

### 步骤 4：建采购单草稿（绝不过账）
调用 `inventory_create_document` 建**采购订单**草稿：
```
type: 'purchase_order'（采购订单，未到货先下单）
items: [{ productId, qty: 建议量, unitPriceCents: 采购价（分） }]
```
- **金额契约（最关键的数据准确保障）**：`unitPriceCents` 单位是**分**（1 元 = 100 分），**直接传分的整数，绝对不要 ×100 或按元传**（历史缺陷：×100 导致均价虚高 100 倍）。
- 每项明细：`qty > 0` 校验；价格优先用商品 `purchasePriceCents`，用户指定价才覆盖。
- 供应商（partnerId）如用户在对话中指定则填，否则留空由人工补。

### 步骤 5：推送确认（人工闸）
生成确认摘要并推送给采购员：
```
📦 采购建议（今日）
1. 无线鼠标：现存 80 / 预警 100 → 建议补 20 @ ¥45.00
2. 键盘：现存 30 / 预警 50 → 建议补 20 @ ¥120.00
草稿单号：PO-20260814-0001（未过账）
回复「确认过账 PO-20260814-0001」由人工过账，或「调整」修改数量
```
- **确认即人工**：AI 收到确认指令后只能提示「请在进销存页面过账」，AI 本身绝不过账。

## 三、安全红线（违反即失败）

0. **查询结果如实报告**——`inventory_low_stock` 返回空时如实说「无需要补货的商品」，**禁止断言「库存充足/无需处理」**（历史误报：仓库无货却回复库存充足，根因=未设预警线的无货商品未进清单，已修复）。
1. **绝不过账 / 作废 / 删除任何单据**——过账永远是人工动作（进销存页面或审批闸）。
2. **绝不编造数据**——库存/价格/预警线一律以工具返回为准；查不到就报告查不到。
3. **金额一律「分」**——所有金额入参/出参单位为分，不做元分混淆。
4. **只读优先**——能查不建，能建草稿不过账。
5. **超阈值升级**——建议总额超过 `approvalThresholdCents` 时，明确提示需老板审批，不自行继续。

## 四、已修复行为固化（2026-08-14 起生效）

| 场景 | 正确行为 |
|------|---------|
| 调拨入仓均价 | 移动加权 blend（目标仓原均价 + 调拨量加权），不覆盖 |
| 负盘点流水 | qty/unitCost 记正数（方向=out），红冲可完整回滚 |
| 红冲 | Math.abs(qty) 反向，数量与均价完整回滚 |
| AI 建单单价 | unitPriceCents 直接传「分」，不 ×100 |

## 五、API 速查

| 工具 | 用途 | 关键参数 |
|------|------|---------|
| `inventory_low_stock` | 低库存清单 | 无 |
| `inventory_query` | 查商品/库存 | `code` 或 `name` |
| `inventory_create_document` | 建单据草稿 | `type`、`items[{productId,qty,unitPriceCents}]` |

> 数据安全说明：本场景包声明的工具经服务端护栏校验（仅业务前缀可声明），执行时仍受 RBAC 权限与审批闸约束。
