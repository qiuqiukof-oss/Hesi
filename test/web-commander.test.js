/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// Web Commander 核心纯逻辑单测（协议解析 / 指令校验 / 页面状态识别 / 完成判定）
'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const path = require('path');

const wc = require('../lib/web-commander');
const { scanBuiltinSkills } = require('../skills/loader');

test('normalizeEngine：别名归一与非法引擎报错', () => {
  assert.strictEqual(wc.normalizeEngine('gemini'), 'gemini');
  assert.strictEqual(wc.normalizeEngine('Google'), 'gemini');
  assert.strictEqual(wc.normalizeEngine('ChatGPT'), 'chatgpt');
  assert.strictEqual(wc.normalizeEngine('gpt'), 'chatgpt');
  assert.throws(() => wc.normalizeEngine('claude'), /不支持的引擎/);
});

test('getEngineConfig：双引擎都有核心选择器与 URL', () => {
  for (const name of ['gemini', 'chatgpt']) {
    const cfg = wc.getEngineConfig(name);
    assert.ok(cfg.url.startsWith('https://'));
    assert.ok(Array.isArray(cfg.composer) && cfg.composer.length > 0);
    assert.ok(Array.isArray(cfg.stopButton) && cfg.stopButton.length > 0);
    assert.ok(Array.isArray(cfg.assistantMessage) && cfg.assistantMessage.length > 0);
  }
  // ChatGPT 2026 新界面（DIL）选择器必须保留，且兼容经典 data-message-author-role
  const gpt = wc.getEngineConfig('chatgpt');
  assert.ok(gpt.assistantMessage.includes('[data-dil-response]'));
  assert.ok(gpt.assistantMessage.includes('div[data-message-author-role="assistant"]'));
  assert.ok(gpt.composer.some((s) => s.includes('.ProseMirror')));
});

test('detectMarkers：识别三种哨兵', () => {
  assert.deepStrictEqual(wc.detectMarkers('hello'), { align: false, cmd: false, done: false, any: false });
  assert.strictEqual(wc.detectMarkers('<<<ALIGN>>> x <<<END_ALIGN>>>').align, true);
  assert.strictEqual(wc.detectMarkers('<<<CMD_JSON>>> {} <<<END_CMD>>>').cmd, true);
  assert.strictEqual(wc.detectMarkers('<<<PROJECT_DONE>>> {} <<<END_DONE>>>').done, true);
});

test('sliceBetween：截取哨兵之间内容，缺结束哨兵时截到末尾', () => {
  assert.strictEqual(wc.sliceBetween('a<<<S>>>mid<<<E>>>b', '<<<S>>>', '<<<E>>>'), 'mid');
  assert.strictEqual(wc.sliceBetween('a<<<S>>>tail', '<<<S>>>', '<<<E>>>'), 'tail');
  assert.strictEqual(wc.sliceBetween('no marker', '<<<S>>>', '<<<E>>>'), null);
});

test('parseJsonLoose：代码栅栏、前后说明文字、尾逗号与智能引号修复', () => {
  assert.deepStrictEqual(wc.parseJsonLoose('```json\n{"a":1}\n```').data, { a: 1 });
  assert.deepStrictEqual(wc.parseJsonLoose('前言 {"a": 2,} 后记').data, { a: 2 });
  const smart = wc.parseJsonLoose('{“a”: “x”}');
  assert.strictEqual(smart.ok, true);
  assert.strictEqual(smart.data.a, 'x');
  assert.strictEqual(wc.parseJsonLoose('not json').ok, false);
  assert.strictEqual(wc.parseJsonLoose(null).ok, false);
});

