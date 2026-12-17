# P1 持久托管执行核心交接

2026-11-21（Asia/Shanghai）。工作流 3.2.5-draft，产品契约 3.2.4；07/11 覆盖历史验证要求。

| 项目 | 值 |
| --- | --- |
| WP / chat | P1 / `01a173ab-2d20-7c32-9ae7-57b12ddf81a2` |
| worktree | `C:/Users/cn-yongxu02/.codex/worktrees/516b/agent-platform` |
| branch | `codex/teamwork-p1` |
| base | `24e6a5bfb48a150bedad37cb122fb56e93ad5a18` |
| plan_commit | `63ec026e712c63cf601ebc9b5829c48d4b3c3869` |
| code_head | `fc62f767b9a2d3ad748a8ac33739496336daf672` |
| final_head | 本报告的后继提交；完整 SHA 在最终回复及一次上报中记录 |
| coding_status | `complete`（P1 执行账本、工厂、持久事实和显式装配接口） |
| validation_status | `pending_claude` |
| acceptance_status | `pending_review / pending_environment` |
| production_integration_status | `pending_implementation`（R1/R2/R3、P2、I1b） |

原准备 worktree 干净，HEAD `3a0540eb35614ed4e2951a524052753a4dff15fc` 是 base 的祖先；在当前 worktree 从 base 创建分支，无 reset/stash、主 checkout 或 integration 修改。中断后保留并接续未提交成果。已阅读 02/03/04/07/08/10/11、Execution prepare、T2 两份最新修复、I1a 交接及真实公共类型、147/148 SQL、CP Session/claim/权限/turn gate/恢复源码。

## 文件与迁移

仅六个产品文件和本报告：

- `control-plane/migrations/149_managed_executions.sql`：新增 `managed_sessions`、`managed_executions`、`managed_execution_events`、`managed_execution_requests`、`managed_execution_questions`。
- `control-plane/src/services/execution/index.ts`：唯一服务工厂、七个 ExecutionPort 操作、启动占用恢复、分页恢复、订阅关闭。
- 同目录 `repository.ts`：单连接事务、完整输入指纹、行锁、Session claim、事件和请求回执。
- 同目录 `projection.ts`：Runtime/Core 独立序号、unknown/fence、终态吸收。
- 同目录 `session-ownership.ts`：通用持久 Session 所有权只读接口。
- 同目录 `types.ts`：Host 必填依赖、事务连接类型、结构化错误。

149 在 base 未占用，现有 150 原样保留。继续使用 `services/db/migrations.ts` 的排序与 schema_migrations 记录；没有第二个迁移加载器，没有改 147/148 或领域表。新表通过 FK 保留 Session/执行身份、请求审计和历史事件；没有 TTL 自动清理，也没有把普通 Session 转换成托管 Session 的迁移。已有普通删除 Session/Workspace 的路径可能被 FK 拒绝，P2/X 必须明确处理托管身份生命周期，不能级联抹掉未知执行证据。

## 工厂与调用约束

`createExecutionService(deps: ExecutionDependencies)` 返回：

- `port: ExecutionPort`，严格消费现有 `prepare/dispatch/get/interrupt/resolve/respond/subscribe` 签名。
- `restoreSlots(): Promise<void>`：启动屏障。
- `recover(afterId: string | null = null): Promise<string | null>`：每页至多 100 个已承诺发送的活动执行；返回下一页游标，null 表示当前轮结束。
- `close(): void`：关闭订阅、拒绝新公有调用；不终止 Runtime、不释放仍在运行的容量/持久 claim。

工厂不读取环境、不创建全局 Pool、不启动生产入口。Host 注入现有 CP pool；每次操作 `pool.connect()` 后用同一个 PoolClient 执行 BEGIN、鉴权/锁/写入、COMMIT/ROLLBACK。事务中没有 Runtime、容量等待、问题响应或证据核验网络调用。Core 不引用 Teamwork 表/type，AgentCall 表和普通调用投递没有改动。

`ExecutionAuthority.authorize(tx, operation, owner, caller?)` 必须由可信 Host 绑定真实主体/服务身份，并在该连接上重查撤权和 owner_ref 权限；不能仅比较传入 owner/caller 自证授权。Core 另外锁读 `workspaces.user_id` 强制同 owner Workspace，不因公开、共享或管理员身份跨 owner 执行。鉴权位于登记/重放/读取之前；网络等待后重新鉴权再准入或返回。

