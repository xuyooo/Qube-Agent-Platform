# T2 未 prepare claim 本地停止：产品交接

日期：2026-11-18（Asia/Shanghai）。task `01a17da5-c77f-7701-b54a-b14fadf6aa98`。

- coding_status: **complete**（本次 T5 报告第 1 项所需的 T2 产品修复）。
- validation_status: **pending_claude**。
- acceptance_status: **pending_review / pending_environment**。
- worktree：`C:/Users/cn-yongxu02/.codex/worktrees/7092/agent-platform`；branch：`codex/teamwork-t2`。
- 原 HEAD `bcdb081e95ef45022c70aa0880523f87fd12a35d`，工作区干净，已 ff-only 到 base `eec42b0bd3b2442dc01b126555541eff5a60517f`。
- plan：3.2.5-draft，`63ec026e712c63cf601ebc9b5829c48d4b3c3869`；产品契约沿用 3.2.4。已阅读 07/11、08/10、T5 阻断报告、T2 历史交接和实际 T4/T1/D1 源码。
- 代码提交：`60942a45112b1bdb7578fb443c84fc18bdb1bca5`。报告另行提交；最终 HEAD 由上报和最终回复给出。

## 实现与调用边界

原调用在 claim 后无条件构建 prompt，再保存完整 prepare 输入。pause/cancel 使 T4 buildInitial 拒绝时，dispatch/interrupt 都无法进入 Core，queued claim 因此一直占用活动约束。

本次只修改 `plugins/teamwork/server/run-lifecycle/index.ts` 产品文件。私有 prepareState 在独立事务内先锁 Settings，再锁 owner-scoped Task，统一决定是否允许写 prepare 输入或本地停止。dispatch 在失去控制/epoch、Task 状态/阻塞条件或当前 attempt 资格、Settings disabled、canContinue 拒绝时，不再先依赖 prompt/Host runtime 构建。显式 interrupt 同样可以停止未准备 claim，即使没有 Task 控制意图。

本地停止必须同时满足：无持久 prepare 输入，Run 为 queued，execution_id/session_id 均 null，applied_exec_seq=0，无 started/ended/last_event 时间、result/failure/pending_resolution/outcome/retry，无 dispatch 或 dispatch-uncertain 记录，并且持久 SessionBinding 中没有 current_run_id 指向该 Run。任何不匹配均拒绝本地结论，不清理身份或活动占位以掩盖异常。

**证据前提是完整 prepare 输入必须在任何 Core prepare 调用之前提交且持续保留。** 当前 T2 路径满足该顺序；buildInput 只读取/构建上下文和目标，不允许调用 Core。不能从无 execution_id 或 ACK 丢失单独推断未尝试，也不能把这些内部命令记录按普通请求 TTL 删除。其它组件不能绕过 T2 对该 dispatch_key 调用 Core。

在同一事务中保存：

1. 内部 accepted CommandRecord：scope=`teamwork:run:<run-id>`，request=`stopped-before-prepare`。response 标记 source=`teamwork_unprepared_claim`，包括原因、可选 interrupt request_id、dispatch_key、Run/Task epoch、control_intent、core_prepare_attempted=false 和本地记录时间。
2. D1 saveRun 以旧 applied_exec_seq 做 CAS，将 Run 置 interrupted，设置本地 ended_at 与 failure.code=`stopped_before_prepare`、safe_to_retry=false。execution/session、Core seq、started_at、last_event_at 保持原值，不构造 ManagedExecution 或 Core 观察。
3. 既有 run_changed 事件及事务队列唤醒，再调用已有 applyOutcome，在同一事务应用适用后果、记录 outcome_applied_at 和 outcome 事件/唤醒。任何失败都随事务回滚。Task 暂停/取消和资源收尾仍归 T5/T3。

源码显示现有 RunSchema 和 150 migration 允许空执行身份的 interrupted；D1 saveRun 允许 queued→interrupted 且 seq 仍为 0，同时保留其终态、身份和 outcome CAS 限制。没有扩写 D1/schema/migration 或放宽 T4 授权。

## 并发与恢复语义

输入构建仍在事务外。构建成功后重新按 Settings→Task 锁序检查终态、控制与资格，再保存输入；本地停止先提交时，迟到构建直接看到终态而不写入。若 Task 仍有资格但版本已变化，保留原 version_conflict 拒绝旧输入。

构建抛错时也重新加锁：若取消/暂停/禁用已发生，则执行上述本地停止；若其它 worker 已完成停止，则直接返回；若其它 worker 已保存完整输入，则使用该原载荷继续恢复；仍有资格且无输入时保留原构建错误，不把任意 Host 故障伪装成停止证明。挂起的构建本身不被强制取消，但其它 interrupt/dispatch 可以独立取得锁完成本地停止；挂起调用以后恢复也不能迟写。

**持久 prepare 输入先赢时，本地停止不再适用。** 即使 Core prepare 尚未调用、ACK 丢失或绑定尚未保存，也使用原输入幂等恢复 execution/session 并定向 fence；不重新构建 prompt，不删除记录、不重派 dispatch。Core 不可达时仍保留占位等待恢复，不能本地宣称已停止。

已派发且合法 submit_review 的现有例外不变：已有 prepare 输入直接进入原路径，仍由同一当前协调员、Submission、精确 epoch+1、Session 与发送记录约束决定观察自然终态。未知执行仍占位，Core 终态保持吸收。新的本地终态也使后续 prepare 不再写输入，既有 project 对终态的吸收保持。

## 未执行验证与剩余限制

按 11 和最新派发，本轮没有新增或修改验证资产，没有运行测试、测试发现、typecheck、lint、build、PG/runtime/AFS 或安装依赖。仅执行源码/文档读取、产品编辑与 Git 交付操作。上述为实现语义，不是验证通过结论，validation_status 保持 pending_claude。

Claude 后续应核对锁内停止与输入写入的双向竞争、构建成功/抛错/挂起后的控制变化、已有持久输入及丢 ACK 的恢复和 fence、异常身份记录的保守拒绝、事务事件/队列回滚、真实 D1 CAS/活动约束，以及既有 submit_review 与 unknown 保护。本次 preflight 在未持久输入时增加 guard/Settings 检查，既有验证资产中的调用次数或旧预期由 Claude 审阅维护。

T5 报告第 2 项 backlog 控制意图补扫仍需原 D1 产品修复，本包未修改它；T5 尚未交付编排工厂，T6 未启动。A0/A1 仍缺真实产品实现，真实 Core/Runtime/AFS 与整体发布门禁不因本次编码完成而通过。

本地提交后停止编辑，只向主对话 `01a080fb-420b-71d3-b624-e1bae53951ed` 上报一次；人类跨会话授权消息 `01a18631-237b-7062-a68a-dfb146145029` 已在本会话此前直接读取。平台若拒绝则不重试，最终回复保留 HEAD/报告供 INT 读取。由 INT 核对并集成后串行推进 D1 第二项和恢复 T5；本任务不派发后继、不修改 integration/main、不 push/PR/部署，无子 Agent。
