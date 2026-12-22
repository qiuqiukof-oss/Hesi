/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// 2026-08-14：路由遮蔽防御检查（审查建议 #1）。
// 覆盖：遮蔽检出（:param 前、字面后）、顺序修复后无告警、段数不同不误报、
//       严格模式抛错、嵌套/无路由边界。

'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const express = require('express');
const { shadowCheck, extractPaths } = require('../lib/route-guard');

function silentRouter() {
  const r = express.Router();
  const orig = console.warn;
  const warns = [];
  console.warn = (...a) => warns.push(a.join(' '));
  try {
    r._shadowWarns = shadowCheck(r);
  } finally {
    console.warn = orig;
  }
  return r;
}

test('遮蔽检出：/products/:id 注册在前会吞掉 /products/stock', () => {
  const r = express.Router();
  r.get('/products/:id', (q, s) => {});
  r.get('/products/stock', (q, s) => {});
  const origWarn = console.warn;
  let warned = null;
  console.warn = (m) => { warned = m; };
  try {
    const w = shadowCheck(r);
    assert.ok(w.length >= 1, '应检出遮蔽');
    assert.ok(w[0].includes('/products/:id'), '告警应指明参数路由');
    assert.ok(w[0].includes('/products/stock'), '告警应指明被吞字面路由');
  } finally {
    console.warn = origWarn;
  }
});

test('顺序修复后无告警（字面注册在前）', () => {
  const r = express.Router();
  r.get('/products/stock', (q, s) => {});
  r.get('/products/:id', (q, s) => {});
  assert.deepStrictEqual(shadowCheck(r), [], '正确顺序应无告警');
});

test('段数不同不误报（/products/:id 不遮蔽 /products/stock/x）', () => {
  const r = express.Router();
  r.get('/products/:id', (q, s) => {});
  r.get('/products/stock/x', (q, s) => {});
  assert.deepStrictEqual(shadowCheck(r), [], '段数不同不遮蔽');
});

test('严格模式抛错（HESI_STRICT_ROUTES=1）', () => {
  const r = express.Router();
  r.get('/a/:id', (q, s) => {});
  r.get('/a/lit', (q, s) => {});
  process.env.HESI_STRICT_ROUTES = '1';
  try {
    assert.throws(() => shadowCheck(r), /路由遮蔽/, '严格模式应抛错');
  } finally {
    delete process.env.HESI_STRICT_ROUTES;
  }
});

test('extractPaths：提取注册顺序', () => {
  const r = express.Router();
  r.get('/x', () => {});
  r.post('/y/:id', () => {});
  assert.deepStrictEqual(extractPaths(r), ['/x', '/y/:id']);
  assert.deepStrictEqual(extractPaths(null), []);
});
