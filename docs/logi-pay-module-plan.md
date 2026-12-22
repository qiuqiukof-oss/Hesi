# 物流 + 收支一体化模块 · 实施规划（优化版 v2）

> 状态：v2 优化定稿，已对齐团队决策 + 代码探针核实，可开工  
> 日期：2026-08-19  
> 关联项目：Hesi（Hesi-0.9.8-DSH）  
> 参考基线：桌面 `独立站.md`（团队讨论定稿）+ 代码探针 q1–q3 核实  
> 形态：A（单商家插件）+ 预留 B（多租户）扩展点

---

## 一、与初版（v1）的关键差异（先看这里）

v1 是纯架构分析稿，v2 用团队定稿 + 代码事实修正了以下判断：

| # | v1 初版 | v2 优化（依据） |
|---|---|---|
| 1 | 渠道矩阵含 **PayPay**（日本 QR，P3 实现） | **PayPay 完全砍掉**，不在 adapters 占位（避免误调） |
| 2 | **PayPal** P3 完整实现（2–3 周，含 dispute） | **PayPal P3 仅 stub**：Orders+Payouts 骨架 + Webhook cert 占位，dispute 不开发 |
| 3 | 未强调 core 依赖边界 | **core 零依赖硬规则**：禁 express/knex/axios/node-fetch/Hesi 内部 import；logger/httpClient/configStore 由构造器注入（q3 已验证 Hesi 无 axios/node-fetch，注入成立） |
| 4 | 物流/支付接口用伪代码描述 | **适配器契约终版**：`static capabilities` 枚举 + `Result<T>` 错误码 + `healthCheck(config)` |
| 5 | "AI 只建草稿"一句话 | **ERP 联动状态机终版**：DRAFT→…→CHANNEL_CALLBACK→VERIFIED→POSTED + CANCELLED（终态）+ RETRYING（q1 确认 `/approve` 真执行过账） |
| 6 | 多币种未定义 | **本位币 CNY，交易日固定汇率**，无实时汇率服务 |
| 7 | 路线图偏工期估算 | **P0 拆 6 项 + TDD 里程碑**：`node core/index.js` 跑过全量单测、零 Hesi 依赖 |

---

## 二、核心决策（已对齐）

### 2.1 形态与租户
- **一期只做 A（单商家）**，`ConfigAdapter` / `StorageAdapter` 签名带 `tenantId?: string | null`，P0 传 `null`；P5 再切分存储。
- **PayPal**：P3 仅 stub。`**PayPay**：完全砍掉。
- **物流主备**：快递鸟（主）+ 快递100（备），P1 先跑通快递鸟。

### 2.2 依赖隔离硬规则（core/）
```
core/ 允许：
  ✅ JS/TS 标准库（crypto、url、path、http）
  ✅ 纯函数工具（Result<T>、Error subclass）
  ✅ 接口声明（.d.ts）

core/ 禁止：
  ❌ express、knex、mariadb、axios、node-fetch
  ❌ Hesi 内部模块路径 import
  ❌ 任何 Node.js builtin 之外的 package

core/ 运行时注入（由插件壳构造器传入）：
  ✅ logger      → new Core({ logger, httpClient, configStore })
  ✅ httpClient  → 透传各 adapter（mock 友好，nock 可替）
  ✅ configStore → 通过 ConfigAdapter 接口注入
```
> **q3 代码核实**：Hesi 根 `package.json` dependencies 仅有 `express/ws/dotenv/multer/...`，**无 axios、无 node-fetch**（optional 也只在 edge-tts/node-pty/playwright）。故 core 坚持零依赖、由插件壳注入 httpClient 是正确且可落地的。

### 2.3 适配器契约（终版）
```typescript
interface PaymentChannel {
  static capabilities: {
    supportsRefund: boolean;
    supportsBatchPayout: boolean;
    currencies: string[];            // ISO 4217
    callbackFormat: 'webhook' | 'sse';
    requiresMerchantCert: boolean;
  };
  createCollection(order):  Promise<Result<{ payUrl?: string; qrData?: string; prepayId?: string }>>;
  createPayout(payout):     Promise<Result<{ batchId: string; status: string }>>;
  queryPayment(id):         Promise<Result<{ status: string; paidAt?: string; amount: number }>>;
  refund(refund):           Promise<Result<{ refundId: string; status: string }>>;
  verifyCallback(body, sig): boolean;
  parseCallback(body):      { outTradeNo: string; status: string; amount: number };
  healthCheck(config):      Promise<boolean>;   // P5 自助开通探活
}
interface LogisticsChannel {
  static capabilities: { supportsWaybill: boolean; supportsTrack: boolean; supportsSub: boolean };
  recognize(trackingNo):  Promise<Result<string>>;                       // shipperCode
  createShipment(order):  Promise<Result<{ waybillNo: string; printUrl: string }>>;
  queryTrack(trackingNo): Promise<Result<Array<{ time: string; status: string; location: string }>>>;
  subscribe(trackingNo):  Promise<Result<void>>;
  healthCheck(config):    Promise<boolean>;
}
```

### 2.4 ERP 联动状态机（终版）
```
DRAFT → AWAITING_REVIEW → SUBMITTED → CHANNEL_CALLBACK → VERIFIED → POSTED
   ↓                                              ↕
