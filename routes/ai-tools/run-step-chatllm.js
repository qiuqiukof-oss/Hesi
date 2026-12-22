/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// P4（做减法）：从 run-plan.js 抽出 Track B「单步 ChatLLM 执行器」。
// run-plan.js 在加载期 require 本模块以取 runStepViaChatLLM，此时 run-plan 自身
// 尚未加载完成，且 run-plan 的导出块用 `module.exports = {...}` 整体重赋值，
// 故对 run-plan 的共享符号（buildLockedTermsPrompt / PLAN_STEP_SYSTEM_PROMPT /
// planStepTools / pushLockedTerms / extractFileNames）一律采用「函数体内懒 require」，
// 调用时 run-plan 已完全加载、module.exports 已定型，循环引用安全。
// 导出契约：runStepViaChatLLM(task, step, plan, runtime, extra) 签名与行为零变更。

async function runStepViaChatLLM(task, step, plan, runtime, extra = {}) {
  // 循环引用安全：调用期再取 run-plan 最终导出（见文件头注释）。
  const runPlanModule = require('./run-plan');
  const {
    buildLockedTermsPrompt,
    PLAN_STEP_SYSTEM_PROMPT,
    planStepTools,
    pushLockedTerms,
    extractFileNames,
  } = runPlanModule;

  const goal = step.goal || task.label || task.id || '未命名步骤';
  const actionHint = step.action || '';
  const scope = Array.isArray(plan && plan.scope_paths) ? plan.scope_paths : [];
  const forbidden = Array.isArray(plan && plan.forbidden) ? plan.forbidden : [];
  // B4：anti-loop 动态提示——上一步若被判定为原地重复（STALL），把原因注入本步 user，
  // 配合 PLAN_STEP_SYSTEM_PROMPT 第 5 条与 B1 前序失败指纹，合力「换思路」而非重复踩坑。
  const retryHint = extra.retryHint ? `\n⚠️ 上一步检测到原地重复（${extra.retryHint}）：请勿重复完全相同的操作，若需重试必须更换参数或思路，并说明与上次尝试的差异。` : '';
  const lockedTermsHint = buildLockedTermsPrompt(extra && extra.lockedTerms);
  const user = [
    `步骤目标：${goal}`,
    actionHint ? `参考动作/指令：${actionHint}` : '',
    `计划约束：scope_paths=${JSON.stringify(scope)}，forbidden=${JSON.stringify(forbidden)}`,
    lockedTermsHint ? lockedTermsHint : '',
    `请用可用工具完成该目标，完成后用中文简述你做了什么。`,
    retryHint,
  ].filter(Boolean).join('\n');
  // B1：跨步上下文继承——若上一步返回了（已裁剪/封顶的）消息数组，则以其为起点，
  // 让后续步骤能看到前序工具结果/失败指纹，避免「失忆式」短步重复踩坑。
  // 首步或无可继承上下文时退回 [system, user] 原行为。依赖 nonStreamingChat 内部
  // 每轮 trimHistory/capToolRounds 防无限膨胀（与流式一致）。
  const messages = (Array.isArray(extra.priorMessages) && extra.priorMessages.length)
    ? extra.priorMessages.slice() // 浅拷贝，避免跨步污染同一引用
    : [{ role: 'system', content: PLAN_STEP_SYSTEM_PROMPT }];
  messages.push({ role: 'user', content: user });
  try {
    // 延迟加载 chat 管线（避免拖慢 plan 模块与测试）
    const { nonStreamingChat } = require('../chat');
    const result = await nonStreamingChat(
      messages,
      runtime.apiKey,
      runtime.model,
      runtime.provider,
      runtime.baseUrl,
      extra.broadcastFn || null,
      extra.sessionId || '',
      planStepTools(),
    );
    const output = String((result && result.content) ? result.content : '').slice(0, 5000);
    if (result && result.timedout && !output) {
      return { status: 'error', output: 'AI 助手执行超时（3 分钟），未产出结果' };
    }
    if (!output) {
      return { status: 'error', output: 'AI 助手未产出任何结果（可能工具调用未达成目标）' };
    }
    // 阶段1：从工具结果(tool role)提取真实文件名，锁定进 lockedTerms（跨步持久）
    if (extra && extra.lockedTerms && Array.isArray(result && result.messages)) {
      for (const msg of result.messages) {
        if (msg && msg.role === 'tool' && msg.content) {
          pushLockedTerms(extra.lockedTerms, extractFileNames(msg.content));
        }
      }
    }
    // B1：把本轮（已裁剪/封顶的）消息数组回传，供下一步跨步继承。
    return { status: 'done', output, messages: result ? result.messages : null };
  } catch (e) {
    return { status: 'error', output: `AI 助手执行异常: ${e.message}`, stack: e.stack || null };
  }
}

module.exports = { runStepViaChatLLM };
