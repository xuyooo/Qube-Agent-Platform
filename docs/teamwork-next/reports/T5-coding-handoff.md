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

## 2026-11-19：T5 产品编码交付（取代上文阻断状态）

- coding_status: **complete**；validation_status: **pending_claude**；acceptance_status: **pending_review / pending_environment**。
- 同一 task/worktree/branch；本轮 base：`27629a52d2a5c91c9ac78741a44004437cfb0602`。从原证据提交 `eec42b0bd3b2442dc01b126555541eff5a60517f` ff-only 对齐，保留历史报告。11 月 19 日恢复时直接接续七个未跟踪产品文件，没有 reset/stash/清理或重做。
- 已消费 T2 `7234489` 的未 prepare claim 停止实现、D1 `27629a5` 的 backlog cancel 补扫修复，以及基线内 T2 submit_review、T3、T4 工厂。旧缺口不再阻塞本包编码。
- 产品代码 head 与最终交付 head 在本节末/最终回复提供；验证结论不随编码完成改变。

### 产品文件与装配

新增七个产品文件：`server/reconcile/{decision,index,factory,wake}.ts`、`server/internal-routes.ts`、`worker/{reconcile,sweep}.ts`，均在 `plugins/teamwork` 下。另仅追加本报告；没有改公共契约、D1/T1/T2/T3/T4、生产入口或既有验证资产。

`createReconciler({repos,queue,clock,lifecycle,runs,resources,ownerId})` 实现冻结 Reconciler port；`decision.ts` 只按持久快照和显式时间做纯判定。每个 job 执行一个有界的编排步骤，后续步骤由持久队列唤醒。事务内逐个 await，写事务先锁 Settings 再锁 owner-scoped Task；外部资源/执行调用全部在事务外。

`createCoordinatorFactory(deps)(ownerId)` 是可直接供 I1a 消费的真实工厂组合，返回 `{runs,resources,initial,reconciler}`。它构造真实 T2 RunLifecycle、T3 ResourceManager、T4 InitialContextBuilder。deps 需要 Repos/Queue/Clock/LifecycleGuard/ExecutionPort/AfsPort，以及 Host 的只读 `resolveTarget(task,run)`，返回可信 runtime instance 和可选可复用 Session。buildInput 只用真实 T4 buildInitial 的 prompt，允许首次空 Session，模板读取 Task 已冻结 snapshot。Host 目标解析不得 prepare、dispatch 或改变资源。

`createReconcileWorker({repos,forOwner})` 接收 Host 队列消费者传入的 `{id,data}`，校验冻结 job schema，并以持久 Task 的 owner 构造 reconciler；任务不存在时幂等返回 idle。Host 只有在 handler 成功返回后才确认 job，失败交给其持久重试/死信策略。I1a 创建 D1 队列并注册消费者；本包未注册任何生产入口。

### 并发、控制与收敛

每个 Task 使用独立 scope `teamwork:reconcile:<task-id>`、request `lease` 的内部 CommandRecord 保存 token、active、until、dispatch_epoch。该记录始终是 pending，active=false 表示本轮结束，不是用户业务命令未完成。D1 已完成命令响应不可变，因此不将其改 accepted 后再尝试重写；用户命令的幂等/不可变响应规则不变。该内部 scope 必须保留，不能混入普通命令超时清理或直接按 pending 判定领域未收尾。

同 epoch 的活动轮次合并唤醒；60 秒后可接管，新的控制 epoch 可立即接管。旧 token 不能提交 T5 的后置 Task 变更或覆盖新协调记录。租约只用于合并工作，过期不代表 Run/AFS 已停止，也不授权重派旧操作。挂起调用在接管后仍可能返回，实际安全性继续由 T2/T3 的持久输入、发送记录、身份、CAS 和控制检查保障。

T5 生成的后续唤醒和补扫统一使用下一个 10 秒时间桶、同一 task/owner/due payload，复用 D1 持久队列 receipt 去重。已有 T1/T2/T3 job 不改协议，进入同一协调入口后合并。完成轮次按当前持久状态安排观察/恢复或 retry due；普通 backlog、正常 in_review、done/cancelled、已完整暂停停止主动续排。异常传播给 Host 队列，同时尝试保存恢复唤醒；崩溃由队列重试和周期补扫接管，无进程 Map 或进程定时器作为恢复依据。

优先处理活动 Run：pending_resolution 走 T2 resolve；pause/cancel 定向 interrupt；其余走 T2 dispatch 的发送或只读观察路径。T5 不写 Run 执行状态、seq、failure 或 outcome。终态尚未应用时在事务内调用 T2 applyOutcome。合法 submit_review 仍由 T2 的当前轮次例外决定等待自然终态；unknown/queued 保持占位。

无活动 Run 后才允许资源 mutation。pause/cancel 先等 T2 安全结束，再 T3 release；重读 Task/version、activeRuns、Resource 状态和返回行，全部 released 才进入 paused/cancelled。无资源 backlog cancel 可以直接收敛。done 不释放产物，普通 in_review 不恢复可写。submit_review 要求当前 selected succeeded Run、有持久结果及已应用 outcome，T3 seal（含 fresh verify）返回 ready 后再次比对 Task version、Run、全部当前 Resource 和必需工作项，才进入 in_review；最终 accept/done 仍归 T1。

