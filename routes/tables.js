/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE details.
 */

// @ts-check
// ============================================================
// 多维表格（Bitable）REST 路由
//
// - 数据表 CRUD：GET/POST /tables，GET/PUT/DELETE /tables/:id
// - 记录 CRUD：GET/POST /tables/:id/records，PUT/DELETE /tables/:id/records/:rid
// - 语义搜索：GET /tables/:id/search?q=
// - NL 智能体（P1：仅 加行/查询）：POST /tables/:id/agent
//
// 纯 REST，不挂载 WS 广播（实时同步留 P2）。与现有 chat/bots/plan 互不耦合。
// ============================================================
'use strict';

const express = require('express');
const { randomUUID } = require('crypto');
const store = require('../lib/table-store');
const audit = require('../lib/audit');
const { chat } = require('../lib/llm-provider/provider-client');
const { getAllConfigs, getProviderDef } = require('../lib/llm-provider/provider-config');

// 从 LLM 文本里抠出第一个 JSON 对象（兼容 ```json 围栏）。
function extractJSON(text) {
  if (!text) return null;
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1] : text;
  try {
    return JSON.parse(candidate.trim());
  } catch {
    // 找不到完整对象时，尝试抓第一个 { ... }
    const m = candidate.match(/\{[\s\S]*\}/);
    if (m) {
      try { return JSON.parse(m[0]); } catch { /* ignore */ }
    }
    return null;
  }
}

// 表格实时协作开关：HESI_TABLES_REALTIME=0 关闭（默认开）。关闭后退回手动刷新。
const TABLES_REALTIME = process.env.HESI_TABLES_REALTIME !== '0';

// ── AI Agent 破坏性 schema 操作的强制审批闸 ──
// 未确认不执行（同 detectSensitiveHostWrite 的强制审批思路）：LLM 请求
// create_table/add_field/alter_field/delete_field 时服务端只暂存 pending
// action 并返回一次性 approvalToken；前端 confirm 后带 token 重放，服务端
// 校验（token 有效 + 表匹配 + 一次性）后执行暂存的操作，客户端无法改参。
const SCHEMA_ACTIONS = new Set(['create_table', 'add_field', 'alter_field', 'delete_field']);
const APPROVAL_TTL_MS = 5 * 60 * 1000; // 5 分钟未确认自动失效
/** @type {Map<string, {tableId:string, action:string, cmd:object, createdAt:number}>} */
const pendingApprovals = new Map();

function isExpiredApproval(p) {
  return Date.now() - p.createdAt > APPROVAL_TTL_MS;
}

function describeSchemaAction(table, cmd) {
  const tbl = table ? table.name : '?';
  const f = cmd.field || {};
  switch (cmd.action) {
    case 'create_table': {
      const fs = (cmd.fields || []).map((x) => `${x.name}[${x.type || 'text'}]`).join('、') || '无字段';
      return `新建表格「${cmd.name || '未命名表格'}」（字段：${fs}）`;
    }
    case 'add_field':
      return `在「${tbl}」新增字段「${f.name || '?'}」[${f.type || 'text'}]`;
    case 'alter_field':
      return `修改「${tbl}」字段「${f.name || f.id || '?'}」的属性（改名/类型/选项）`;
    case 'delete_field':
      return `⚠ 从「${tbl}」删除字段「${f.name || f.id || '?'}」及其全部数据（不可恢复）`;
    default:
      return `执行 ${cmd.action}`;
  }
}

// 执行已审批的 schema 操作（仅在此处调用；确认请求不调 LLM，直接执行暂存 cmd）
async function execSchemaAction(tableId, cmd) {
  switch (cmd.action) {
    case 'create_table':
      return { action: 'create_table', table: store.createTable({ name: cmd.name, fields: cmd.fields }) };
    case 'add_field':
      return { action: 'add_field', table: await store.addField(tableId, cmd.field || {}) };
    case 'alter_field':
      return { action: 'alter_field', table: await store.alterField(tableId, cmd.field || {}, cmd.patch || {}) };
    case 'delete_field':
      return { action: 'delete_field', table: await store.deleteField(tableId, cmd.field || {}) };
    default:
      return null;
  }
}