CANCELLED（终态，不可逆转为 DRAFT，须重新生成草稿）
RETRYING（非终态，防抖窗口内重试，超时进入 CANCELLED）
```
- **回调验签后只能写 VERIFIED**，过账仍走人工 `/approve` 路由，防 webhook 伪造直接动账。
- AI 只建草稿，过账需人工确认（沿用 Hesi 现有安全模型）。

### 2.5 多币种 / 汇率
- ERP 本位币固定 **CNY**。
- 外币交易按「交易日固定汇率」折算入账，不做实时汇率服务。
- 汇率来源：人行中间价 / 第三方支付平台汇率，写死入账，后续不支持追溯调整。

---

## 三、代码探针核实（q1–q3，已解决）

参考文档第八章列 3 个待确认探针，现用代码事实全部闭合：

### q1：`/approve` `/reject` 路由参数与返回结构
- `routes/inventory/index.js:704` `POST /approvals/:id/approve` → `approvals.approve(req.params.id, { by, reason: (req.body||{}).reason })`
- `:712` `POST /approvals/:id/reject` → `approvals.reject(..., { by, reason: reason||'驳回' })`
- `lib/approvals.js:220` `approve()` 返回 `{ ok:true, approval:{ ...rec, status:'approved', reason, result } }`；`:226` `applyApproval(action, params)` **真实执行动作**
- `:232` `reject()` 返回 `{ ok:true, approval:{ ...rec, status:'rejected', reason } }`
- **结论**：统一响应形态为 `{ ok, approval:{...rec, status, result?} }`（非 `{success,draftId,nextStatus}`）。logi-pay 的"回调写 VERIFIED 草稿 → 建审批记录 → 人工 /approve 执行过账"可直接挂到 `approvals` 机制上，`applyApproval` 即 POSTED 落点。**无需自建审批**，复用既有 `lib/approvals.js`。

### q2：kb_bridge 是否已有 healthCheck / secretVault
- `vendor/connectors/kb_bridge/` 仅含 `connector-meta.json` + `mcp.json`，**无任何本地 JS 实现**。
- `mcp.json` 是 SSE 代理：`url: http://127.0.0.1:8900/mcp`（连外部知识库服务）。
- **结论**：kb_bridge 无本地 healthCheck、无本地 secretVault（凭证经 env/.env 流向外部服务，Hesi 不在本地落库）。logi-pay 的 P5 凭证加密保险库（AES-256-GCM，密钥由 env 注入）+ healthCheck 须**自建**，无可复用基础设施。

### q3：Hesi 根 package.json 是否有 axios / node-fetch
- 见 2.2 结论：无。core 零依赖 + httpClient 注入成立。

---

## 四、目录结构（落地产物）

```
plugins/logi-pay/                 # Hesi 插件壳（插拔实体）
├── plugin.json                   # 声明 routes / ui / aiTools（照 agnes-ai）
├── handlers/proxy.js             # 转发到 core，持有 Hesi 上下文 + 注入 httpClient/configStore
├── ui/panel.js                   # 商家操作面板（查物流 / 收款码 / 付款）
└── ai-tools.js                   # AI 工具注册（logistics_query / payment_create）

core/                             # 独立内核（零依赖，可单独 require / 部署 / 给小程序复用）
├── package.json                  # dependencies: {}（零依赖）
├── index.js                      # ChannelRegistry + Core 构造器（注入 logger/httpClient/configStore）
├── types.ts                      # Result<T> / ChannelError / Logger / HttpClient / ConfigAdapter / StorageAdapter
├── adapters/
│   ├── payment/
│   │   ├── wechat-pay.js         # V3 Native/转账/退款 + RSA2048+AES-256-GCM
│   │   ├── alipay.js             # 当面付/RSA2
│   │   └── paypal.js             # P3 stub：Orders+Payouts 骨架 + Webhook cert 占位（dispute 不开发）
│   └── logistics/
│       ├── kdniao.js             # 主：EBM_TrackRealTimeInfo / EBM_OrderSend / EBM_Subscribe
│       └── kuaidi100.js          # 备：P1 仅查询，面单/订阅 stub
├── store/adapter.js              # StorageAdapter 接口（tenant 命名空间）
└── config/adapter.js             # ConfigAdapter 接口（凭证保险库，P5 加密）
```

---

## 五、分阶段路线图

