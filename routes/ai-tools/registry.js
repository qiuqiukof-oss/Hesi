/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// ============================================================
// ToolRegistry — 声明式 AI 工具注册表
//
// 取代 chat.js 中的 QCLI_TOOLS 硬编码数组 + executeToolCall switch。
// 每个工具注册 name + description + parameters (JSON Schema) + execute handler。
// ============================================================

class ToolRegistry {
  constructor() {
    /** @type {Map<string, {name:string, description:string, parameters:object, execute:Function}>} */
    this._tools = new Map();
    /** @type {Array<(tool:object)=>void>} 注册事件订阅者（见 onRegister） */
    this._onRegister = [];
    /** @type {Array<(name:string)=>void>} 反注册事件订阅者（见 onUnregister） */
    this._onUnregister = [];
  }

  /**
   * 注册一个工具。
   * @param {object} tool
   * @param {string} tool.name - 工具名称（唯一）
   * @param {string} tool.description - 工具描述
   * @param {object} tool.parameters - JSON Schema 参数定义
   * @param {Function} tool.execute - (args, broadcastFn) => Promise<string>
   * @param {boolean} [tool.noTruncate=false] - 是否跳过 token 截断
   */
  register(tool) {
    if (this._tools.has(tool.name)) {
      throw new Error(`Tool already registered: ${tool.name}`);
    }
    this._tools.set(tool.name, { ...tool, noTruncate: tool.noTruncate || false });
    // P2 工具生态：内置工具「加载即注册」，但插件工具要等 PluginLoader 扫描时才进来 ——
    // 那时下游的 QCLI_TOOLS 快照早已成型，新工具永远进不了 LLM 的可选列表。
    // 把「注册」变成事件，让快照能跟着长。
    for (const fn of this._onRegister) {
      try { fn(tool); } catch (e) { console.warn('[ToolRegistry] onRegister hook failed:', e.message); }
    }
  }

  /**
   * 订阅工具注册事件；返回取消订阅函数。
   * @param {(tool:object)=>void} fn
   * @returns {()=>void}
   */
  onRegister(fn) {
    if (typeof fn !== 'function') return () => {};
    this._onRegister.push(fn);
    return () => {
      const i = this._onRegister.indexOf(fn);
      if (i >= 0) this._onRegister.splice(i, 1);
    };
  }

  /**
   * 反注册一个工具（插件卸载 / 热重载时调用）。
   *
   * P2 工具生态：register() 遇重名直接抛错，而插件卸载路径此前从不清理工具表 ——
   * 于是任何带 aiTools 的插件「改一行热重载」必定报 Tool already registered，
   * 且改完的新 handler 永远不会生效（旧闭包还挂在表里）。
   * @param {string} name
   * @returns {boolean} 是否确实移除了工具
   */
  unregister(name) {
    if (!this._tools.has(name)) return false;
    this._tools.delete(name);
    for (const fn of this._onUnregister) {
      try { fn(name); } catch (e) { console.warn('[ToolRegistry] onUnregister hook failed:', e.message); }
    }
    return true;
  }

  /**
   * 订阅工具反注册事件；返回取消订阅函数。
   * @param {(name:string)=>void} fn
   * @returns {()=>void}
   */
  onUnregister(fn) {
    if (typeof fn !== 'function') return () => {};
    this._onUnregister.push(fn);
    return () => {
      const i = this._onUnregister.indexOf(fn);
      if (i >= 0) this._onUnregister.splice(i, 1);
    };
  }

  /** 返回 OpenAI function calling 格式的 tools 数组 */
  get definitions() {
    return [...this._tools.values()].map(t => ({
      type: 'function',
      function: {
        name: t.name,
        description: t.description,
        parameters: t.parameters,
      },
    }));
  }

  /**
   * 执行一个工具。
   * @param {string} name
   * @param {object} args
   * @param {Function} [broadcastFn]
   * @param {string} [requestId] - 每请求隔离标识，透传给工具 handler（限流归属用）
   * @param {string} [sessionId] - 记忆会话标识，透传给工具 handler（Phase 2 文件写副作用快照）
   * @param {object} [tierCfg] - 权限档位配置（lib/permission-tier.resolveTier 产物），透传给工具 handler
   * @param {string} [userId] - 当前登录账号 id，透传给工具 handler
   * @param {string} [baseDir] - AI 文件工具作用域根（data/user-workspaces/<uid>/ 或全局），透传给工具 handler
   * @param {object} [llmCtx] - 2026-08-14（复刻 另一版本线视觉完善）：request-scoped LLM 上下文
   *   { provider, apiKey, model, baseUrl }，透传给工具 handler（视觉识别/特征生成复用同会话模型）
   * @returns {Promise<string>}
   */
  async execute(name, args, broadcastFn, requestId, sessionId, tierCfg, userId, baseDir, llmCtx) {
    const tool = this._tools.get(name);
    if (!tool) {
      throw new Error(`Unknown tool: ${name}`);
    }
    return tool.execute(args, broadcastFn, requestId, sessionId, tierCfg, userId, baseDir, llmCtx);
  }

  /** 检查工具是否存在 */
  has(name) {
    return this._tools.has(name);
  }

  /** 返回所有工具名称 */
  get names() {
    return [...this._tools.keys()];
  }

  /** 返回注册数量 */
  get size() {
    return this._tools.size;
  }
}

module.exports = { ToolRegistry };
