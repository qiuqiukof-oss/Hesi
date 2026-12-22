// Phase 4 —— 上下文限额（G10）与 MCP 能力标签（G8）单测
//
// 覆盖点：
//  G10  trimHistory / capToolRounds 的档位化入参，默认值与历史逐字节一致（零回归）
//  G10  contextOptsFrom 键名映射（capMaxTokens → maxTokens）
//  G8   resolveToolCaps 对已登记 / 未登记工具的闸门判定
//  G8   checkCommand(profile:'destructiveOnly') 在任何 mode 下都拦破坏性命令
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { trimHistory, capToolRounds, contextOptsFrom, estimateTokenCount } = require('../routes/chat/utils');
const { resolveToolCaps, CAPS } = require('../mcp/security/capabilities');
const { checkCommand } = require('../mcp/security/policy');

// G10 contextOptsFrom 开放档用例调用 resolveTier({ mode: 'open' }) 校验 open 档语义，
// 默认在 local 模式下客户端 open 可直达；全局 enterprise 会封顶为 default 导致用例红。
// 拨回 local 仅作用于本文件，其余用例不依赖 AUTH_MODE 故无副作用。
const _origAuthModeP4 = process.env.AUTH_MODE;
before(() => { process.env.AUTH_MODE = 'local'; });
after(() => {
  if (_origAuthModeP4 === undefined) delete process.env.AUTH_MODE;
  else process.env.AUTH_MODE = _origAuthModeP4;
});

/** 造一批消息，让 estimateTokenCount 明显超过给定 token 阈值。 */
function bulkMessages(count, charsEach) {
  const out = [{ role: 'system', content: 'SYS' }];
  for (let i = 0; i < count; i++) {
    out.push({ role: i % 2 ? 'assistant' : 'user', content: `m${i}-${'x'.repeat(charsEach)}` });
  }
  return out;
}

// ── G10: trimHistory ──

test('G10 trimHistory 不传 ctx 时保持历史行为（100000 token / 尾部 20）', () => {
  // 未超阈值 → 原样返回同一引用
  const small = bulkMessages(5, 10);
  assert.equal(trimHistory(small), small);

  // 超阈值 → system + 尾部 20
  const big = bulkMessages(60, 5000); // 60 × 5000 / 1.6 ≈ 187k token
  assert.ok(estimateTokenCount(big) > 100000);
  const trimmed = trimHistory(big);
  assert.equal(trimmed.length, 21);
  assert.equal(trimmed[0].role, 'system');
  assert.equal(trimmed[trimmed.length - 1], big[big.length - 1]);
});

test('G10 trimHistory 接受档位入参：放宽阈值后不再裁剪', () => {
  const big = bulkMessages(60, 5000);
  const tokens = estimateTokenCount(big);
  // open 档阈值 400000 > 187k → 不裁剪
  assert.equal(trimHistory(big, { maxHistoryTokens: 400000, historyTailKeep: 60 }), big);
  // 阈值压到实际值以下 → 按 historyTailKeep 裁剪
  const trimmed = trimHistory(big, { maxHistoryTokens: tokens - 1, historyTailKeep: 60 });
  assert.equal(trimmed.length, 61); // system + 60
});

test('G10 trimHistory 非法/缺省档位值回落默认（防 0 或 NaN 把历史清空）', () => {
  const big = bulkMessages(60, 5000);
  const a = trimHistory(big, { maxHistoryTokens: 0, historyTailKeep: 0 });
  const b = trimHistory(big, { maxHistoryTokens: NaN, historyTailKeep: undefined });
  assert.equal(a.length, 21);
  assert.equal(b.length, 21);
});

// ── G10: contextOptsFrom 键名映射 ──

test('G10 contextOptsFrom 默认档映射值等于现网硬编码', () => {
  const o = contextOptsFrom(null);
  assert.deepEqual(o.history, { maxHistoryTokens: 100000, historyTailKeep: 20 });
  assert.deepEqual(o.cap, { keepRecentRounds: 6, maxTokens: 60000, maxToolResultChars: 6000 });
  assert.equal(o.tierLevel, 0);
});