| 阶段 | 内容 | 交付物 | 工期 | 难度 |
|---|---|---|---|---|
| **P0 内核骨架** | 零依赖 core + types + Config/Storage 接口 + ChannelRegistry + 全量单测（nock mock） | `core/` 可 `node core/index.js` 跑过单测、零 Hesi 依赖 | 1 周 | ★☆☆☆☆ |
| **P1 物流** | 快递鸟（查询+面单+订阅）+ 快递100（备，仅查询）；与 ERP 出库单联动回填运单号 | 物流查询/一键发货可用 | 1–2 周 | ★★☆☆☆ |
| **P2 国内支付** | 微信 V3 + 支付宝；与应收应付联动（回调→VERIFIED 草稿→/approve→POSTED） | 一键收款/付款可用 | 2–3 周 | ★★☆☆☆ |
| **P3 国际支付** | PayPal stub（Orders+Payouts+Webhook cert 占位）；**无 PayPay** | 跨境骨架占位 | 1 周 | ★★☆☆☆ |
| **P4 插件壳** | plugin.json + handlers + UI 面板 + aiTools（照 agnes/kb_bridge） | Hesi 内可插拔启用 | 1–2 周 | ★★☆☆☆ |
| **P5 多租户/一键开通** | tenant 维度 Config/Storage；AES-256-GCM 凭证保险库；healthCheck 探活自助开通 | 多商家 SaaS 形态 | 2–4 周 | ★★★★☆ |

### P0 任务清单（6 项，TDD 驱动）
1. `core/package.json`：零依赖骨架（jest + nock + typescript devDeps）。
2. `core/types.ts`：统一错误码 `ChannelError` + `Result<T>` + `Logger`/`HttpClient`/`ConfigAdapter`/`StorageAdapter`。
3. `ConfigAdapter` 接口 + `MemoryConfigStore`（tenantId 命名空间，P0 传 null）。
4. `ChannelRegistry`（`registerPaymentChannel` / `registerLogisticsChannel`，注册时断言 `static capabilities` 合法）。
5. `adapter-contract.spec.js`：nock mock 微信/支付宝/快递鸟/快递100，覆盖支付 6 方法 + 物流 4 方法的签名校验、错误码契约、超时边界；返回值必须符合 `Result<T>`。
6. `plugins/logi-pay/plugin.json` 骨架（照 `plugins/agnes-ai/`）。

**P0 里程碑**：`node core/index.js` 跑过全部单测，且不依赖任何 Hesi 模块。

---

## 六、安全与合规底线

1. **AI 只建草稿、过账需人工**：物流下单/支付转账由 AI 发起草稿，实际执行走 `/approve`。
2. **回调验签强制**：`verifyCallback` 在写入 VERIFIED 前必须过签，防伪造通知。
3. **密钥隔离**：商家凭证与平台代码分离，按 tenant 加密存储（P5）。
4. **审计留痕**：所有下单/收款/退款写 append-only 流水（复用 inventory ledger）。
5. **状态机不可逆**：CANCELLED 终态不可逆转为 DRAFT。

---

## 七、开放决策点（v2 剩余）

v1 初版的 7 个待讨论点，多数已在 `独立站.md` 定稿，仅余以下需团队拍板：

| # | 决策点 | v1 状态 | v2 建议 |
|---|---|---|---|
| D1 | 目标形态 | 已定：一期 A 单商家 | 维持 A，P5 再评估 B |
| D2 | 渠道优先级 | 已定：砍 PayPay、PayPal 降级 stub | 维持 |
| D3 | 凭证托管（自管 vs 平台代管） | 部分定：P5 自建 AES-256-GCM 保险库 | 维持自建（q2 确认无现成设施） |
| D4 | ERP 联动深度 | 已定：复用 `lib/approvals.js`（q1 确认） | 维持，不重复造审批 |
| D5 | 多币种 | 已定：CNY 本位币 + 固定汇率 | 维持 |
| D6 | 电子面单打印方案（浏览器直打 vs 服务端生成 PDF） | **未定** | 建议 P1 先返回 printUrl，前端 iframe 预览打印 |
| D7 | 微信支付是否需 JSAPI（小程序形态） | **未定** | 仅 Hesi Web 控制台则 Native 扫码即可；若做小程序再补 JSAPI |

---

## 八、修订记录

| 日期 | 说明 |
|---|---|
| 2026-08-19 | v1 初版：基于 Hesi 架构分析 + 渠道（含 PayPal/PayPay）规划 |
| 2026-08-19 | 团队定稿（桌面 `独立站.md`）：砍 PayPay、PayPal 降级 stub、core 零依赖硬规则、状态机、Result 契约、多币种 |
| 2026-08-19 | **v2 优化**：合并定稿决策；代码核实 q1（/approve 真执行，复用 lib/approvals）、q2（kb_bridge 无本地 healthCheck/secretVault）、q3（Hesi 无 axios/node-fetch，core 零依赖成立）；新增 P0 6 任务 TDD 里程碑与开放决策点 D6/D7 |