`authorizeResolution(tx,input)` 负责真实 actor 的 owner/admin 权限；`verifyResolution(execution,input)` 在事务外独立核验旧执行已停止且迟到请求不能再启动的证据。非空 evidence 字符串不是通过理由。两个依赖无默认允许实现；后者完成后重锁并比较 expected_seq，只有 unknown 可一次转终态，同 request_id 必须完整载荷一致。

## 登记、发送与事实

prepare 通过 transaction advisory key lock 与 dispatch_key unique 串行登记。原输入逐标量规范化后 SHA-256，包括 prompt 原文、caller/owner、目标实例及可选 session；对象字段顺序不参与等价性，省略/undefined session 与显式 ID 不同。生成的 Session 只保存在身份事实和 Runtime wire 中，不反写原输入指纹。

首次登记把真实 `sessions`、托管身份、执行及 seq0 事件同事务持久化，返回 queued/not_sent、非空 execution/session/runtime、无 started_at；不 claim、不占容量、不启动 turn 或 AgentCall。显式 ID 可以创建新的 Session，但已存在的普通 Session 即使 idle 也拒绝；既有托管 Session 必须匹配 owner/workspace。重入返回当前事实，不重新探测实例抹掉身份，不回退终态或 fence。

dispatch 先验证已登记 ID 和同一完整输入。容量等待与 capabilities 在事务外；再次鉴权/核验后，锁执行→锁 Session/托管绑定，以 147 的真实 claim 列和原条件更新准入，再同事务写 active_execution_id、不可逆 send_committed、starting/sending 及事件。未知活动执行有 partial unique Session 约束；prepare 的 queued/not_sent 不占这个运行约束。进程内同 execution 的发送协作只管理一次临时容量 reservation，跨请求/崩溃的发送准入仍由数据库决定。

托管 token 为 `managed:<execution-id>`，`turn_claim_expires_at='infinity'`。这是已有 claim 的无到期占用，不是并列 Session 锁；单靠 60 秒租约到期不能解除 unknown。终态事务只释放匹配 token/active_execution_id，保留身份。原 `adoptSessionTurn` 可无条件覆盖 claim，普通 recovery 还会置 idle/drain，因此它们必须由 P2 隔离，P1 不能独立开放生产入口。

interrupt 同锁竞争：未发送时持久 interrupted/fenced；已发送时先写 cancel_requested 和 unknown，事务外按原实例/key fence，再按原 execution/instance 定向 interrupt。重复取消不再制造同一取消事实的序号增长；网络定向取消可重复恢复。delivered、404、超时、not_authoritative 或身份不符不算停止；不能恢复为 not_sent 或自动重发。Runtime fence 的目标/实例必须匹配，已知 accepted 后再声称从未接受的 fence 视为矛盾，保持 unknown。

Runtime seq 单独存为 runtime_seq；Core last_seq 包含本地准入/取消/不确定/人工处理事件。所有权威事实必须匹配四个执行身份字段，旧 Runtime seq 忽略；已有 Core 终态吸收新事实。已承诺发送标记永不清除。get 会对非终态已发送执行做权威 lookup，404 后可尝试 fence，仍不能取得权威证据时保留 unknown。prepare 重放、get 和恢复都不会重发 dispatch。

## 原生问题、订阅与恢复

`NativeExecutionResponses.isPending(execution,requestId)` 和 `respond(execution,input)` 是明确 P2/R 接点：必须认证、锁定原 runtime/execution/session/question，最终响应时原子复核目标，不能只按 Session 路由，也不能启动新 turn。冻结 ManagedRuntimePort 尚无 respond 方法，本包没有虚构 HTTP 路由或改 wire。

respond 授权并核对当前 Session 占用，在事务外检查真实 pending question，重锁核对 seq/status 后持久记录 question/response_id/完整载荷和 response_committed unknown，再发送一次。ACK 丢失或调用前崩溃不会重发；相同 response_id 只读当前事实，不同答案/第二个 response_id 不能重答同 question。只有新 Runtime 事实推进状态。这个保守窗口可能需要人工处理，不能称答案恰好一次送达；Runtime/P2 的定向响应产品能力仍需实现。

subscribe 从 durable events 按 after_seq 续读，每批重新授权，一秒轮询、每批至多 100；注销停止后续回调，撤权停止订阅。seq0 身份由 prepare/get 获取，after_seq=0 订阅从大于 0 的事件开始。订阅只分发已落库事实，不代替 Runtime 观察；Host 必须运行 recover/get 的观察链，I1a 可据事件触发领域投影。

