/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// P2 #40 工具生态：注册/反注册事件 → QCLI_TOOLS 实时同步 → plan 步骤工具缓存失效。
//
// 修复的三个「插件工具形同虚设」的断点：
//   1. server.js 从不把 toolRegistry 传给 setupRoutes → PluginLoader 直接放弃注册；
//   2. QCLI_TOOLS 是加载期快照 → 插件工具永远进不了 LLM 的可选列表；
//   3. planStepTools() 一次性缓存子集 → Plan 步骤永远看不到插件工具。
'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const { ToolRegistry } = require('../routes/ai-tools/registry');

const dummy = (name) => ({
  name,
  description: `${name} desc`,
  parameters: { type: 'object', properties: {} },
  execute: async () => 'ok',
});

// ── ToolRegistry 事件 ──────────────────────────────────────────────────────

test('registry: onRegister 在注册后同步触发，携带工具定义', () => {
  const r = new ToolRegistry();
  const seen = [];
  r.onRegister((t) => seen.push(t.name));
  r.register(dummy('alpha'));
  r.register(dummy('beta'));
  assert.deepStrictEqual(seen, ['alpha', 'beta']);
});

test('registry: onRegister 返回取消订阅函数', () => {
  const r = new ToolRegistry();
  const seen = [];
  const off = r.onRegister((t) => seen.push(t.name));
  r.register(dummy('a'));
  off();
  r.register(dummy('b'));
  assert.deepStrictEqual(seen, ['a']);
});

test('registry: 订阅者抛错不影响注册本身（工具照样进表）', () => {
  const r = new ToolRegistry();
  r.onRegister(() => { throw new Error('subscriber boom'); });
  assert.doesNotThrow(() => r.register(dummy('resilient')));
  assert.ok(r.has('resilient'));
});

test('registry: unregister 移除工具并触发 onUnregister', () => {
  const r = new ToolRegistry();
  const gone = [];
  r.onUnregister((n) => gone.push(n));
  r.register(dummy('tmp'));
  assert.strictEqual(r.unregister('tmp'), true);
  assert.strictEqual(r.has('tmp'), false);
  assert.deepStrictEqual(gone, ['tmp']);
  assert.strictEqual(r.unregister('tmp'), false, '重复反注册应返回 false 且不再触发');
  assert.deepStrictEqual(gone, ['tmp']);
});

test('registry: 反注册后同名工具可再次注册（热重载的前提）', () => {
  const r = new ToolRegistry();
  r.register(dummy('hot'));
  assert.throws(() => r.register(dummy('hot')), /already registered/);
  r.unregister('hot');
  assert.doesNotThrow(() => r.register(dummy('hot')));
  assert.strictEqual(r.size, 1);
});

test('registry: definitions 反映当前表（反注册后不再出现）', () => {
  const r = new ToolRegistry();
  r.register(dummy('x'));
  r.register(dummy('y'));
  assert.deepStrictEqual(r.definitions.map((d) => d.function.name), ['x', 'y']);
  r.unregister('x');
  assert.deepStrictEqual(r.definitions.map((d) => d.function.name), ['y']);
});

// ── PluginLoader 清理路径 ──────────────────────────────────────────────────

test('registrars: 注册 AI 工具时登记 cleanupFn，卸载即反注册', () => {
  const { registerAITools } = require('../routes/plugin-loader/registrars');
  const toolRegistry = new ToolRegistry();
  const loader = { _opts: { toolRegistry } };
  const plugin = { name: 'p1', resources: { aiToolNames: [], cleanupFns: [] } };

  registerAITools(loader, plugin, [
    { name: 'plug_tool', description: 'd', parameters: {}, execute: async () => 'r' },
  ], __dirname);

  assert.ok(toolRegistry.has('plug_tool'));
  assert.deepStrictEqual(plugin.resources.aiToolNames, ['plug_tool']);
  assert.ok(plugin.resources.cleanupFns.length >= 1, '应登记清理函数');

  for (const fn of plugin.resources.cleanupFns) fn();
  assert.strictEqual(toolRegistry.has('plug_tool'), false, '卸载后工具必须从注册表消失');
});

test('registrars: 无 toolRegistry 时安全跳过（不抛）', () => {
  const { registerAITools } = require('../routes/plugin-loader/registrars');
  const plugin = { name: 'p2', resources: { aiToolNames: [], cleanupFns: [] } };
  assert.doesNotThrow(() => registerAITools({ _opts: {} }, plugin, [{ name: 't' }], __dirname));
  assert.deepStrictEqual(plugin.resources.aiToolNames, []);
});

// ── server.js 接线（回归守卫）────────────────────────────────────────────

test('server.js: setupRoutes 调用处必须传 toolRegistry（漏传=插件工具全废）', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf-8');
  assert.match(src, /toolRegistry:\s*require\('\.\/routes\/chat\/tools'\)\.toolRegistry/,
    'server.js 必须把 toolRegistry 传进 setupRoutes');
});

// ── QCLI_TOOLS 实时同步 + plan 缓存失效 ────────────────────────────────────

test('chat/tools: 后注册的工具会实时进入 QCLI_TOOLS（同一数组实例）', () => {
  const chatTools = require('../routes/chat/tools');
  const arrRef = chatTools.QCLI_TOOLS;
  const before = arrRef.length;
  const name = `late_tool_${Date.now().toString(36)}`;
  chatTools.toolRegistry.register(dummy(name));
  try {
    assert.strictEqual(arrRef.length, before + 1);
    assert.ok(arrRef.some((t) => t.function.name === name));
    assert.strictEqual(chatTools.QCLI_TOOLS, arrRef, '必须原地 push，不能换数组实例');
  } finally {
    chatTools.toolRegistry.unregister(name);
  }
  assert.strictEqual(arrRef.length, before, '反注册后应从快照中移除');
  assert.ok(!arrRef.some((t) => t.function.name === name));
});

test('chat/tools: onToolsChanged 在注册与反注册时都会通知订阅者', () => {
  const chatTools = require('../routes/chat/tools');
  let hits = 0;
  chatTools.onToolsChanged(() => { hits++; });
  const name = `notify_tool_${Date.now().toString(36)}`;
  chatTools.toolRegistry.register(dummy(name));
  assert.strictEqual(hits, 1);
  chatTools.toolRegistry.unregister(name);
  assert.strictEqual(hits, 2);
});

test('run-plan: planStepTools 缓存随工具集变化失效（插件工具能进 Plan 步骤）', () => {
  const chatTools = require('../routes/chat/tools');
  const { _forTest } = require('../routes/ai-tools/run-plan');
  assert.ok(_forTest && typeof _forTest.planStepTools === 'function',
    'run-plan 应导出 planStepTools 供测试');

  const first = _forTest.planStepTools();
  const before = first.length;
  assert.strictEqual(_forTest.planStepTools(), first, '未变更时应命中缓存（同一数组引用）');

  const name = `plan_visible_${Date.now().toString(36)}`;
  chatTools.toolRegistry.register(dummy(name));
  try {
    const second = _forTest.planStepTools();
    assert.notStrictEqual(second, first, '工具集变化后缓存必须失效');
    assert.strictEqual(second.length, before + 1);
    assert.ok(second.some((t) => t.function.name === name), '新工具应对 Plan 步骤可见');
  } finally {
    chatTools.toolRegistry.unregister(name);
  }
  assert.ok(!_forTest.planStepTools().some((t) => t.function.name === name));
});
