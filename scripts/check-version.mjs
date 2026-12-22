#!/usr/bin/env node
/**
 * check-version.mjs — 版本号一致性守卫
 *
 * 版本号的「单一事实源」是 package.json 的 version 字段。CHANGELOG.md 顶部
 * 的 `## [vX]` heading 必须与之一致（人类可读的留痕），git tag `vX` 是发版时
 * 打的不可变快照。
 *
 * 本脚本在发版前运行（建议接 husky pre-push 或 CI），发现三者不一致直接退出 1。
 *   - package.json.version 与 CHANGELOG 顶部 heading 不一致 => 硬失败
 *   - git tag `v{version}` 不存在 => 警告（tag 在发版步骤才打，开发期允许缺失）
 *
 * 用法：node scripts/check-version.mjs
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { execFileSync } from 'node:child_process';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

function readJSON(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

function getPackageVersion() {
  const pkg = readJSON(join(ROOT, 'package.json'));
  return String(pkg.version || '').trim();
}

function getChangelogTopVersion() {
  const text = readFileSync(join(ROOT, 'CHANGELOG.md'), 'utf8');
  // 取第一个 `## [vX]` 形式的 heading（跳过文件头注释/说明）
  const m = text.match(/^##\s*\[v([^\]]+)\]/m);
  return m ? `v${m[1].trim()}` : '';
}

function tagExists(v) {
  try {
    const out = execFileSync('git', ['tag', '-l', v], {
      cwd: ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return out.trim().split('\n').includes(v);
  } catch {
    return false; // 非 git 环境或 git 不可用：跳过 tag 检查
  }
}

const pkgVer = `v${getPackageVersion()}`;
const clVer = getChangelogTopVersion();

let failed = false;

if (!pkgVer || pkgVer === 'v') {
  console.error('❌ package.json 缺少合法的 version 字段');
  failed = true;
} else if (pkgVer !== clVer) {
  console.error(`❌ 版本号不一致：`);
  console.error(`   package.json : ${pkgVer}`);
  console.error(`   CHANGELOG 顶部: ${clVer || '(未找到 ## [vX] heading)'}`);
  console.error('   请运行 node scripts/bump-version.mjs <新版本> 统一（package.json 为单一事实源）。');
  failed = true;
} else {
  console.log(`✅ 版本号一致：${pkgVer}`);
}

if (pkgVer && pkgVer !== 'v' && !tagExists(pkgVer)) {
  console.warn(`⚠️  git tag ${pkgVer} 尚不存在（发版时再打，开发期可忽略此警告）`);
}

process.exit(failed ? 1 : 0);