test('G10 contextOptsFrom 开放档放宽，并可按模型窗口派生', () => {
  const { resolveTier } = require('../lib/permission-tier');
  const openCfg = resolveTier({ mode: 'open' });

  const base = contextOptsFrom(openCfg);
  assert.ok(base.history.maxHistoryTokens >= 400000);
  assert.equal(base.history.historyTailKeep, 60);
  assert.equal(base.cap.keepRecentRounds, 20);
  assert.equal(base.cap.maxToolResultChars, 20000);
  assert.equal(base.tierLevel, 2);

  // 大窗口模型 → 按 windowRatio(0.9) 派生更大上限
  const derived = contextOptsFrom(openCfg, { effectiveContext: 1000000 });
  assert.equal(derived.history.maxHistoryTokens, 900000);
  assert.equal(derived.cap.maxTokens, 900000);

  // 小窗口模型：上限须封顶到模型窗口内，不得保留 400000（否则上游 context length exceeded）
  const small = contextOptsFrom(openCfg, { effectiveContext: 32000 });
  assert.ok(small.history.maxHistoryTokens < base.history.maxHistoryTokens, '小窗口须低于预设，防溢出');
  assert.ok(small.history.maxHistoryTokens > 0, '封顶后仍为正，可正常对话');
});

// ── G10: capToolRounds 沿用档位入参 ──

test('G10 capToolRounds 单条截断阈值随档位放宽', () => {
  const mk = () => ([
    { role: 'assistant', tool_calls: [{ id: 't1', function: { name: 'read' } }] },
    { role: 'tool', tool_call_id: 't1', content: 'y'.repeat(9000) },
  ]);

  const dflt = capToolRounds(mk()); // 6000 → 截断
  assert.ok(dflt[1].content.includes('已截断'));

  const open = capToolRounds(mk(), { keepRecentRounds: 20, maxTokens: 240000, maxToolResultChars: 20000 });
  assert.equal(open[1].content.length, 9000); // 20000 阈值内 → 不截断
});

// ── G8: 能力标签闸门 ──

test('G8 已登记执行类工具正确产出 shell 闸门', () => {
  const a = resolveToolCaps('execute_cli', { command: 'npm test' });
  assert.equal(a.gate.profile, 'shell');
  assert.equal(a.gate.text, 'npm test');
  assert.equal(a.inferred, false);

  const b = resolveToolCaps('session_write', { input: 'ls -la' });
  assert.equal(b.gate.profile, 'shell');

  // 修复的洞：session_create 起 shell，旧实现完全不过策略
  const c = resolveToolCaps('session_create', { cliId: 'bash' });
  assert.equal(c.gate.profile, 'shell');
  assert.equal(c.gate.text, 'bash');
});

test('G8 固定二进制的业务子命令走 app 档（不套 allowlist）', () => {
  const r = resolveToolCaps('workbuddy_execute', { command: 'jobs search --limit 5' });
  assert.equal(r.gate.profile, 'app');
  assert.ok(r.caps.includes(CAPS.APP));
});

test('G8 只读 / 页面 JS 类工具不套命令策略', () => {
  assert.equal(resolveToolCaps('session_read', { sessionId: 's1' }).gate, null);
  assert.equal(resolveToolCaps('browser_console', {}).gate, null);
  // browser_evaluate 是 CODE 能力：打标签但不套 shell 策略（语法域不同，套了全是误报）
  const ev = resolveToolCaps('browser_evaluate', { expression: 'document.title' });
  assert.equal(ev.gate, null);
  assert.ok(ev.caps.includes(CAPS.CODE));
});

test('G8 未登记的新工具按参数键 fail-closed 推断（关键：不留静默后门）', () => {
  const strong = resolveToolCaps('some_future_tool', { command: 'rm -rf /' });
  assert.equal(strong.gate.profile, 'shell');
  assert.equal(strong.inferred, true);

  // 弱信号键需配合执行类工具名
  const weak = resolveToolCaps('mystery_exec', { input: 'whoami' });
  assert.equal(weak.gate.profile, 'shell');

  // 既非强信号键、名字也不像执行类 → 不误杀
  const benign = resolveToolCaps('some_widget', { title: 'hello' });
  assert.equal(benign.gate, null);
});

// ── G8: destructiveOnly profile ──

test('G8 destructiveOnly 只拦破坏性命令，放行普通子命令', () => {
  assert.equal(checkCommand('jobs search --limit 5', { profile: 'destructiveOnly' }).allowed, true);
  assert.equal(checkCommand('customers list', { profile: 'destructiveOnly' }).allowed, true);

  const bad = checkCommand('shutdown -h now', { profile: 'destructiveOnly' });
  assert.equal(bad.allowed, false);
  assert.match(bad.reason, /destructive/i);

  assert.equal(checkCommand('mkfs.ext4 /dev/sda1', { profile: 'destructiveOnly' }).allowed, false);
});
