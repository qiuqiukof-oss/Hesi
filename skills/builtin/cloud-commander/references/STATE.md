# STATE 模板（`<workspace>/commander/STATE.md`）

```markdown
# Commander State

- 更新时间：<ISO 时间>
- 引擎：gemini | chatgpt
- 项目目标：<goal>
- Workspace：<workspace>
- human_in_loop：true | false
- max_loops：<N>

## 约束与边界
- 仅操作 workspace 内文件；敏感文件禁止外发（.env / 密钥 / Cookie / 凭据）
- <其它用户约束>

## 当前进度
- 当前 step_id：<N（或 0 未开始）>
- 当前状态：init | aligning | executing | waiting_human | done | aborted | circuit_broken
- 已完成步骤：
  - step 1：<title> — success
  - ...
- 未完成 / 阻塞：
  - <...>

## 关键决策
- <时间> <问题> => <选择>（理由：...）

## 产物
- commander/PLAN.md
- commander/DECISIONS.md
- commander/TRANSCRIPT.md
- commander/REPORT.md
- commander/artifacts/...
```
