/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// Phase2 (P0-1#2) chat 工具角色闸回归测试。
//
// 核心断言：exec_terminal / write_file / session_write / execute_cli 这类
// RCE / 任意落盘类工具，仅持有 workspaces:write 的角色（admin/user）可调；
// viewer / guest（缺 workspaces:write）即便经本入口直连也必须被拦下，
// 杜绝「上游 noTools 漏放」或「外部直连 executeToolCall」导致的越权 RCE。
//
// 直接在共享执行入口 executeToolCall 上验证（而非仅在路由层），因为路由层
// 的 noTools 只是把工具从 LLM 可见列表里「藏」起来，本闸是纵深防御的最后一道。
'use strict';

const assert = require('node:assert');
const test = require('node:test');
const { executeToolCall } = require('../routes/chat/tools');
const rbac = require('../lib/auth/rbac');

const EXEC_WRITE = ['exec_terminal', 'write_file', 'session_write', 'execute_cli'];

// 给一个一定能触发工具执行的幂等入参（对断言「是否被角色闸拦截」无关紧要）。
function sampleArgs(name) {
  if (name === 'write_file') return { path: '/tmp/phase2-probe.txt', content: 'x' };
  if (name === 'session_write') return { command: 'echo hi' };
  return { command: 'echo hi' };
}

test('P0-1#2 角色闸：viewer/guest 调 RCE/写文件工具被拒', async () => {
  for (const name of EXEC_WRITE) {
    for (const role of ['viewer', 'guest']) {
      const out = await executeToolCall(name, sampleArgs(name), null, `rid-${name}-${role}`, null, null, null, `${role}-id`, role);
      assert.ok(typeof out === 'string', `${name}/${role} 应返回字符串拒绝信息`);
      assert.match(out, /\[Permission Error\]/, `${role} 调 ${name} 必须被角色闸拦截`);
      assert.match(out, /workspaces:write/, `${name}/${role} 拒绝信息应说明所需权限`);
    }
  }
});

test('P0-1#2 角色闸：admin/user 调 RCE/写文件工具不被本闸拦截', async () => {
  for (const name of EXEC_WRITE) {
    for (const role of ['admin', 'user']) {
      assert.ok(rbac.can(role, 'workspaces:write'), `${role} 应持有 workspaces:write（测试前提）`);
      const out = await executeToolCall(name, sampleArgs(name), null, `rid-${name}-${role}`, null, null, null, `${role}-id`, role);
      assert.ok(typeof out === 'string', `${name}/${role} 应返回字符串`);
      assert.doesNotMatch(out, /\[Permission Error\]/, `${role} 调 ${name} 不应被角色闸拦截`);
    }
  }
});

test('P0-1#2 角色闸：缺省（无 role）按 guest 处理，RCE/写文件工具被拒', async () => {
  for (const name of EXEC_WRITE) {
    const out = await executeToolCall(name, sampleArgs(name), null, `rid-${name}-def`, null, null, null, 'anon-id', undefined);
    assert.match(out, /\[Permission Error\]/, `无 role 调 ${name} 应按 guest 拒绝`);
  }
});

test('P0-1#2 角色闸：非 RCE 工具（如 read_file）不受本闸影响', async () => {
  // read_file 不在 EXEC_WRITE 集合，viewer/guest 不应被本闸拦截
  // （read_file 的权限由 files:read 在工具内部另行判定，与本闸无关）。
  const out = await executeToolCall('read_file', { path: '/nonexistent-phase2.txt' }, null, 'rid-read', null, null, null, 'viewer-id', 'viewer');
  assert.doesNotMatch(out, /\[Permission Error\]/, 'read_file 不受 exec/write 角色闸影响');
});
