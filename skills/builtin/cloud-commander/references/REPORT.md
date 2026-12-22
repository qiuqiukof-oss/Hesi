# REPORT 模板（Local → Web 的单步回报）

```text
# REPORT step_id=<N> status=success|failed|partial
## 变更
- <文件/资产，相对 workspace 路径>（无变更写「无」）
## 验证结果（对照 verify_rule）
- <verify_rule> => pass|fail
  关键输出（≤ 800 字符）：
  ```text
  <命令/检查的实际输出摘要>
  ```
## 报错 / 偏差
- <报错摘要、被安全门拦截的级别与原因；没有写「无」>
## 产物
- commander/artifacts/<step-N>.png（若有截图）
## STATE 摘要（≤ 1500 字符）
- 目标：...；已完成：...；未完成/阻塞：...；关键决策：...
---
请只按协议块回复（<<<CMD_JSON>>>...<<<END_CMD>>> 或 <<<PROJECT_DONE>>>...<<<END_DONE>>>）。当前 step_id=<N> 的回报结束。
```

要点：
- 单次回报总长 ≤ `report_max_chars`（默认 2000），超长先截断命令输出再上报。
- 安全门拦截时写 `status=failed`，并在「报错 / 偏差」写明 `reason=blocked` 与级别（L2 需人工确认 / L3 默认拒绝）。
- 不要伪造验证结果；未跑验证就写 `verify => not_run` 并说明原因。
