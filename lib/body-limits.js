/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// ============================================================
// 分级请求体限额（P1-3：内存放大面收敛）
//
// 旧实现对**所有**路由统一 50MB：任意端点（含登录等低门槛面）都可被塞 50MB JSON，
// 少量并发即可把内存打满——一条低成本的拒绝服务路径。
// （早期注释曾以 /api/telemetry、bots webhook 为例，二者现已分别被全局 requireAuth
//   覆盖 / 不再注册，示例过时；机制与收紧动机不变。）
//
// 现在：默认 1MB；仅对确有大 payload 的业务端点（对话/上传/导入/知识库等）放开到 50MB。
// 回退旧行为：设 HESI_BODY_LIMIT=50mb（大小端点同值，等价于改动前）。
// ============================================================
const express = require('express');

/** 默认（收紧）限额——覆盖绝大多数配置类 / 控制类 JSON。 */
function bodyLimit() {
  return process.env.HESI_BODY_LIMIT || '1mb';
}

/** 大 payload 端点限额。 */
function largeBodyLimit() {
  return process.env.HESI_LARGE_BODY_LIMIT || '50mb';
}

// ⚠️ 按「真实请求路径」匹配，不是按挂载点：绝大多数 router 都挂在裸 '/api' 下
// （见 routes/index.js），挂载前缀根本区分不出业务。
// app.use(前缀) 的边界是 '/' 或串尾，故 '/api/workspace' 不会误伤
// '/api/workspace-nodes' —— 两者必须分别列出。
const LARGE_BODY_PATHS = Object.freeze([
  '/api/chat',             // 对话：base64 图片附件 + 长上下文（含 /chat/tools）
  '/api/upload',           // 文件上传
  '/api/upload-json',
  '/api/import',           // 数据导入
  '/api/import-raw',
  '/api/ingest',           // 知识库入库
  '/api/settings/import',  // 配置导入
  '/api/clis/batch-import',
  '/api/tables',           // 多维表格批量写入
  '/api/workspace',        // 工作区（长文档）
  '/api/workspace-nodes',  // 工作区节点内容
  '/api/memory',           // 记忆写入
  '/api/tools',            // AI 工具（write-file 等）
  '/api/plugins',          // 插件创建 / 市场安装
  '/api/plan',             // 计划执行（携带上下文）
  '/api/roundtable',       // 圆桌（多智能体上下文）
  '/api/agents',           // Agent 安装 / 配置
]);

/**
 * 在 app 上装配分级 body parser + 413 友好提示。
 * 必须在任何业务路由挂载**之前**调用。
 * @param {import('express').Express} app
 */
function applyBodyParsers(app) {
  const small = bodyLimit();
  const large = largeBodyLimit();

  app.use(LARGE_BODY_PATHS, express.json({ limit: large }));
  app.use(LARGE_BODY_PATHS, express.urlencoded({ extended: true, limit: large }));
  // 兜底小限额：body-parser 见 req._body 已置位会直接跳过，
  // 所以白名单路径不会被这里二次收紧。
  app.use(express.json({ limit: small }));
  app.use(express.urlencoded({ extended: true, limit: small }));

  // 413 友好提示：避免用户把「限额」误判成功能故障，并直接给出放开办法。
  app.use((err, req, res, next) => {
    if (err && (err.type === 'entity.too.large' || err.status === 413 || err.statusCode === 413)) {
      return res.status(413).json({
        error: '请求体过大',
        code: 'body-too-large',
        detail: `该端点请求体限额为 ${small}（大文件类端点为 ${large}）。`
          + '如确需更大，请设置环境变量 HESI_BODY_LIMIT 后重启服务。',
      });
    }
    return next(err);
  });
}

module.exports = { applyBodyParsers, bodyLimit, largeBodyLimit, LARGE_BODY_PATHS };
