/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// Agnes 多平台适配：平台 → 尺寸 / 时长 预设解析（纯函数，无需网络）。
'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const img = require('../routes/ai-tools/builtin/image-gen');
const vid = require('../routes/ai-tools/builtin/video-gen');

test('image: 平台映射到 Agnes 支持的尺寸', () => {
  assert.strictEqual(img.resolveImageSize('douyin'), '1024x1792', '抖音 9:16 → 竖版');
  assert.strictEqual(img.resolveImageSize('bilibili'), '1792x1024', 'B站 16:9 → 横版');
  assert.strictEqual(img.resolveImageSize('gongzhonghao'), '1024x1024', '公众号 1:1 → 方形');
  assert.strictEqual(img.resolveImageSize('xiaohongshu'), '1024x1792', '小红书 3:4 → 最近竖版');
});

test('image: 显式 size 优先于 platform；非法值回退默认', () => {
  assert.strictEqual(img.resolveImageSize('douyin', '1792x1024'), '1792x1024', '显式 size 胜出');
  assert.strictEqual(img.resolveImageSize('bogus'), '1024x1024', '未知平台回退默认');
  assert.strictEqual(img.resolveImageSize('douyin', '999x999'), '1024x1024', '非法 size 回退默认');
});

test('image: platformLabel 返回中文标签', () => {
  assert.strictEqual(img.platformLabel('douyin'), '抖音');
  assert.strictEqual(img.platformLabel('bilibili'), 'B站');
  assert.strictEqual(img.platformLabel('nope'), '通用');
});

test('video: 平台映射到推荐时长预设', () => {
  assert.deepStrictEqual(vid.resolveVideoPreset('douyin'), { label: '抖音', numFrames: 17, frameRate: 8 });
  assert.deepStrictEqual(vid.resolveVideoPreset('bilibili'), { label: 'B站', numFrames: 49, frameRate: 8 });
  assert.deepStrictEqual(vid.resolveVideoPreset('universal'), { label: '通用', numFrames: 17, frameRate: 8 });
});

test('video: 显式 numFrames/frameRate 优先，且越界被夹紧', () => {
  const r = vid.resolveVideoPreset('douyin', { numFrames: 200, frameRate: 60 });
  assert.strictEqual(r.numFrames, 100, '超上限夹紧到 100');
  assert.strictEqual(r.frameRate, 30, '超上限夹紧到 30');
  assert.strictEqual(r.label, '抖音');
  const r2 = vid.resolveVideoPreset('bilibili', { numFrames: 10, frameRate: 5 });
  assert.strictEqual(r2.numFrames, 10, '显式值采用');
  assert.strictEqual(r2.frameRate, 5);
});
