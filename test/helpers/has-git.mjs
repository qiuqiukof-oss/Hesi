// 低危15 修复：探测本机是否可用 git。
// Plan 相关测试（快照/回滚、tmpRepo）依赖 git 子进程；Windows 本地开发环境
// 可能未安装 git。若无 git，相关测试应优雅跳过（test.skip），而非整组失败。
import { execSync } from 'node:child_process';

let cached;
export function detectGit() {
  if (cached !== undefined) return cached;
  try {
    execSync('git --version', { stdio: 'ignore' });
    cached = true;
  } catch {
    // 无 git 二进制 / 不在 PATH → 视为不可用
    cached = false;
  }
  return cached;
}

export const hasGit = detectGit();
