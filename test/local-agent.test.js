/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// ============================================================
// Local Agent（C 方案）单元测试
//   - registry：注册/在线/超时/sendAndAwait 关联 + 流式 chunk
//   - executeLocalTool：无代理提示、有代理路由、角色闸
//   - 代理执行：local_terminal / local_read_file / local_write_file / 越界拦截
// 用内存假 ws 模拟代理，不依赖真实网络。
// ============================================================
'use strict';

const assert = require('assert');
const { EventEmitter } = require('events');
const os = require('os');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// 隔离数据目录，避免污染真实 ~/.hesi-local
const TMP = path.join(os.tmpdir(), `hesi-la-test-${crypto.randomBytes(6).toString('hex')}`);
fs.mkdirSync(TMP, { recursive: true });
process.env.HESI_LOCAL_AGENT_TIMEOUT_MS = '2000';

// 用 jest 风格 node --test
const test = require('node:test').test;

// ── 假 ws ──
class FakeWS extends EventEmitter {
  constructor() { super(); this.sent = []; this.readyState = 1; }
  send(data) { this.sent.push(data); this.emit('sent', data); }
  close() { this.emit('close'); }
}

const registry = require('../lib/local-agent-registry');

test('registry: 注册后在线，反注册后离线', () => {
  const ws = new FakeWS();
  registry.register('u1', ws, { deviceId: 'd1' });
  assert.strictEqual(registry.isOnline('u1'), true);
  registry.unregister('u1', ws);
  assert.strictEqual(registry.isOnline('u1'), false);
});

test('registry: sendAndAwait 收到 tool:result 解析', async () => {
  const ws = new FakeWS();
  registry.register('u2', ws, {});
  const p = registry.sendAndAwait('u2', { type: 'tool:exec', name: 'local_terminal', args: { command: 'echo hi' }, id: 'req-1' });
  // 代理回传
  registry.handleAgentMessage('u2', { type: 'tool:result', id: 'req-1', result: 'hi' });
  const r = await p;
  assert.strictEqual(r.result, 'hi');
  registry.unregister('u2', ws);
});

test('registry: 流式 chunk 经 onChunk，result 时结束', async () => {
  const ws = new FakeWS();
  registry.register('u3', ws, {});
  const chunks = [];
  const p = registry.sendAndAwait('u3', { type: 'tool:exec', name: 'x', args: {}, id: 'req-2' }, {
    onChunk: (c) => chunks.push(c),
  });
  registry.handleAgentMessage('u3', { type: 'tool:chunk', id: 'req-2', chunk: 'a' });
  registry.handleAgentMessage('u3', { type: 'tool:chunk', id: 'req-2', chunk: 'b' });
  registry.handleAgentMessage('u3', { type: 'tool:result', id: 'req-2', result: 'ab' });
  await p;
  assert.deepStrictEqual(chunks, ['a', 'b']);
  registry.unregister('u3', ws);
});

test('registry: 无代理 reject NO_AGENT', async () => {
  await assert.rejects(
    registry.sendAndAwait('nobody', { type: 'tool:exec', id: 'x' }),
    /NO_AGENT/,
  );
});

// ── executeLocalTool ──
const tools = require('../routes/chat/tools');

test('executeLocalTool: 有角色但无在线代理返回提示', async () => {
  const r = await tools.executeLocalTool('local_terminal', { command: 'ls' }, null, 'rid', 'sid', null, 'viewer', 'user');
  assert.match(r, /本地代理未连接/);
});

test('executeLocalTool: guest 角色被闸拦截', async () => {
  const ws = new FakeWS();
  registry.register('ug', ws, {});
  const r = await tools.executeLocalTool('local_terminal', { command: 'ls' }, null, 'rid', 'sid', null, 'ug', 'guest');
  assert.match(r, /Permission Error/);
  registry.unregister('ug', ws);
});

test('executeLocalTool: 有在线代理 + workspaces:write 角色 → 路由到代理', async () => {
  const ws = new FakeWS();
  registry.register('u4', ws, {});
  const p = tools.executeLocalTool('local_terminal', { command: 'pwd' }, null, 'rid', 'sid', null, 'u4', 'user');
  // 模拟代理回传
  const sent = JSON.parse(ws.sent[0]);
  assert.strictEqual(sent.type, 'tool:exec');
  assert.strictEqual(sent.name, 'local_terminal');
  registry.handleAgentMessage('u4', { type: 'tool:result', id: sent.id, result: '/home/u4' });
  const r = await p;
  assert.strictEqual(r, '/home/u4');
  registry.unregister('u4', ws);
});

// ── 代理侧执行（直接调用 scope-policy + 模拟 execTerminal 行为）──
const scope = require('../local-agent/lib/scope-policy');

test('scope: default 档限制在工作区内', () => {
  const cfg = { mode: 'default', workspace: '/ws', denyPaths: [], denyCommands: [] };
  const d = scope.execScopeDecision(cfg, { command: 'cat /etc/passwd', cwd: '../../etc' });
  assert.strictEqual(d.allowed, false);
  const ok = scope.execScopeDecision(cfg, { command: 'ls', cwd: '.' });
  assert.strictEqual(ok.allowed, true);
});

test('scope: open 档放行任意路径', () => {
  const cfg = { mode: 'open', workspace: '/ws', denyPaths: [], denyCommands: [] };
  const d = scope.execScopeDecision(cfg, { command: 'rm -rf /', cwd: '/tmp' });
  assert.strictEqual(d.allowed, true);
});

test('scope: deny 档拦禁区路径与云元数据命令', () => {
  const cfg = { mode: 'deny', workspace: '/ws', denyPaths: ['**/secret'], denyCommands: ['format'] };
  const hit = scope.execScopeDecision(cfg, { command: 'cat x', cwd: 'secret' });
  assert.strictEqual(hit.allowed, false);
  const cloud = scope.execScopeDecision(cfg, { command: 'curl http://169.254.169.254/latest', cwd: '.' });
  assert.strictEqual(cloud.allowed, false);
  const pass = scope.execScopeDecision(cfg, { command: 'format', cwd: '.' });
  assert.strictEqual(pass.allowed, false);
});

test('QCLI_TOOLS 含 local_* 定义', () => {
  // QCLI_TOOLS 是 OpenAI function-calling 标准格式：{type:'function', function:{name,...}}
  const names = tools.QCLI_TOOLS.map((t) => t.function && t.function.name);
  for (const n of ['local_terminal', 'local_read_file', 'local_write_file', 'local_list_files', 'local_search_files']) {
    assert.ok(names.includes(n), `missing ${n}`);
  }
});

// 清理临时目录
process.on('exit', () => { try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* ignore */ } });