// 构造给 LLM 的 schema 描述
function schemaText(table) {
  const fields = (table.fields || []).map((f) => {
    let extra = '';
    if (f.type === 'singleSelect' || f.type === 'multiSelect') {
      extra = `（可选值：${(f.options || []).join('/') || '自定义'}）`;
    }
    return `- ${f.name} [${f.type}]${extra}`;
  });
  return fields.length ? fields.join('\n') : '（暂无字段，请先用「加字段」或更新表结构）';
}

// 枚举真实可用的 provider：云端已配置 / 本地被用户显式配置过 / 自定义已配置
function listUsableProviders() {
  const defs = [];
  try {
    for (const c of getAllConfigs()) {
      if (c.kind === 'cloud' && c.configured) defs.push({ id: c.id, name: c.name, source: c.source });
      else if (c.kind === 'local' && c.source !== 'none') defs.push({ id: c.id, name: c.name, source: c.source });
      else if (c.custom && c.configured) defs.push({ id: c.id, name: c.name, source: c.source });
    }
  } catch { /* ignore */ }
  if (!defs.length && (process.env.OPENAI_API_KEY || process.env.ANTHROPIC_API_KEY)) {
    const openai = getProviderDef('openai');
    const anth = getProviderDef('anthropic');
    if (process.env.OPENAI_API_KEY && openai) defs.push({ id: 'openai', name: openai.name, source: 'env' });
    if (process.env.ANTHROPIC_API_KEY && anth) defs.push({ id: 'anthropic', name: anth.name, source: 'env' });
  }
  return defs;
}

async function chatWithFallback(messages) {
  const candidates = listUsableProviders();
  if (!candidates.length) {
    return { ok: false, error: '没有可用的 LLM provider', needLLM: true };
  }
  const errors = [];
  for (const p of candidates) {
    const r = await chat({ providerId: p.id, messages });
    if (r.ok) return { ok: true, text: r.text, providerId: r.providerId };
    errors.push(`${p.name}：${r.error || '未知错误'}`);
  }
  return { ok: false, error: `所有 provider 均失败：${errors.join('；')}`, needLLM: false };
}

