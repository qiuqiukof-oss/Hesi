/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */
// @ts-check
// ============================================================
// 常驻调度器（P1-3）— 轻量轮询 data/pending-plans/ 自动执行
//
// 逻辑：
//   1. 扫描 data/pending-plans/ 目录中的 *.json 文件
//   2. 按文件 mtime 排序（FIFO），串行逐个执行
//   3. 每个 plan 执行完写 result 到 data/plan-outputs/
//   4. 单实例锁（pending-plans/.lock），防多进程并发
//   5. 全局并发上限 1（简单顺序，后续可升至 agent-concurrency 同款 3）
//
// 启用：server.js 中 startScheduler({ cwd, intervalMs: 5000 })
// 关闭：环境变量 HESI_SCHEDULER_ENABLED=0 或未调用 startScheduler
// ============================================================

const fs = require('fs');
const path = require('path');

const POLL_INTERVAL_MS = 5000;

// Phase4 (P1-3 调度器重试护栏)：
//   - 重试上限：同一 plan 最多执行 MAX_RETRIES 次（含首次）；达到上限仍未成功 → 移 failed/。
//   - 成功路径原子标记防重跑：rename 到 done/ 目录（同卷原子操作），替代原 unlinkSync
//     （safe-delete 拦截时失败会保留入队文件 → 下次 tick 重复执行有副作用的 plan）。
//   - 失败重试计数写回 plan._schedRetries（随文件持久化，重启后仍累计）。
const MAX_RETRIES = 3;

let _running = false;
let _timer = null;
// bug 修复（2026-08-04 全局纠错）：原单实例锁用 data/pending-plans/.lock 文件
// 存 pid——但环境层 safe-delete 会拦截 fs.unlinkSync 并可能抛异常（fail-closed
// 进回收站失败时），导致：① tick 抛异常 ② 锁文件残留 → 后续 tick 判"活锁"
// 死循环 → plan 永远无法调度。Hesi 单进程（4264 端口占用天然防多实例），
// 文件锁无必要——改用进程内重入锁，彻底绕开文件删除。
let _lockHeld = false;

/**
 * @param {{ cwd?: string, intervalMs?: number, runPlanImpl?: Function }} [opts]
 *        runPlanImpl — 测试缝：注入自定义执行器；缺省用真实 runPlan。
 * @returns {{ stop: () => void }}
 */
function startScheduler(opts = {}) {
  if (_timer) return { stop: () => {} }; // 已启动，幂等
  const cwd = opts.cwd || process.cwd();
  const intervalMs = opts.intervalMs || POLL_INTERVAL_MS;
  const queueDir = path.join(cwd, 'data', 'pending-plans');

  // 确保目录存在
  if (!fs.existsSync(queueDir)) fs.mkdirSync(queueDir, { recursive: true });

  _running = true;

  const tick = async () => {
    if (!_running) return;
    // 进程内重入锁：上一次 tick 未结束（长任务 await 中）→ 跳过，防并发执行
    if (_lockHeld) return;
    _lockHeld = true;
    try {
      const files = fs.readdirSync(queueDir)
        .filter((f) => f.endsWith('.json'))
        .map((f) => {
          // P3-1：并发删除竞态——文件在 readdir 后被删，statSync 抛错会让整轮跳过。
          // per-file try/catch：失败的文件跳过，其余照常。
          try {
            const p = path.join(queueDir, f);
            return { name: f, path: p, mtime: fs.statSync(p).mtimeMs };
          } catch { return null; }
        })
        .filter((x) => x !== null)
        .sort((a, b) => a.mtime - b.mtime); // FIFO

      if (files.length === 0) return;

      // 取第一个待执行
      const file = files[0];
      let plan = null;
      try { plan = JSON.parse(fs.readFileSync(file.path, 'utf8')); } catch { plan = null; }

      if (!plan || !Array.isArray(plan.steps)) {
        // 非法 plan → 移到 failed 目录
        const failedDir = path.join(queueDir, 'failed');
        if (!fs.existsSync(failedDir)) fs.mkdirSync(failedDir, { recursive: true });
        fs.renameSync(file.path, path.join(failedDir, file.name));
        return;
      }

      // Phase4：读回已累计的重试次数（随 plan 文件持久化）
      const retries = (typeof plan._schedRetries === 'number' && plan._schedRetries > 0) ? plan._schedRetries : 0;

      // 执行
      const execId = `sched-${Date.now().toString(36)}`;
      const { runPlan } = require('../routes/ai-tools/run-plan');
      const run = opts.runPlanImpl || runPlan;
      console.log(`[scheduler] 开始执行: ${file.name} (execId=${execId}, attempt=${retries + 1}/${MAX_RETRIES})`);

      try {
        const result = await run(plan, { cwd, execId });
        // 写结果
        const outDir = path.join(cwd, 'data', 'plan-outputs');
        if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });
        fs.writeFileSync(path.join(outDir, `${execId}-result.json`), JSON.stringify(result, null, 2), 'utf8');

        // Phase4 成功路径：原子 rename 到 done/ 目录防重跑（同卷 rename 不会失败；
        // 万一跨卷/被占，退化为 unlink——两者都失败才保留，避免重复执行有副作用的 plan）。
        const doneDir = path.join(queueDir, 'done');
        try {
          if (!fs.existsSync(doneDir)) fs.mkdirSync(doneDir, { recursive: true });
          fs.renameSync(file.path, path.join(doneDir, file.name));
        } catch {
          try { fs.unlinkSync(file.path); } catch { /* 极端情况：保留入队文件 */ }
        }
        console.log(`[scheduler] 完成: ${file.name} status=${result && result.status}`);
      } catch (e) {
        console.warn(`[scheduler] 失败: ${file.name} ${e.message}`);
        if (retries + 1 >= MAX_RETRIES) {
          // 已达重试上限 → 移 failed/ 供人工检查，不再无限重试
          const failedDir = path.join(queueDir, 'failed');
          try {
            if (!fs.existsSync(failedDir)) fs.mkdirSync(failedDir, { recursive: true });
            fs.renameSync(file.path, path.join(failedDir, file.name));
            console.warn(`[scheduler] 已达重试上限(${MAX_RETRIES})，移至 failed/: ${file.name}`);
          } catch (re) {
            console.warn(`[scheduler] 移至 failed/ 失败: ${re.message}`);
          }
        } else {
          // 未达上限 → 重试计数 +1 写回，保留在 pending 队列等下次 tick
          try {
            plan._schedRetries = retries + 1;
            fs.writeFileSync(file.path, JSON.stringify(plan, null, 2), 'utf8');
          } catch { /* 计数写回失败则下次仍按原样重试 */ }
        }
      }
    } catch (e) {
      console.warn('[scheduler] tick 异常:', e.message);
    } finally {
      _lockHeld = false; // 释放进程内重入锁
    }
  };

  _timer = setInterval(tick, intervalMs);
  tick(); // 立即跑一次

  const stop = () => {
    _running = false;
    if (_timer) { clearInterval(_timer); _timer = null; }
  };

  return { stop };
}

module.exports = { startScheduler };