初次/恢复/返工先经 T3 prepare 或 restore，确认唯一协调员 mount 为 ready/read_write、身份匹配且无错误，再在锁内重新检查状态、资源、LifecycleGuard 和上一轮 outcome 后 claim。资源未准备好时可记录相应 blocked reason，不能先 claim 再绕过 queued 对资源的保护。

自动 retry 只消费 T2 持久的 failed + safe_to_retry + outcome_applied_at + next_retry_at，未到期不创建 Run。新 UUID Run/key、attempt+1、epoch+1，沿 T1 模式在同事务先 T2 claim 再保存 Task ready/epoch。保留旧 Run/key/终态，不因 404、超时、unknown、协调租约过期而重派。资源恢复期间保留 execution_failed 及 retry 证据。没有显式 submit 的成功 Run 收敛到 review_failed，等待合法提交/控制命令，不自动视为 done，也不无限自动启动新轮次。成员调度仍留 M2。

Task.resources 由全部当前非替代/非 orphan 资源汇总，以 Task version 保存；Task 状态/汇总变化、task_changed 事件及队列唤醒同事务提交。resolved 仍计入 uncertain，不视为 ready 或安全释放。

### 补扫及内部事件入口

`createSweepWorker({repos,queue,clock})(pageQuery)` 使用真实 Repos.unsettledTasks，默认每页 30、上限 100，返回 next_cursor、candidates、wake_requests。后者是唤醒请求数，包含已去重的请求，不冒充新 job 数。每页在一个短事务内重新 owner-scoped 锁定任务并入队；包括 D1 新增的 backlog cancel，普通 backlog 和终态过滤。Host 周期任务需消费 next_cursor 到 null，每轮从空 cursor 重新开始；可将 cursor 存在 Host job 载荷，崩溃时也可从头重扫。D1 当前为 offset 游标，遍历期间状态变化可能把候选移到已读页，下一周期从头扫恢复；不承诺单轮稳定快照，不新增私有 SQL。

`createInternalRoutes(deps)` 是 Fetch handler：

- `POST /internal/teamwork/reconcile` 只接收 strict `{job_id}`；必须通过 Host scheduler 身份认证，再由必填 `loadClaimedJob` 从真实已领取队列记录加载数据，不能从 HTTP body 构造 job/owner。Host 负责该 job 的确认/重试。
- `POST /internal/teamwork/execution` 只接收 strict `{}` 提示。Host `authenticate` 必须返回与受信任执行订阅绑定的 owner/task/run/execution/session/runtime/workspace；先检查持久绑定及 prepare 输入，事务外 ExecutionPort.get 读取权威事实，事务内再次绑定检查，然后仅通过 T2 project/applyOutcome 同事务投影并唤醒。旧 seq/终态仍由 T2 吸收；旧终态通知允许已复用 Session，但活动 Run 必须仍是 Session.current_run_id。null 不提供未发送或结束证明。
- `POST /internal/teamwork/resource` 只接收 strict `{}` 提示；Host 身份绑定 owner/task/resource/op，核对当前持久操作后只入队，T3 后续负责真实观察/证据验证。外部通知不能自报 resolved/ready 或解除 uncertain。

无认证返回 401，错误路由/绑定拒绝；未提供默认认证、匿名模式、body owner 或原始执行事实入口。以上 authenticate/loadClaimedJob 是明确的 Host 装配接口，不是本包伪造的真实认证服务。I1a/后续 Host 接线必须提供实际服务凭据校验和可信绑定来源。提前于首次身份绑定的执行通知会被拒绝，T2 prepare/观察和补扫负责恢复；不为通知放宽首次绑定规则。

### 限制、Claude 接手及停止

严格按 11：本轮未新增测试、未运行测试/发现/typecheck/lint/build/PG/runtime/AFS/Docker/E2E，未安装验证依赖、未启动子 Agent。只阅读文档/源码、编辑产品文件并执行 Git 交付操作；未宣称编译、类型、并发或真实环境已通过。D1 交接提到的旧 Fake unsettledTasks 差异仍由 Claude 同步。

建议 Claude 针对最终 SHA 检查：真实 D1 pending 协调记录更新与接管、重复 job/时间桶/事务回滚、崩溃后补扫分页、取消抢占挂起 prepare/dispatch、旧 token 迟到、submit 与 ACK/取消交错、unknown/404 不重派、10/30/120 retry 仅新 Run/key、资源未准备不 claim、release/resolve 与权限传播、seal ready 后 Task/资源版本竞争、done 产物保留、内部身份越权/自报事实/旧 Session/旧 seq、真实工厂首次空 Session 和冻结模板、输入构建失败后的 T2 本地停止。上述是待验证场景，没有生成验证资产。

I1a 的注册/队列周期调度、T6 guard、P1 执行实现及 A0/A1 真实 AFS 产品代码仍由各自工作包提供；A0/A1 不是仅缺环境。当前依冻结 port 可装配领域产品，不表示生产部署可用。单轮任务历史读取使用既有分页接口收集，数据量增长后的性能待实际验证；不引入未经定义的查询或配置。

已通过 read_thread 直接读取主对话人类消息 `01a18631-237b-7062-a68a-dfb146145029`：为分发任务授予跨会话权限并要求及时上报状态。最终提交并停止编辑后上报一次；若平台拒绝则不重试，交付保留在 final 供 INT 读取。未改 integration、push/PR/main/部署或唤醒后继。INT 核对交付后可串行推进 T6，不等待 Claude 验收。