test('parseProtocolReply：CMD / ALIGN / DONE / 损坏 / 普通文本', () => {
  const cmd = wc.parseProtocolReply('<<<CMD_JSON>>>\n{"step_id":1,"title":"t","action_type":"verify","payload":{"checks":[{"type":"command","command":"echo ok"}]},"verify_rule":"exit 0"}\n<<<END_CMD>>>');
  assert.strictEqual(cmd.kind, 'cmd');
  assert.strictEqual(cmd.data.step_id, 1);
  assert.strictEqual(cmd.error, null);

  const fenced = wc.parseProtocolReply('```text\n<<<CMD_JSON>>>\n```json\n{"step_id":1,"title":"t","action_type":"manual_confirm","payload":{"question":"?"},"verify_rule":"human ok"}\n```\n<<<END_CMD>>>\n```');
  assert.strictEqual(fenced.kind, 'cmd');
  assert.strictEqual(fenced.data.action_type, 'manual_confirm');

  const align = wc.parseProtocolReply('<<<ALIGN>>>\n- 确认点1\n<<<END_ALIGN>>>');
  assert.strictEqual(align.kind, 'align');
  assert.match(align.content, /确认点1/);

  const done = wc.parseProtocolReply('<<<PROJECT_DONE>>>\n{"summary":"done","deliverables":[],"open_items":[]}\n<<<END_DONE>>>');
  assert.strictEqual(done.kind, 'done');
  assert.strictEqual(done.data.summary, 'done');

  const badJson = wc.parseProtocolReply('<<<CMD_JSON>>>\n{broken}\n<<<END_CMD>>>');
  assert.strictEqual(badJson.kind, 'invalid');
  assert.match(badJson.error, /CMD_JSON 解析失败/);

  const missingEnd = wc.parseProtocolReply('<<<CMD_JSON>>> {"step_id":1}');
  assert.strictEqual(missingEnd.kind, 'invalid');
  assert.match(missingEnd.error, /结束哨兵/);

  const prose = wc.parseProtocolReply('好的，我来帮你规划一下。');
  assert.strictEqual(prose.kind, 'prose');
});

test('validateCommand：合法/非法指令校验', () => {
  const ok = wc.validateCommand({
    step_id: 1, title: '写文件', action_type: 'write_file',
    payload: { path: 'a.txt', content: 'hi' }, verify_rule: 'a.txt 存在',
  });
  assert.strictEqual(ok.valid, true);
  assert.deepStrictEqual(ok.errors, []);

  assert.strictEqual(wc.validateCommand(null).valid, false);
  assert.strictEqual(wc.validateCommand([]).valid, false);

  const badType = wc.validateCommand({ step_id: 1, title: 't', action_type: 'rm_rf', payload: {}, verify_rule: 'x' });
  assert.strictEqual(badType.valid, false);
  assert.ok(badType.errors.some((e) => /action_type 非法/.test(e)));

  const badFields = wc.validateCommand({ step_id: 1, title: 't', action_type: 'edit_file', payload: { path: 'a' }, verify_rule: '' });
  assert.strictEqual(badFields.valid, false);
  assert.ok(badFields.errors.some((e) => /search/.test(e)));

  const badCmd = wc.validateCommand({ step_id: 2, title: 't', action_type: 'run_command', payload: {}, verify_rule: 'x' });
  assert.strictEqual(badCmd.valid, false);
  assert.ok(badCmd.errors.some((e) => /command/.test(e)));

  const badVerify = wc.validateCommand({ step_id: 3, title: 't', action_type: 'verify', payload: { checks: [] }, verify_rule: 'x' });
  assert.strictEqual(badVerify.valid, false);

  const manual = wc.validateCommand({ step_id: 4, title: 't', action_type: 'manual_confirm', payload: { question: '继续?' }, verify_rule: '' });
  assert.strictEqual(manual.valid, true);
});

test('classifyPageState：ok / captcha / login_required / rate_limited / ui_changed', () => {
  const chatgpt = wc.getEngineConfig('chatgpt');
  const gemini = wc.getEngineConfig('gemini');

  assert.strictEqual(wc.classifyPageState({ url: 'https://chatgpt.com/', hasComposer: true }, chatgpt).status, 'ok');
  assert.strictEqual(wc.classifyPageState({ url: 'https://chatgpt.com/', hasComposer: true, captchaFrame: true }, chatgpt).status, 'captcha');
  assert.strictEqual(wc.classifyPageState({ url: 'https://chatgpt.com/', hasComposer: true, bodyTail: 'Please verify you are human' }, chatgpt).status, 'captcha');
  assert.strictEqual(wc.classifyPageState({ url: 'https://auth.openai.com/log-in', hasComposer: false }, chatgpt).status, 'login_required');
  assert.strictEqual(wc.classifyPageState({ url: 'https://chatgpt.com/', hasComposer: false, bodyTail: 'Log in to ChatGPT' }, chatgpt).status, 'login_required');
  assert.strictEqual(wc.classifyPageState({ url: 'https://chatgpt.com/', hasComposer: true, bodyTail: "You've reached your limit for now" }, chatgpt).status, 'rate_limited');
  assert.strictEqual(wc.classifyPageState({ url: 'https://chatgpt.com/', hasComposer: false, bodyTail: 'something else' }, chatgpt).status, 'ui_changed');
  // Cloudflare 中文挑战页：标题「请稍候…」+ 扩展注入的无关 body
  assert.strictEqual(wc.classifyPageState({
    url: 'https://chatgpt.com/', title: '请稍候…', hasComposer: false,
    bodyTail: '×\n拖拽到此处完成下载\n图片将完成下载\nAIX智能下载器',
  }, chatgpt).status, 'captcha');

  assert.strictEqual(wc.classifyPageState({ url: 'https://gemini.google.com/app', hasComposer: true }, gemini).status, 'ok');
  assert.strictEqual(wc.classifyPageState({ url: 'https://accounts.google.com/ServiceLogin', hasComposer: false }, gemini).status, 'login_required');
  assert.strictEqual(wc.classifyPageState({ url: 'https://gemini.google.com/app', hasComposer: false, bodyTail: '进行人机身份验证' }, gemini).status, 'captcha');
  assert.strictEqual(wc.classifyPageState({ url: 'https://gemini.google.com/app', hasComposer: true, bodyTail: '已达到上限，请稍后再试' }, gemini).status, 'rate_limited');
});

