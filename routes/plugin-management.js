/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// ============================================================
// Plugin management routes — list / inspect / reload / toggle / scaffold
// plugins. Extracted from routes/index.js (Phase-2 #7 split) to keep the
// aggregator lean. The PluginLoader instance is created inside
// setupRoutes() and passed in as a parameter (this module is stateless).
// ============================================================
const fs = require('fs');
const path = require('path');
const express = require('express');

/**
 * @param {import('../lib/plugin-loader').PluginLoader} pluginLoader
 * @returns {import('express').Router}
 */
function createPluginManagementRouter(pluginLoader) {
  const router = express.Router();

  router.get('/plugins', (req, res) => {
    res.json({ plugins: pluginLoader.listPlugins() });
  });

  // ── GET /api/plugins/all — 列出所有插件（含已禁用的） ──
  // NOTE: must be before /plugins/:name to avoid :name matching "all"
  router.get('/plugins/all', (req, res) => {
    const all = pluginLoader.listAllPlugins();
    res.json({ plugins: all, total: all.length });
  });

  router.get('/plugins/:name', (req, res) => {
    const plugin = pluginLoader.getPlugin(req.params.name);
    if (!plugin) return res.status(404).json({ error: 'Plugin not found' });
    res.json(plugin);
  });

  router.post('/plugins/:name/reload', (req, res) => {
    const result = pluginLoader.reloadPlugin(req.params.name);
    if (!result.success) return res.status(400).json({ error: result.error });
    res.json({ success: true });
  });

  // ── POST /api/plugins/:name/toggle — 启用/禁用插件 ──
  router.post('/plugins/:name/toggle', (req, res) => {
    const { enabled } = req.body;
    if (typeof enabled !== 'boolean') {
      return res.status(400).json({ error: '"enabled" (boolean) is required' });
    }
    const result = pluginLoader.setPluginEnabled(req.params.name, enabled);
    if (!result.success) return res.status(400).json({ error: result.error });
    res.json({ success: true, enabled });
  });

  // ── POST /api/plugins/create — 插件脚手架 ──
  router.post('/plugins/create', (req, res) => {
    const { name, description, author, version, features } = req.body;

    if (!name || typeof name !== 'string') {
      return res.status(400).json({ error: '"name" (string) is required' });
    }
    // 验证插件名格式：只允许小写字母、数字、连字符
    if (!/^[a-z0-9-]+$/.test(name)) {
      return res.status(400).json({ error: 'Plugin name must be kebab-case (lowercase letters, numbers, hyphens)' });
    }

    const pluginDir = path.join(pluginLoader._pluginsDir, name);
    if (fs.existsSync(pluginDir)) {
      return res.status(409).json({ error: `Plugin directory "${name}" already exists` });
    }

    // 构建插件清单
    const manifest = {
      name,
      version: version || '0.1.0',
      description: description || '',
      author: author || '',
      license: 'MIT',
    };

    // 根据选择的特性添加对应的字段
    const selectedFeatures = Array.isArray(features) ? features : [];

    // 创建 handlers 目录
    const handlersDir = path.join(pluginDir, 'handlers');
    fs.mkdirSync(handlersDir, { recursive: true });

    // 创建 ui 目录
    const uiDir = path.join(pluginDir, 'ui');
    fs.mkdirSync(uiDir, { recursive: true });

    if (selectedFeatures.includes('cli') || selectedFeatures.includes('all')) {
      manifest.clis = [{
        id: `${name  }-tool`,
        name: `${name  }-tool`,
        path: `${name  }-tool`,
        category: 'tool',
        type: 'batch',
        args: [],
        init: '',
      }];
    }

    if (selectedFeatures.includes('workflow') || selectedFeatures.includes('all')) {
      manifest.workflows = [{
        id: `${name  }-workflow`,
        name: `${name  } Workflow`,
        description: `A workflow for ${  name}`,
        icon: '🔌',
        steps: [
          { id: 'step1', label: 'Step 1', agentId: 'opencode', task: 'The first step' },
        ],
      }];
    }

    if (selectedFeatures.includes('aiTool') || selectedFeatures.includes('all')) {
      manifest.aiTools = [{
        name: `${name  }_action`,
        description: `Custom action for ${  name}`,
        parameters: {
          type: 'object',
          properties: {
            input: { type: 'string', description: 'Input value' },
          },
          required: ['input'],
        },
        handler: 'handlers/ai-tool.js',
      }];
      // 创建 AI tool handler 模板
      const aiToolContent = `module.exports = {
  execute: async (args, context) => {
    const { input } = args;
    // TODO: implement your custom logic here
    return \`Processed: \${input}\`;
  }
};\n`;
      fs.writeFileSync(path.join(handlersDir, 'ai-tool.js'), aiToolContent, 'utf-8');
    }

    if (selectedFeatures.includes('route') || selectedFeatures.includes('all')) {
      manifest.routes = [{
        method: 'GET',
        path: `/api/plugins/${  name  }/data`,
        handler: 'handlers/route.js',
      }];
      // 创建 route handler 模板
      const routeContent = `module.exports = function handler(req, res) {
  res.json({ plugin: '${name}', status: 'ok' });
};\n`;
      fs.writeFileSync(path.join(handlersDir, 'route.js'), routeContent, 'utf-8');
    }

    if (selectedFeatures.includes('ui') || selectedFeatures.includes('all')) {
      manifest.ui = {
        scripts: ['ui/panel.js'],
      };
      // 创建 UI panel 模板
      const panelContent = `(function() {
  'use strict';
  const UIR = window.QCLI?.UIRegistry;
  if (!UIR) return;

  UIR.registerTab('${name}:panel', {
    icon: '🔌',
    label: '${name}',
    order: 50,
    render: function(container) {
      container.innerHTML = '<div style="padding:20px;color:var(--text-primary);">'
        + '<h3>${name}</h3>'
        + '<p>Your plugin panel is ready!</p>'
        + '</div>';
    },
  });
})();\n`;
      fs.writeFileSync(path.join(uiDir, 'panel.js'), panelContent, 'utf-8');
    }

    if (selectedFeatures.includes('mcp') || selectedFeatures.includes('all')) {
      manifest.mcpServers = [{
        name: `${name  }-mcp`,
        command: 'node',
        args: ['mcp-server.js'],
        env: {},
      }];
    }

    // 创建 lifecycle 钩子模板（先构建完整的 manifest 再一次性写入）
    if (selectedFeatures.includes('lifecycle') || selectedFeatures.includes('all')) {
      manifest.lifecycle = {
        onLoad: 'handlers/init.js',
        onUnload: 'handlers/cleanup.js',
      };

      const initContent = `module.exports = async function onLoad(context) {
  const { plugin, pluginLoader } = context;
  console.log('[Plugin] ${name} loaded');
  // TODO: initialize your plugin
};\n`;
      fs.writeFileSync(path.join(handlersDir, 'init.js'), initContent, 'utf-8');

      const cleanupContent = `module.exports = async function onUnload(context) {
  const { plugin } = context;
  console.log('[Plugin] ${name} unloaded');
  // TODO: cleanup resources
};\n`;
      fs.writeFileSync(path.join(handlersDir, 'cleanup.js'), cleanupContent, 'utf-8');
    }

    // 一次性写入完整的 plugin.json
    fs.writeFileSync(path.join(pluginDir, 'plugin.json'), JSON.stringify(manifest, null, 2), 'utf-8');

    console.log(`[PluginLoader] Created plugin scaffold: ${name} (features: ${selectedFeatures.join(', ') || 'minimal'})`);

    // 尝试加载新创建的插件
    let loadResult = null;
    try {
      const result = pluginLoader.createPluginFromScaffold(name);
      loadResult = result;
    } catch (err) {
      loadResult = { success: false, error: err.message };
    }

    res.status(201).json({
      success: true,
      plugin: {
        name,
        version: manifest.version,
        description: manifest.description,
        author: manifest.author,
        path: name,
        manifest,
      },
      loadResult,
      message: loadResult?.success
        ? `Plugin "${name}" created and loaded successfully`
        : `Plugin "${name}" created but could not be loaded: ${loadResult?.error || 'unknown error'}`,
    });
  });

  return router;
}

module.exports = createPluginManagementRouter;
