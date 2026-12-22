/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// 插件 manifest 校验测试（P2-C1）。
// 复用 routes/plugin-loader/validation.js 的真实校验逻辑，
// 断言每个顶层插件 plugin.json 均合法、且所有声明的 handler 文件确实存在。
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const { validateManifest } = require('../routes/plugin-loader/validation');

const PLUGINS_DIR = path.join(__dirname, '..', 'plugins');

function listPluginDirs() {
  return fs
    .readdirSync(PLUGINS_DIR, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort();
}

test('每个顶层插件 plugin.json 均通过 manifest 校验（含 handler 文件存在性）', () => {
  const plugins = listPluginDirs();
  assert.ok(plugins.length >= 1, 'plugins 目录至少应有 1 个插件');
  for (const name of plugins) {
    const manifestPath = path.join(PLUGINS_DIR, name, 'plugin.json');
    assert.ok(fs.existsSync(manifestPath), `插件 ${name} 缺少 plugin.json`);
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    const pluginDir = path.join(PLUGINS_DIR, name);
    const res = validateManifest(manifest, pluginDir);
    assert.strictEqual(
      res.valid,
      true,
      `插件 ${name} manifest 校验失败: ${JSON.stringify(res.errors)}`
    );
  }
});

test('manifest 必含非空字符串 name/version', () => {
  for (const name of listPluginDirs()) {
    const manifest = JSON.parse(
      fs.readFileSync(path.join(PLUGINS_DIR, name, 'plugin.json'), 'utf8')
    );
    assert.strictEqual(typeof manifest.name, 'string', `${name}.name 应为 string`);
    assert.strictEqual(typeof manifest.version, 'string', `${name}.version 应为 string`);
    assert.ok(manifest.name.length > 0, `${name}.name 非空`);
    assert.ok(manifest.version.length > 0, `${name}.version 非空`);
  }
});

test('声明了 route/aiTool/lifecycle handler 的插件，handler 文件必须存在', () => {
  for (const name of listPluginDirs()) {
    const manifest = JSON.parse(
      fs.readFileSync(path.join(PLUGINS_DIR, name, 'plugin.json'), 'utf8')
    );
    const pluginDir = path.join(PLUGINS_DIR, name);
    const handlers = [];
    for (const t of manifest.aiTools || []) if (t.handler) handlers.push(t.handler);
    for (const r of manifest.routes || []) if (r.handler) handlers.push(r.handler);
    for (const h of [manifest.lifecycle?.onLoad, manifest.lifecycle?.onUnload]) {
      if (h) handlers.push(h);
    }
    for (const rel of handlers) {
      assert.ok(
        fs.existsSync(path.resolve(pluginDir, rel)),
        `插件 ${name} 声明的 handler 文件缺失: ${rel}`
      );
    }
  }
});
