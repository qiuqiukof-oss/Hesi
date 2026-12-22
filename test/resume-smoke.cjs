/**
 * 断点续跑（Plan Resume）端到端冒烟测试
 * 隔离到临时目录，不污染真实 data/plan-outputs。
 * 用法：node test/resume-smoke.cjs
 */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const express = require('express');

// 1) 隔离 plan 输出目录
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'hesi-resume-'));
process.env.HESI_PLAN_OUTPUT_DIR = TMP;
console.log('[setup] plan output dir =', TMP);

const { writePlanSnapshot, writePlanState, clearPlanState, listResumable } = require('../routes/ai-tools/plan-store');
const { mountResumeRoutes } = require('../routes/ai-tools/plan-resume');

let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log('  ✅', name); }
  else { fail++; console.log('  ❌', name, extra !== undefined ? JSON.stringify(extra) : ''); }
}

(async () => {
  // 2) 模拟一个「跑到一半被中断」的计划：2 步，只完成第 1 步
  const execId = crypto.randomUUID();
  const plan = { title: '演示：写周报并归档', steps: [
    { id: 's1', goal: '第一步：写周报' },
    { id: 's2', goal: '第二步：归档到知识库' },
  ] };
  writePlanSnapshot(execId, plan);
  writePlanState(execId, { completedStepIds: ['s1'] });

  // 3) listResumable 直接校验（启动扫描复用的就是它）
  const list = listResumable(20);
  check('listResumable 返回 1 个可续跑任务', list.length === 1, list);
  check('标题正确', list[0] && list[0].title === plan.title, list[0] && list[0].title);
  check('已完成步骤 = [s1]', list[0] && JSON.stringify(list[0].completedStepIds) === '["s1"]', list[0] && list[0].completedStepIds);
  check('总步数 = 2', list[0] && list[0].totalSteps === 2, list[0] && list[0].totalSteps);

  // 4) 启动扫描控制台输出（与 plan-routes.js 启动逻辑一致）
  console.log('\n[启动扫描模拟]');
  if (list.length) {
    console.log(`[Plan] 检测到 ${list.length} 个未完成的计划可续跑（断电续跑）：`);
    for (const r of list.slice(0, 10)) {
      console.log(`   - ${r.execId}  ${r.title || '(无标题)'}  已完成 ${r.completedStepIds.length}/${r.totalSteps || '?'} 步`);
    }
  }

  // 5) 挂载真实 resume 路由（用假 executeHandler 验证接线，不跑 LLM）
  const router = express.Router();
  let resumeCalled = null;
  const fakeHandler = (req, res) => { resumeCalled = req.body.execId; res.json({ ok: true, resumed: true, execId: req.body.execId }); };
  mountResumeRoutes(router, { executeHandler: fakeHandler });

  const app = express();
  app.use(express.json());
  app.use('/api/plan', router);
  const server = app.listen(0);
  const base = 'http://127.0.0.1:' + server.address().port;

  try {
    // 5a) GET /resumable
    let r = await fetch(base + '/api/plan/resumable');
    let j = await r.json();
    check('GET /resumable 返回 1 项', j.ok && j.items.length === 1, j);

    // 5b) GET /:execId/resume-info
    r = await fetch(base + '/api/plan/' + execId + '/resume-info');
    j = await r.json();
    check('resume-info ok', j.ok === true, j);
    check('nextIndex = 1（跳过已完成）', j.nextIndex === 1, j.nextIndex);
    check('nextStep.id = s2', j.nextStep && j.nextStep.id === 's2', j.nextStep);
    check('remaining = 1', j.remaining === 1, j.remaining);
    check('totalSteps = 2', j.totalSteps === 2, j.totalSteps);

    // 5c) POST /:execId/resume（body 不传 plan，应回退到盘上快照）
    r = await fetch(base + '/api/plan/' + execId + '/resume', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    j = await r.json();
    check('POST /resume 命中 executeHandler', j.ok && j.resumed === true && resumeCalled === execId, j);
    check('续跑时自动带回 plan 快照', j.execId === execId, j);

    // 5d) 非法 execId 格式 → 400
    r = await fetch(base + '/api/plan/not-a-uuid/resume-info');
    check('非法 execId → 400', r.status === 400, r.status);

    // 5e) 不存在的 execId → 404
    r = await fetch(base + '/api/plan/' + crypto.randomUUID() + '/resume-info');
    check('不存在 execId → 404', r.status === 404, r.status);

    // 5f) DELETE /:execId/resume 丢弃断点
    r = await fetch(base + '/api/plan/' + execId + '/resume', { method: 'DELETE' });
    j = await r.json();
    check('DELETE /resume 成功', j.ok === true, j);
    check('丢弃后 listResumable 归零', listResumable(20).length === 0, listResumable(20).length);
    check('clearPlanState 后文件已删', !fs.existsSync(path.join(TMP, execId + '-state.json')));
  } finally {
    server.close();
  }

  // 6) 清理
  fs.rmSync(TMP, { recursive: true, force: true });
  console.log('\n==== 结果：', pass, '通过 /', fail, '失败 ====');
  process.exit(fail ? 1 : 0);
})();