function createRouter({ workspaceHub } = {}) {
  const router = express.Router();

  // 表格变更广播（协作硬需求）：REST 写操作后通知订阅 table:<id> 频道的其他客户端。
  // 只做通知（含 op/recordId 摘要），接收端据 hint 决定局部更新或重拉；节流由
  // WorkspaceHub.publishThrottled 负责（同表 200ms 合并）。广播失败不影响写结果。
  function publishTable(id, op, recordId) {
    if (!TABLES_REALTIME || !workspaceHub) return;
    try {
      workspaceHub.publishThrottled(`table:${  id}`, {
        type: 'wsync:update',
        channel: `table:${  id}`,
        updatedAt: Date.now(),
        hint: { op, recordId: recordId || null },
      });
    } catch (e) { /* 广播是尽力而为 */ }
  }

  // 列出 / 新建数据表
  router.get('/tables', (req, res) => {
    audit.read(req.user && req.user.username, 'tables', 'list');
    res.json({ ok: true, tables: store.listTables() });
  });

  router.post('/tables', (req, res) => {
    const { name, fields, views } = req.body || {};
    const t = store.createTable({ name, fields, views });
    res.json({ ok: true, table: t });
  });

  // 读取 / 更新 / 删除数据表
  router.get('/tables/:id', (req, res) => {
    audit.read(req.user && req.user.username, 'tables', req.params.id);
    const t = store.getTable(req.params.id);
    if (!t) return res.status(404).json({ ok: false, error: '表格不存在' });
    res.json({ ok: true, table: t });
  });

  router.put('/tables/:id', async (req, res) => {
    const t = await store.updateTableMeta(req.params.id, req.body || {});
    if (!t) return res.status(404).json({ ok: false, error: '表格不存在' });
    publishTable(t.id, 'meta:update');
    res.json({ ok: true, table: t });
  });

  router.delete('/tables/:id', (req, res) => {
    const ok = store.deleteTable(req.params.id);
    if (!ok) return res.status(404).json({ ok: false, error: '表格不存在' });
    publishTable(req.params.id, 'table:delete');
    res.json({ ok: true });
  });

  // 记录读取 / 新增
  router.get('/tables/:id/records', (req, res) => {
    audit.read(req.user && req.user.username, 'table_records', req.params.id);
    const recs = store.getRecords(req.params.id);
    if (recs == null) return res.status(404).json({ ok: false, error: '表格不存在' });
    res.json({ ok: true, records: recs });
  });

  router.post('/tables/:id/records', async (req, res) => {
    const rec = await store.addRecord(req.params.id, (req.body || {}).fields);
    if (!rec) return res.status(404).json({ ok: false, error: '表格不存在' });
    publishTable(req.params.id, 'record:add', rec.id);
    res.json({ ok: true, record: rec });
  });

  router.put('/tables/:id/records/:rid', async (req, res) => {
    const body = req.body || {};
    const rec = await store.updateRecord(req.params.id, req.params.rid, body.fields, body.baseVersion);
    if (rec === null) return res.status(404).json({ ok: false, error: '记录不存在' });
    if (rec && rec.conflict) {
      return res.status(409).json({ ok: false, conflict: true, error: '该记录已被他人修改，请刷新后重试', current: rec.current });
    }
    publishTable(req.params.id, 'record:update', req.params.rid);
    res.json({ ok: true, record: rec });
  });

  router.delete('/tables/:id/records/:rid', async (req, res) => {
    const ok = await store.deleteRecord(req.params.id, req.params.rid);
    if (!ok) return res.status(404).json({ ok: false, error: '记录不存在' });
    publishTable(req.params.id, 'record:delete', req.params.rid);
    res.json({ ok: true });
  });

  // 批量删除 / 批量设置（多选批量操作，P1）：单次锁 + 单次写盘 + 单次广播
  router.post('/tables/:id/records/batch-delete', async (req, res) => {
    const ids = Array.isArray(req.body && req.body.recordIds) ? req.body.recordIds.map(String) : [];
    if (!ids.length) return res.status(400).json({ ok: false, error: 'recordIds 为空' });
    const deleted = await store.deleteRecords(req.params.id, ids);
    if (deleted == null) return res.status(404).json({ ok: false, error: '表格不存在' });
    publishTable(req.params.id, 'records:delete', ids.length);
    res.json({ ok: true, deleted });
  });

  router.post('/tables/:id/records/batch-update', async (req, res) => {
    const ids = Array.isArray(req.body && req.body.recordIds) ? req.body.recordIds.map(String) : [];
    const fields = (req.body && req.body.fields) || {};
    if (!ids.length) return res.status(400).json({ ok: false, error: 'recordIds 为空' });
    if (!Object.keys(fields).length) return res.status(400).json({ ok: false, error: 'fields 为空' });
    const updated = await store.batchUpdateRecords(req.params.id, ids, fields);
    if (updated == null) return res.status(404).json({ ok: false, error: '表格不存在' });
    publishTable(req.params.id, 'records:update', ids.length);
    res.json({ ok: true, updated });
  });

  // 语义搜索
  router.get('/tables/:id/search', (req, res) => {
    const q = req.query.q;
    if (!q) return res.json({ ok: true, results: [] });
    const r = store.searchRecords(req.params.id, String(q));
    if (r == null) return res.status(404).json({ ok: false, error: '表格不存在' });
    res.json({ ok: true, results: r });
  });

  // NL 智能体（P1：加行 / 查询 / 建表 / 改字段，结构变更需审批）
  router.post('/tables/:id/agent', async (req, res) => {
    const table = store.getTable(req.params.id);
    if (!table) return res.status(404).json({ ok: false, error: '表格不存在' });
    const body = req.body || {};

    // ── 审批确认：带 approvalToken 的请求不调 LLM，直接执行暂存的 schema 操作 ──
    if (body.approvalToken) {
      const pending = pendingApprovals.get(body.approvalToken);
      if (!pending || pending.tableId !== table.id || isExpiredApproval(pending)) {
        pendingApprovals.delete(body.approvalToken);
        return res.json({ ok: false, error: '审批凭证无效或已过期，请重新发起操作' });
      }
      pendingApprovals.delete(body.approvalToken); // 一次性凭证
      const result = await execSchemaAction(table.id, pending.cmd);
      if (!result) return res.json({ ok: false, error: '审批操作执行失败' });
      publishTable(table.id, 'meta:update');
      return res.json(Object.assign({ ok: true, approved: true, action: result.action }, result));
    }

    const message = body.message || '';
    if (!message) return res.status(400).json({ ok: false, error: 'message 为空' });

    const system = [
      '你是一个多维表格操作助手。根据用户的自然语言，输出一个 JSON 操作指令。',
      '当前表格字段：',
      schemaText(table),
      '支持的动作：',
      '1) 新增一行：{"action":"add","fields":{"字段名":"值",...}}',
      '2) 语义查询：{"action":"query","q":"搜索关键词"}',
      '3) 新建表格：{"action":"create_table","name":"表名","fields":[{"name":"列名","type":"text"},...]}',
      '4) 新增字段：{"action":"add_field","field":{"name":"列名","type":"text"}}',
      '5) 修改字段：{"action":"alter_field","field":{"name":"原字段名"},"patch":{"name":"新名","type":"text"}}',
      '6) 删除字段：{"action":"delete_field","field":{"name":"字段名"}}',
      'type 可选：text/longText/number/singleSelect/multiSelect/date/checkbox/attachment；',
      'singleSelect/multiSelect 可带 options:["a","b"]',
      '要求：add 的字段名必须严格使用上面列出的字段名；singleSelect/multiSelect 的值必须是给定可选值之一；',
      '动作 3-6 是结构变更，服务端会先返回 needApproval 等待用户确认，属正常流程；',
      '只输出 JSON，不要任何解释文字。',
    ].join('\n');

    const r = await chatWithFallback([
      { role: 'system', content: system },
      { role: 'user', content: message },
    ]);
    if (!r.ok) {
      return res.json({ ok: false, error: r.error, needLLM: !!r.needLLM });
    }
    const cmd = extractJSON(r.text);
    if (!cmd || !cmd.action) {
      return res.json({ ok: false, error: '未能解析操作指令', raw: r.text });
    }
    if (cmd.action === 'add') {
      const rec = await store.addRecord(table.id, cmd.fields || {});
      publishTable(table.id, 'record:add', rec.id);
      return res.json({ ok: true, action: 'add', record: rec });
    }
    if (cmd.action === 'query') {
      const results = store.searchRecords(table.id, cmd.q || '');
      return res.json({ ok: true, action: 'query', results });
    }
    // ── 破坏性 schema 操作：强制审批闸（未确认不执行）──
    if (SCHEMA_ACTIONS.has(cmd.action)) {
      // 惰性清理过期凭证
      for (const [k, p] of pendingApprovals) {
        if (isExpiredApproval(p)) pendingApprovals.delete(k);
      }
      const token = randomUUID();
      pendingApprovals.set(token, { tableId: table.id, action: cmd.action, cmd, createdAt: Date.now() });
      return res.json({
        ok: false,
        needApproval: true,
        approvalToken: token,
        action: cmd.action,
        preview: describeSchemaAction(table, cmd),
      });
    }
    return res.json({ ok: false, error: `不支持的 action：${cmd.action}` });
  });

  return router;
}

function setupPageRoutes(app) {
  app.get('/tables', (req, res) => {
    res.sendFile(require('path').join(__dirname, '..', 'public', 'tables.html'));
  });
}

module.exports = { createRouter, setupPageRoutes };