test('completionVerdict：生成中/空/未变/无哨兵/不稳定/完成', () => {
  assert.strictEqual(wc.completionVerdict({ generating: true, text: 'x', stableForMs: 9999 }).done, false);
  assert.strictEqual(wc.completionVerdict({ generating: false, text: '   ', stableForMs: 9999 }).reason, 'empty_reply');
  assert.strictEqual(wc.completionVerdict({ generating: false, text: 'same', prevText: 'same', stableForMs: 9999 }).reason, 'unchanged');
  assert.strictEqual(wc.completionVerdict({ generating: false, text: 'x', stableForMs: 9999, requireMarker: true, markers: { any: false } }).reason, 'no_marker');
  assert.strictEqual(wc.completionVerdict({ generating: false, text: 'x', stableForMs: 100, markers: { any: true } }).reason, 'unstable');
  const done = wc.completionVerdict({ generating: false, text: '<<<CMD_JSON>>>{}<<<END_CMD>>>', prevText: 'old', stableForMs: 3000, requireMarker: true, markers: { any: true } });
  assert.strictEqual(done.done, true);
  assert.strictEqual(done.reason, 'complete');
  assert.strictEqual(wc.completionVerdict({ generating: false, text: 'plain', prevText: 'old', stableForMs: 3000, requireMarker: false }).done, true);
});

test('truncateForTransport：短文本原样，长文本保留头尾并标注截断', () => {
  const short = wc.truncateForTransport('hello', 100);
  assert.strictEqual(short.truncated, false);
  assert.strictEqual(short.text, 'hello');
  const long = wc.truncateForTransport('A'.repeat(1000), 100);
  assert.strictEqual(long.truncated, true);
  assert.strictEqual(long.originalLength, 1000);
  assert.ok(long.text.length <= 100 + 40);
  assert.match(long.text, /truncated 900 chars/);
});

test('buildInitMessage：拼接固定提示词与任务卡', () => {
  const msg = wc.buildInitMessage('PROMPT', 'CARD');
  assert.strictEqual(msg, 'PROMPT\n\n===== TASK_CARD =====\nCARD');
});

test('askCommander：未登录页面直接返回 login_required（不操作输入框）', async () => {
  const fakePage = {
    evaluate: async () => ({
      url: 'https://accounts.google.com/ServiceLogin',
      title: 'Sign in',
      hasComposer: false,
      composerText: '',
      stopVisible: false,
      assistantFound: false,
      assistantText: '',
      captchaFrame: false,
      bodyTail: 'Sign in',
      readyState: 'complete',
    }),
  };
  const res = await wc.askCommander(fakePage, 'gemini', 'hello', { timeoutMs: 2000 });
  assert.strictEqual(res.ok, false);
  assert.strictEqual(res.status, 'login_required');
});

test('buildInitMessage/askCommander 空输入保护', async () => {
  const res = await wc.askCommander({}, 'chatgpt', '   ', { timeoutMs: 100 });
  assert.strictEqual(res.ok, false);
  assert.strictEqual(res.status, 'empty_input');
});

test('内置 skill cloud-commander 可被 Hesi 扫描到并带关键词', () => {
  const skills = scanBuiltinSkills(path.join(__dirname, '..', 'skills', 'builtin'));
  const found = skills.find((s) => s.id === 'cloud-commander');
  assert.ok(found, 'cloud-commander skill 应被内置扫描发现');
  assert.strictEqual(found.source, 'builtin');
  assert.ok(found.description.length > 0);
  assert.ok(found.keywords.includes('云端指挥官'));
  assert.match(found.body, /commander_open/);
  assert.match(found.body, /<<<CMD_JSON>>>/);
});