restoreSlots 在接入任何普通或托管流量前执行；核对所有已发送活动执行的真实绑定/token，不偷占其它 token，然后通过 Host 的 `slots.restore` 计入原 turn gate。未知同样计数。`slots.acquire` 接已有 acquireTurn；**现有 turn-gate.ts 没有可直接使用的无等待恢复方法**，P2 需新增恢复既有计数的最小方法并返回同一个 gate 的可释放句柄，不能用 acquireTurn 排队重建而形成容量死锁，不能另建容量池。

recover 由可信 Host 后台周期任务调用并翻页，每轮从 null 重新开始；只 lookup/fence/继续定向 cancel，不重放发送，也不采用租约到期的安全推断。它还核对本进程在 COMMIT/DB 异常后保留的 reservation，有确定未发送/终态 DB 事实且没有本地发送者时才释放。用户撤权后后台仍可完成安全收敛，公有读仍受授权约束。

Host 关闭时先停止接入并排空调用/恢复/事件消费，再 close，最后随整个进程释放 gate/pool。不能把 close 当执行停止，也不能在同 gate 上热替换一个活动 service。单活 CP 是前置；本实现不声明多活 admission 已解决。

## 后续产品依赖和最小接线

1. R1/R2/R3：实现冻结 ManagedRuntimePort 的真实原子受理/去重/registry/lookup/fence/targeted interrupt；`runtimeFor(workspaceId,instanceId)` 必须认证且固定实例、限制网络等待、不回退最新实例。dispatch 返回受理事实，后续状态由 lookup 可观察；不把长时间 SSE 完成当唯一受理 ACK。预创建 Session 必须被 Runtime 原样使用。必要会话凭据由可信传输注入，不能让请求自报凭据。
2. P2：`services/chat/turn-gate.ts` 增加上述 restore 能力；`session-turn.ts`/`executeChat.ts` 不再为已由 P1 claim 的托管执行二次 claim/adopt。所有普通启动、AgentCall delivery、pending drain、`lib/session-recovery.ts`、MCP 和 proxy 的 session respond/reconnect 路径消费持久 ownership，拒绝普通新 turn；保持普通 Session 原行为。
3. `readSessionOwnership(tx,sessionId)` 返回 `{exists:false}` 或 `{exists:true,binding:ManagedSessionBinding|null}`，binding 的 execution_id 为当前活动执行，终态后为 null 但 owner 永久保留。它是可信 Core 内部快照，不是准入证明；不要先锁 Session 再反向锁执行。所有权判定不能用 source 字符串。
4. P2/R：现有 `routes/proxy.ts` 的 `/sessions/:sid/respond` 仅按 Session 路由，不能直接作为本包 NativeExecutionResponses。需要真实目标绑定/最终应用校验及 pending question 观察；这是产品缺口，不是缺测试环境。
5. I1b：注入 CP 的真实连接、授权主体、同一 turn gate、Runtime 传输、原生回答与人工证据核验；调用 restoreSlots 启动屏障，安排周期 recover、订阅转发和关闭排空，再将 `service.port` 注入 I1a。没有默认 fake、NotImplemented、空响应或不验证证据的生产适配器。

上述 P2 热点、公共契约、Runtime 和生产注册入口均未修改。当前完成的是可装配的 P1 产品实现，真实端到端托管派发仍缺这些产品接点，不能开放生产或记为仅待环境验证。INT 接收后可按序推进 R1，不以 Claude 已验收作为编码前置。

## 验证与交付声明

按用户 07/11 分工，本轮没有设计/新增验证资产，没有运行测试、测试发现、类型、lint、build、PG/Runtime/AFS/Docker/Web 或环境验证，也没有安装依赖。仅源码/已锁类型阅读、产品编辑与 Git 范围/祖先/提交核对。提交时通过单次命令禁用验证 hooks，未改仓库 hook 配置；不宣称当前代码通过编译或测试。

Claude 待查：本提交的类型及 SQL 真实可用性、并发首登记/双连接发送取消/COMMIT ACK 丢失、Core/Runtime 序号和矛盾证据、终态容量释放/重启重建、权限变更和重放、答案发送不明窗口、订阅恢复、147 普通路径隔离及 P2/R/I1b 实际装配。这里只交接未验证风险，不提供新测试设计或测试实现；历史 F1/F2 结果不套用到本 SHA。

已通过 read_thread 直接读取用户原消息 `01a18631-237b-7062-a68a-dfb146145029` 的跨会话上报授权。最终提交并停止编辑后向主对话 `01a080fb-420b-71d3-b624-e1bae53951ed` 上报一次；拒绝不重试。无 push/PR/main/integration 合并、部署、子 Agent 或后继派发。
