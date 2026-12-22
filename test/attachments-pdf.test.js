/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// 2026-08-14 回归：上传附件 AI 注入链路
// 1. M2 隔离修复后，用户上传落盘 uploads/.user/<userId>/<safeName> 子目录，
//    _resolveUploadFile 必须能按 safeName（uuid）命中，否则每个附件都变
//    "[已过期或不存在]"（"AI 无法识别上传附件"的根因）。
// 2. PDF 附件增加文本解析（pdf-parse），文本应注入模型上下文。
// 3. 解析失败降级为占位提示，不崩服务。

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const { injectAttachments } = require('../routes/chat/attachments');
const { USER_UPLOADS_DIR } = require('../lib/uploads');

const PDF_SRC = path.join(__dirname, '..', 'node_modules', 'pdf-parse', 'test', 'data', '01-valid.pdf');
const TMP_USER = path.join(USER_UPLOADS_DIR, '__attachments-test-uid');

test.afterEach(() => {
  try { fs.rmSync(TMP_USER, { recursive: true, force: true }); } catch { /* ignore */ }
});

test('附件注入：用户子目录文件可被命中（M2 隔离回归，AI 能读到上传附件）', async () => {
  fs.mkdirSync(TMP_USER, { recursive: true });
  const safeName = 'a1b2c3d4-0000-0000-0000-000000000001.pdf';
  fs.copyFileSync(PDF_SRC, path.join(TMP_USER, safeName));

  const messages = [{
    role: 'user',
    content: '请读这个 PDF',
    attachments: [{
      kind: 'text',
      url: `/api/uploads/${safeName}`,
      name: 'paper.pdf',
      mime: 'application/pdf',
    }],
  }];

  await injectAttachments(messages, 'openai');
  const content = messages[0].content;
  assert.ok(Array.isArray(content), 'content 应被替换为 blocks 数组');
  const pdfBlock = content.find((b) => b.type === 'text' && b.text.includes('Trace-based Just-in-Time'));
  assert.ok(pdfBlock, 'PDF 文本应被解析并注入（content=' + JSON.stringify(content).slice(0, 200) + '）');
});

test('附件注入：损坏 PDF 降级为占位提示，不崩服务', async () => {
  fs.mkdirSync(TMP_USER, { recursive: true });
  const safeName = 'b2c3d4e5-0000-0000-0000-000000000002.pdf';
  fs.writeFileSync(path.join(TMP_USER, safeName), 'NOT A REAL PDF');

  const messages = [{
    role: 'user',
    content: '读一下',
    attachments: [{ kind: 'text', url: `/api/uploads/${safeName}`, name: 'broken.pdf', mime: 'application/pdf' }],
  }];

  await injectAttachments(messages, 'openai');
  const hasFallback = messages[0].content.some((b) => b.type === 'text' && /解析失败/.test(b.text));
  assert.ok(hasFallback, '应含降级提示（content=' + JSON.stringify(messages[0].content).slice(0, 200) + '）');
});

test('附件注入：文件不存在时给出过期提示（TTL 清理后的历史附件）', async () => {
  const messages = [{
    role: 'user',
    content: '这个附件还在吗',
    attachments: [{ kind: 'text', url: '/api/uploads/never-exists-000000000003.pdf', name: 'gone.pdf', mime: 'application/pdf' }],
  }];

  await injectAttachments(messages, 'openai');
  const hasGone = messages[0].content.some((b) => b.type === 'text' && /已过期或不存在/.test(b.text));
  assert.ok(hasGone, '应提示已过期或不存在');
});

test('附件注入：文本文件正常内联（不回归）', async () => {
  fs.mkdirSync(TMP_USER, { recursive: true });
  const safeName = 'c3d4e5f6-0000-0000-0000-000000000004.txt';
  fs.writeFileSync(path.join(TMP_USER, safeName), 'Hello from txt attachment', 'utf8');

  const messages = [{
    role: 'user',
    content: '',
    attachments: [{ kind: 'text', url: `/api/uploads/${safeName}`, name: 'note.txt', mime: 'text/plain' }],
  }];

  await injectAttachments(messages, 'openai');
  const hasTxt = messages[0].content.some((b) => b.type === 'text' && b.text.includes('Hello from txt attachment'));
  assert.ok(hasTxt, '文本应内联');
});
