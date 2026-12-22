/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// Memory subsystem facade. Routes and the chat handler depend ONLY on this
// object — internal modules (session/archive/recall/index-store/compaction/
// profile/embed) are isolated behind it. This is the "anti-monolith" boundary:
// swapping the compression algorithm must not ripple into routing.
'use strict';

const config = require('./config');
const archive = require('./archive');
const recall = require('./recall');
const compaction = require('./compaction');
const profile = require('./profile');
const preferences = require('./preferences');
const session = require('./session');

const MemoryStore = {
  config,
  enabled: config.MEMORY_ENABLED,

  // ── session lifecycle ──
  ensure: (id, meta) => archive.ensure(id, meta),
  append: (id, msgs, meta) => archive.append(id, msgs, meta),
  get: (id) => archive.get(id),
  list: (opts) => archive.list(opts),
  rename: (id, title) => archive.rename(id, title),
  remove: (id) => archive.remove(id),
  listTrash: () => archive.listTrash(),
  restore: (id) => archive.restore(id),
  purge: (id) => archive.purge(id),
  importLegacy: (msgs, meta) => archive.importLegacy(msgs, meta),

  // ── prompt injection ──
  recall: (q, opts) => recall.relevant(q, opts),
  // P2 #40：带向量重排的召回。旧的同步 recall 里 embed 是 async，拿到的是 Promise，
  // cosine 恒 NaN → 重排从未生效。调用方应尽量用这个 async 版本。
  recallAsync: (q, opts) => recall.relevantAsync(q, opts),
  getSummaryBlock: (id) => recall.getSummaryBlock(id),
  // Layer B：用户显式偏好（每轮无条件注入，不走召回）
  // Layer B：用户显式偏好（每轮无条件注入，不走召回）。
  // Phase1 per-user：按 userId 取「共享 + 本人」；userId 缺失回退全部（兼容旧链路）。
  getPreferenceBlock: (userId) => preferences.getBlock(userId),
  preferences,

  // ── completion hooks (compactIfNeeded wired M1/v0.3.1; extractFacts wired M6) ──
  commit: async () => {},
  compactIfNeeded: (sessionId, opts) => compaction.compactIfNeeded(sessionId, opts),
  extractFacts: (sessionId, opts) => profile.extractFacts(sessionId, opts),
  // M2b (v0.3.1): 检查点 / 回滚
  checkpoint: (id) => session.checkpoint(id),
  rollback: (id) => session.rollback(id),
  // 多轮回滚：列出检查点栈 / 回滚到指定轮次
  listCheckpoints: (id) => session.listCheckpoints(id),
  rollbackTo: (id, seq) => session.rollbackTo(id, seq),
  // Phase 2：文件写类副作用——执行前快照 / 回滚预览
  recordSideEffect: (id, absPath, before, isNew) => session.recordSideEffect(id, absPath, before, isNew),
  getRollbackPreview: (id, seq) => session.getRollbackPreview(id, seq),
  // M5 后续增强：追加一轮回合收益到 session.turnMetrics（持久化收益条/图标）
  appendTurnMetrics: (id, m) => session.appendTurnMetrics(id, m),
  // P1 S4：index.js 组装完整请求后写回真实上下文 token 量（含 system + 记忆 + 技能
  // + 历史 + 附件文本），供压缩阈值判断——根治 tokenEstimate 只算历史导致压缩
  // 永不触发的「幽灵截断」。
  setContextEstimate: (id, tokens) => session.setContextEstimate(id, tokens),
  // P0.6：只读上下文占用信息（chat 头部占用率圆环消费，不改任何写入逻辑）
  getContextInfo: (id) => {
    const s = session.load(id);
    if (!s) return null;
    return {
      model: s.model || null,
      contextEstimate: (Number.isFinite(s.contextEstimate) && s.contextEstimate > 0)
        ? s.contextEstimate
        : (s.tokenEstimate || 0),
      tokenEstimate: s.tokenEstimate || 0,
    };
  },
};

module.exports = MemoryStore;
