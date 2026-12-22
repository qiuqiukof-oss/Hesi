/**
 * chat-tool-format.test.js
 *
 * 回归：确保发给 OpenAI / 流式端点的工具数组永远为合法的 OpenAI
 * function-calling 格式，且每个 function.parameters 非空。
 *
 * 历史 bug：本地代理工具定义（LOCAL_TOOL_DEFINITIONS）以注册表层格式
 * {name, description, parameters} 直接 push 进 QCLI_TOOLS，缺 OpenAI 外层的
 * {type:'function', function:{...}} 包裹 → OpenAI 收到畸形条目 → 400
 * 「tools[N].function: missing field parameters」。
 *
 * 本测试同时验证根因修复（本地工具已包裹）与防御层（normalizeToolsForLLM
 * 对任意畸形条目兜底：缺 parameters 补默认、无法识别的丢弃）。
 */

const assert = require('assert');
const test = require('node:test');
const { QCLI_TOOLS, normalizeToolsForLLM } = require('../routes/chat/tools');

function isWellFormed(t) {
  return t && t.type === 'function'
    && t.function && typeof t.function.name === 'string'
    && typeof t.function.parameters === 'object'
    && t.function.parameters !== null;
}

test('normalizeToolsForLLM: 标准 function 格式缺 parameters 时补默认', () => {
  const out = normalizeToolsForLLM([
    { type: 'function', function: { name: 'x', description: 'd' } },
  ]);
  assert.strictEqual(out.length, 1);
  assert.strictEqual(out[0].type, 'function');
  assert.deepStrictEqual(out[0].function.parameters, { type: 'object', properties: {} });
});

test('normalizeToolsForLLM: 注册表层 {name,description,parameters} 被包裹为标准格式', () => {
  const out = normalizeToolsForLLM([
    { name: 'y', description: 'd', parameters: { type: 'object', properties: { a: { type: 'string' } } } },
  ]);
  assert.strictEqual(out.length, 1);
  assert.strictEqual(out[0].type, 'function');
  assert.strictEqual(out[0].function.name, 'y');
  assert.strictEqual(out[0].function.parameters.type, 'object');
});

test('normalizeToolsForLLM: 无法识别的条目被丢弃', () => {
  const out = normalizeToolsForLLM([ null, undefined, 42, { foo: 'bar' } ]);
  assert.strictEqual(out.length, 0);
});

test('normalizeToolsForLLM: 空/非数组入参返回空数组', () => {
  assert.deepStrictEqual(normalizeToolsForLLM(undefined), []);
  assert.deepStrictEqual(normalizeToolsForLLM(null), []);
  assert.deepStrictEqual(normalizeToolsForLLM('nope'), []);
});

test('QCLI_TOOLS 经归一化后无任何畸形条目（含本地代理工具已正确包裹）', () => {
  // 直接断言 QCLI_TOOLS 内存里已是标准格式（根因修复）
  for (const t of QCLI_TOOLS) {
    assert.ok(isWellFormed(t), 'QCLI_TOOLS 存在畸形条目: ' + JSON.stringify(t).slice(0, 80));
  }
  // 模拟运行期经 onRegister 注入一个缺 parameters 的插件工具，归一化必须救回
  const polluted = QCLI_TOOLS.concat([
    { type: 'function', function: { name: 'plugin_broken', description: 'no params' } },
    { name: 'reg_broken', description: 'reg shape', parameters: { type: 'object', properties: {} } },
  ]);
  const norm = normalizeToolsForLLM(polluted);
  // 65 原有 + 2 注入 = 67，全部应规整通过
  assert.strictEqual(norm.length, QCLI_TOOLS.length + 2);
  for (const t of norm) {
    assert.ok(isWellFormed(t), '归一化后仍畸形: ' + JSON.stringify(t).slice(0, 80));
  }
});

test('5 个本地代理工具均存在于 QCLI_TOOLS 且格式正确', () => {
  const names = ['local_terminal', 'local_read_file', 'local_write_file', 'local_list_files', 'local_search_files'];
  for (const n of names) {
    const hit = QCLI_TOOLS.find((t) => t.function && t.function.name === n);
    assert.ok(hit, `QCLI_TOOLS 缺少本地工具 ${n}`);
    assert.ok(isWellFormed(hit), `本地工具 ${n} 畸形`);
  }
});
