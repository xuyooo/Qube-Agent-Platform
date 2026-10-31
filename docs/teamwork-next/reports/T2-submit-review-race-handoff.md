# T2 submit_review / dispatch ACK 竞态实现交接

日期：2026-10-31（Asia/Shanghai）。task `01a17da5-c77f-7701-b54a-b14fadf6aa98`。

- coding_status: **complete**（本次授权的实现修复）。
- validation_status: **pending_claude**。
- acceptance_status: **pending_review / pending_environment**。
- 联合阻断：已交付针对误中断原因的代码修复；**是否解除联合阻断待 Claude 验证，未宣称已验证修复**。
- worktree：`C:/Users/cn-yongxu02/.codex/worktrees/7092/agent-platform`；branch：`codex/teamwork-t2`。
- 开工检查干净，原 HEAD `4c1dfc3d6d85ba28ad4eddf4866c722a5f324928`；已 ff-only 到基线 `a8840acb006bd8e6e6f40e62e8e54d00566b3183`。
- plan_commit：`63ec026e712c63cf601ebc9b5829c48d4b3c3869`；已通过 git show 阅读其中 11 分工规则与重写的 07；未合并共享方案分支。产品契约沿用 3.2.4，代码 base 与 plan_commit 分别记录。
- 代码提交：`3cf1bb15312dca53362a754ba841d666a8ff3140`。本报告独立提交，最终 HEAD 随一次上报给出。
- 最新分工：主对话同步用户要求验证统一交 Claude，方案由 INT 更新为 **3.2.5-draft**。收到调整后未再启动测试、发现、typecheck、lint、build 或环境验证；保留此前已写测试，未继续增加测试。撤回本轮对 README/07/10 的修改，本交付不修改共享方案文件。

## 实现

原 T2 将任何 control_intent 或 epoch 改变都视为必须 interrupt。Agent 合法提交发生在 running 事实投影后、dispatch ACK 返回前时，T1 的 submit_review 与 epoch+1 因而触发当前 turn 的误中断。

`server/run-lifecycle/index.ts` 继续保留严格的 stopped 检查用于新发送与发送前复查；新增私有 mustInterrupt 判断仅供已有执行的观察分支使用。Task 锁内同时读取以下持久事实：

- Task 为 in_progress/blocked，control_intent=submit_review，result_run_id 为本 Run，Task epoch 精确等于 Run epoch+1。
- Run 为 coordinator、无 work_item、有同一 run_id 的持久 Submission、已有 started_at/execution/session，状态 running/waiting_input/unknown，且没有 pending_resolution。
- accepted dispatch 记录的完整 response 等于当前 execution_id，Session 的 task/workspace/role/work_item/current_run 与当前协调员匹配；历史中不存在其它相同或更高 attempt 的协调员。

只有全部匹配才等待原执行自然终态。发送准入遇该例外只能进入 observe，不能进入 send。重复 dispatch 和丢失 ACK 的恢复只按 execution_id 获取事实，保留持久 at-most-once 发送记录；queued/not_sent、prepared 或无匹配发送记录不获豁免。ACK 成功、异常后的 refresh、重复调用均使用锁内结果。显式 interrupt 的行为未改变。

暂停、取消、其它 epoch 变化、旧 attempt、成员、错 result/Session/发送记录仍定向中断。unknown 保留活动占位，不能推导 succeeded；终态仍仅来自 Core 投影，继续吸收后续事实。没有修改 T1 epoch/HTTP/Agent 授权、T3 的 succeeded 前置、公共 schema、D1、F1 fake、Core 或生产装配。

## 已保留测试资产与 Claude 接手范围

以下测试代码均在最新验证分工指令之前编写，原缺陷断言已改为期望行为；它们的存在不构成验收证据。

- `server/run-lifecycle/lifecycle.contract.ts`：既有共享套件基础上增加提交与 ACK 成功/丢失/重启观察、错 result_run/epoch/Submission/Session/attempt、成员、发送记录缺失或错执行、queued 发送限制、unknown 占位等用例。原 PG runner 复用同一套件，无另建 fake 或数据库替代品。
- `test/commands/agent-lifecycle.test.ts`：真实 T1/T2/T3 工厂加既有 F1 ports 的正常/延迟/丢失 ACK、登记→report→submit→自然 succeeded→seal/verify、修改文件后的拒绝，以及重复不重发、暂停抢先、取消覆盖提交、取消后 ACK 异常恢复。
- T1 实际规则只允许 control_intent=none 时暂停，所以组合用例在提交前暂停；取消用例在提交后覆盖控制。未为测试放宽 T1 权限或状态转换。

Claude 需独立审阅上述例外是否足够窄，执行适用的 T1/T2/T3 回归与类型/导入/构建检查，重点核对取消竞争、未发送路径、ACK 只读恢复、终态吸收及真实事务锁行为。分工调整前曾执行本地开发检查，曾遇沙箱临时缓存 EPERM 和测试跨目录引用导致声明构建错误；缓存问题经平台许可使用非沙箱命令，引用问题已在本次提交中去除。这些历史执行不作为本报告的验证结论。

## 限制与调度

当前已知环境中 TEST_DATABASE_URL 缺失；**真实 PostgreSQL 执行数 0**，没有使用 PGlite。真实 Runtime/AFS、生产 MCP 装配和完整用户流程未验收。A0/A1 仍缺产品实现，不只是缺环境。本次 coding complete 不解除任何发布门禁。

共享方案由 INT 统一维护；T1 历史 blocked_cross_package 报告原样保留。INT 核对最终提交和 idle 后可本地集成并恢复原 T4，不以 Claude 已验证为编码放行条件；正确性与联合阻断是否解除仍由 Claude 后续验证。当前本包不启动 T4/T5。本任务不唤醒后继，不修改 integration/main，不 push/PR/部署，无子 Agent。

已直接读取主对话人类消息 `01a18631-237b-7062-a68a-dfb146145029` 的跨会话上报授权。最终提交后停止编辑，仅向 `01a080fb-420b-71d3-b624-e1bae53951ed` 上报一次并立即结束。
