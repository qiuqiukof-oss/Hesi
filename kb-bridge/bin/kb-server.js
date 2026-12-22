#!/usr/bin/env node
/**
 * KB-Bridge 服务入口：构建索引 → 启动 HTTP + MCP(SSE) 服务 → 轮询同步。
 *
 * 环境变量（均带合理默认值，零依赖、可离线）：
 *   KB_BRIDGE_HOST        监听地址      默认 127.0.0.1
 *   KB_BRIDGE_PORT        监听端口      默认 8900
 *   KB_BRIDGE_TOKEN       鉴权 token    默认空（开发模式，启动打印 WARN）
 *   KB_BRIDGE_PACKS       行业包目录    默认 <root>/packs
 *   KB_BRIDGE_SOURCES     本地源目录    默认 <root>/sources/local
 *   KB_BRIDGE_DATA        数据/索引目录 默认 <root>/data
 *   KB_BRIDGE_WEBUI       Web UI 目录   默认 <root>/webui
 *   KB_BRIDGE_QNA         启用服务端生成 默认关（置 1 开启，需自担 Key 风险）
 *   KB_BRIDGE_LICENSE_MAX 许可企业数上限 默认不限（开发模式）
 *   KB_BRIDGE_SYNC_MS     同步轮询间隔  默认 60000
 */

'use strict';

const path = require('path');
const { Engine } = require('../lib/engine');
const { License } = require('../lib/license');
const { createServer } = require('../lib/server');

const ROOT = path.join(__dirname, '..');
const env = process.env;

const config = {
  host: env.KB_BRIDGE_HOST || '127.0.0.1',
  port: Number(env.KB_BRIDGE_PORT) || 8900,
  token: env.KB_BRIDGE_TOKEN || '',
  packsDir: path.resolve(ROOT, env.KB_BRIDGE_PACKS || 'packs'),
  sourcesDir: env.KB_BRIDGE_SOURCES ? path.resolve(env.KB_BRIDGE_SOURCES) : path.join(ROOT, 'sources', 'local'),
  dataDir: path.resolve(ROOT, env.KB_BRIDGE_DATA || 'data'),
  webuiDir: path.resolve(ROOT, env.KB_BRIDGE_WEBUI || 'webui'),
  qna: env.KB_BRIDGE_QNA === '1',
  syncMs: Number(env.KB_BRIDGE_SYNC_MS) || 60000,
};

const license = new License({ dataDir: config.dataDir, maxEnterprises: env.KB_BRIDGE_LICENSE_MAX ? Number(env.KB_BRIDGE_LICENSE_MAX) : undefined });

async function main() {
  console.log('[kb-bridge] 构建索引…');
  const engine = new Engine({ packsDir: config.packsDir, sourcesDir: config.sourcesDir, dataDir: config.dataDir });
  const idx = await engine.buildIndex();
  console.log(`[kb-bridge] 已加载 ${idx.packCount} 个知识包，${idx.docCount} 条文档/FAQ/本地块`);

  if (!config.token) {
    console.warn('[kb-bridge] ⚠ 未设置 KB_BRIDGE_TOKEN，任何人可访问。暴露到网络前请先设置 token。');
  }

  const server = createServer({ engine, license, config });
  server.listen(config.port, config.host, () => {
    console.log(`[kb-bridge] 服务已启动：http://${config.host}:${config.port}`);
    console.log(`[kb-bridge]   Web UI:        http://${config.host}:${config.port}/`);
    console.log(`[kb-bridge]   MCP(SSE):      http://${config.host}:${config.port}/mcp`);
    console.log(`[kb-bridge]   API search:    POST http://${config.host}:${config.port}/api/search`);
  });

  // 增量同步轮询：周期性重扫 packs/ 与 sources/local，使新包/新文档热插拔生效。
  // 即便本地源目录不存在也照常轮询（scanLocal 对缺失目录优雅返回 []），
  // 这样「丢一个包文件夹即生效」的承诺在运行时也成立。
  setInterval(async () => {
    try {
      await engine.sync();
    } catch (e) {
      console.warn(`[kb-bridge] 同步失败：${e.message}`);
    }
  }, config.syncMs);
  console.log(`[kb-bridge] 索引同步轮询已开启（${config.syncMs}ms）`);
}

main().catch((e) => {
  console.error('[kb-bridge] 启动失败：', e);
  process.exit(1);
});
