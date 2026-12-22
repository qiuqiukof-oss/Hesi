/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// CDP 持久化 profile 的启动前准备。
//
// 以前每次拉起 CDP 浏览器（托盘窗口版 / 服务端 headless 兜底）都会把整个
// data/cdp-profile 删掉重建，本意只是清掉“会话恢复”防止强制关闭后下次多开
// 一个恢复页；副作用是 Cookie、网站登录态、localStorage、设置、缓存全被清空。
//
// 现在只清理会话恢复文件（Default/Sessions 及 Current/Last Session/Tabs），
// 保留登录态与站点数据；并把退出标记改成 Normal，避免 Chromium 弹出
// “要恢复页面吗”的气泡。
'use strict';

const fs = require('fs');
const path = require('path');

/** 会话恢复状态文件（相对 profile 根目录）—— 只清这些，不动 Cookie/Storage/Preferences */
const SESSION_RESTORE_FILES = [
  'Current Session',
  'Current Tabs',
  'Last Session',
  'Last Tabs',
  path.join('Default', 'Current Session'),
  path.join('Default', 'Current Tabs'),
  path.join('Default', 'Last Session'),
  path.join('Default', 'Last Tabs'),
];

/**
 * 把 Default/Preferences 里的退出标记改成正常退出。
 * Chromium 在强制结束（taskkill）后会把 exit_type 记为 Crashed，下次启动弹恢复气泡。
 * @param {string} prefsPath
 */
function markExitClean(prefsPath) {
  try {
    if (!fs.existsSync(prefsPath)) return;
    const prefs = JSON.parse(fs.readFileSync(prefsPath, 'utf8'));
    if (!prefs || typeof prefs !== 'object') return;
    prefs.profile = prefs.profile && typeof prefs.profile === 'object' ? prefs.profile : {};
    prefs.profile.exit_type = 'Normal';
    prefs.profile.exited_cleanly = true;
    fs.writeFileSync(prefsPath, JSON.stringify(prefs));
  } catch (e) { /* 损坏的 Preferences 等：忽略，浏览器会自愈 */ }
}

/**
 * 启动前准备 profile：确保目录存在，只清会话恢复状态，保留登录态/设置/缓存。
 * @param {string} profileDir
 */
function prepareProfileForLaunch(profileDir) {
  fs.mkdirSync(profileDir, { recursive: true });
  for (const rel of SESSION_RESTORE_FILES) {
    try { fs.rmSync(path.join(profileDir, rel), { force: true }); } catch (e) { /* ignore */ }
  }
  // 新版 Chromium 的会话恢复数据都在 Default/Sessions/ 目录下
  try { fs.rmSync(path.join(profileDir, 'Default', 'Sessions'), { recursive: true, force: true }); } catch (e) { /* ignore */ }
  markExitClean(path.join(profileDir, 'Default', 'Preferences'));
}

module.exports = { prepareProfileForLaunch, markExitClean, SESSION_RESTORE_FILES };
