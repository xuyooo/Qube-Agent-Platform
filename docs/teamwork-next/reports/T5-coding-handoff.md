# T5 编排接入：确切依赖实现缺口

日期：2026-10-31（Asia/Shanghai）。task `01a19050-b4c6-7911-9f17-c4c398e79436`。

- coding_status: **blocked_cross_package / incomplete**。
- validation_status: **pending_claude**。
- acceptance_status: **pending_review / pending_environment**。
- worktree：`C:/Users/cn-yongxu02/.codex/worktrees/a553/agent-platform`。
- branch：`codex/teamwork-t5`。
- base：`acd1eba8dd8d5c70ba3e0acc024fd47f49085a19`。开工为干净 detached HEAD，已建立本包分支，没有 reset 或修改主 checkout/integration。
- plan：3.2.5-draft，`63ec026e712c63cf601ebc9b5829c48d4b3c3869`；产品契约 3.2.4，`ad6c70efbae098a85165fa4cc5ae9e8ba77bd87f`。
- 本次仅提交本报告；最终 head 在一次性上报和最终回复中给出，避免自引用。没有交付或注册 T5 产品工厂，不能作为 T5 coding complete。

已阅读 11、重写 07、02/03/04、08/09/10、T1 Agent submission、T2 submit-review race、T3/T4 最新交接及真实实现。T4 的旧 incomplete 是历史状态；当前基线已经包含其完整工厂。本次阻断是下述实际代码组合的实现缺口，不是等待 Claude 验证，也不是要求新增测试才能继续。

## 1. 已 claim、未保存 prepare 输入的 Run 无法取消/暂停收尾

现有调用链：

1. `server/run-lifecycle/index.ts:131` 的 `claim` 持久插入 queued Run 并发出唤醒；不保存 prepare 输入。按冻结顺序，T5 必须先准备资源、提交 claim，再由 T2 调用 T4 buildInitial。
2. 在 claim 提交后、T2 `prepare` 保存 `teamwork:run:<id>/prepare` 记录之前，T1 可以接受 pause/cancel。`server/state-machine.ts:229` 保存控制意图并增加 Task.dispatch_epoch。
3. T5 只能用 RunLifecycle 定向停止该 Run。T2 的 `interrupt`（473）首先无条件调用 `prepare`（365）；没有持久输入时，371 调用注入的 `buildInput(task,run)`。
4. 按契约装配的 buildInput 消费真实 `createInitialContextBuilder(...).buildInitial`。`server/context.ts:33` 对非 none 控制意图或不相等 epoch 明确拒绝。因此取消后的首次 prepare 无法取得输入，尚未调用 Core prepare/interrupt 就退出。重新进入 dispatch 同样先调用 prepare，不能解开该状态。
5. Run 持续 queued，D1 `activeRuns` 和部分唯一索引均将其视为活动占位。T3 `resources/index.ts:25` 对任何活动 Run 禁止资源 mutation，无法 release。T2 resolve 只处理已绑定 unknown + pending_resolution，也不提供此状态的退出路径。

这是合法命令与持久 claim 之间的崩溃/并发窗口，不需要运行环境异常。T5 不能通过忽略 queued、直接写 Run terminal、删除 claim、伪造 ManagedExecution/RunRef、重写 T4 prompt 或提前完成 Task 来处理；这些会破坏既定投影/身份/资源安全边界。

**最小产品修订归 T2，必要时协调 T4/契约 owner：**为“无持久 prepare 输入且已失去派发资格”的 claim 提供可靠的停止路径。必须在 Task 锁内与其他 prepare 输入写入竞争，阻止迟到输入/dispatch 复活；若已有输入，仍以原载荷恢复 Core 身份并 fence，不能把 ACK 丢失当成未发送。如何表达仅本地未执行 claim 的结束由 T2/契约 owner 决定，T5 不自行扩张唯一执行投影规则。只放宽 T4 控制意图检查也不是完整修复：那会改变冻结上下文准入，并仍可能依赖已不可用的资源/Host 目标才能取消从未发送的 Run。

同类场景还包括 claim 后 Plugin 被禁用导致 T4 初始读拒绝。T6 的真实准入/禁用保护尚未实现，本报告不把它另算已发生的生产故障。

## 2. 持久补扫遗漏 backlog 的待取消意图

`server/state-machine.ts:64` 为所有非终态 Task 提供 cancel；backlog 分支保留该命令。cancel 仅保存 intent/epoch，Task 仍是 backlog，等待 T5 收尾。

唯一跨 owner 补扫接口 `Repos.unsettledTasks` 的 D1 实现（`server/db/index.ts:212–222`）固定过滤 `status NOT IN ('backlog','done','cancelled')`，所以不会返回 `backlog + control_intent=cancel`。正常 command job 可以处理这类 Task，但当其执行失败/重试耗尽或需要补扫恢复时，现有读取路径永远看不到它。`listTasks` 需要已知 owner；没有全局 owner 枚举 port。T5 不能用未知 owner、进程 Map 或自定义 SQL 替代仓库契约。

**最小产品修订归 D1：**让 `unsettledTasks` 包含非终态 backlog 的待处理控制意图，继续返回持久 task/owner 二元组，保留现有游标/批量与 owner 过滤责任。无需新增表或迁移。正常无意图 backlog 和已完成保留产物的 done 不应因该修订被当作待执行任务。

## 恢复 T5 的装配边界

上述依赖修复本地集成后，可在本工作区继续实际产品编码，无需等待 Claude 验证。T5 仍应只写 reconcile 子树（排除 members.ts）、worker/reconcile.ts、worker/sweep.ts、server/internal-routes.ts 和本报告。

消费已有 owner-scoped T2/T3/T4 工厂；InitialContextBuilder 提供 prompt，Host 可信解析 runtime instance/复用 Session；按资源 prepare→durable claim→T4 buildInitial→Core prepare→绑定→dispatch。T2 保持唯一执行投影者，外部事实 project/applyOutcome 同事务；合法 submit_review 的当前 turn 观察自然终态。控制收尾、资源汇总、seal 后重验、持久 retry due、新 Run/key、任务合并唤醒和补扫由 T5 完成。内部路由须显式注入 Host 服务鉴权，HTTP body 不能提供可信 owner 或执行事实来源。生产注册归 I1a。

A0/A1 仍缺产品实现；可消费冻结 port 进行领域编排，不宣称生产可用。本次没有实现 T6/M2/P1，也没有把待实现的 T5 工厂或这些依赖写成环境问题。

## Claude 后续检查场景与交付声明

建议针对修复后的确切 SHA 检查：claim 提交后立即 pause/cancel；输入构建前/中与控制事务竞争；prepare 输入已持久但 Core ACK 丢失后取消；迟到 prepare 输入不得复活已停止 claim；queued/unknown 不释放资源；backlog cancel 的命令 job 耗尽后补扫仍可恢复；补扫分页、同任务重复唤醒和跨 owner 隔离。它们是验证建议，不是本次新增的测试资产或已通过结论。

严格按 11，本次没有新增或运行测试、测试发现、类型检查、lint、build、PG/runtime/AFS/Docker/E2E，没有安装依赖、启动子 Agent 或并发 task。仅阅读源码/文档和执行 Git 交付操作。未 push、PR、合并 main、部署或修改 integration。

提交本报告并停止编码后，按 07 记录的人类跨会话授权向主对话 `01a080fb-420b-71d3-b624-e1bae53951ed` 上报一次。需要 INT 串行安排原 owner 的最小实现修订后恢复 T5；本任务不自行派发，不将此报告视为 T5 完成而解锁后继。
