/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// ============================================================
// Unified Event Bus (Phase 1: 事件总线织入)
//
// 进程级事件总线单例 —— 「一切皆插件」理念的第一步织入点。
// 现有代码仅做「加装传感器」：在关键拦截点 emit 事件，纯旁路广播，
// 不改变任何现有逻辑行为（设计原则 0.1-1）。
//
// 第一批事件点（P0，每处 +1 行）：
//   - audit:before-write          lib/audit.js log() 入口
//   - policy:command-checked      mcp/security/policy.js checkCommand 返回前
//   - policy:ai-exec-checked      mcp/security/policy.js evaluateAiExec 返回前
//   - approval:requested          lib/approvals.js withOwnerApproval 入口
//   - plan:approval-requested     lib/plan-approval.js registerApproval 入口
//   - ws:before-dispatch          ws/message-dispatch.js switch 之前
//
// 模板:lib/local-agent-registry.js 的 EventEmitter 单例模式。
// 插件/扩展可通过 require('./lib/event-bus').on('audit:before-write', ...) 监听。
// ============================================================
'use strict';

const { EventEmitter } = require('events');

class EventBus extends EventEmitter {
  constructor() {
    super();
    // 事件监听器抛错不得影响主流程 —— 插件代码不可靠时仍须保证宿主可用。
    this.on('error', () => { /* swallow listener errors */ });
  }

  /**
   * 广播事件。带可选元数据；监听器抛错被捕获并吞掉（仅 console.error）。
   * @param {string} type
   * @param {object} [data]
   */
  emit(type, data) {
    try {
      return super.emit(type, data);
    } catch (err) {
      console.error(`[EventBus] listener error on '${type}':`, err && err.message);
      return false;
    }
  }
}

module.exports = new EventBus();
