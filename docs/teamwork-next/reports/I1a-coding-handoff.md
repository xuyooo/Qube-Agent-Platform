# I1a 领域装配与 Worker 注册交接

2026-11-20（Asia/Shanghai）。工作流 3.2.5-draft，产品契约 3.2.4。

| 项目 | 值 |
| --- | --- |
| WP / chat | I1a / `01a1f8f9-3712-79e3-8d54-cd0f59e7243c` |
| worktree | `C:/Users/cn-yongxu02/.codex/worktrees/d209/agent-platform` |
| branch | `codex/teamwork-i1a` |
| base | `e9e3567f5887f50132cfbfb4d39ebd21d99d3eab` |
| plan_commit | `63ec026e712c63cf601ebc9b5829c48d4b3c3869` |
| code_head | `e34ff3a28bbb63fed2768f99a2f7ae7efee7cc19` |
| final_head | 本报告的提交；完整 SHA 在完成回复与一次上报中记录，避免自引用 |
| coding_status | `complete`（本包领域注册及持久 worker 接线） |
| validation_status | `pending_claude` |
| acceptance_status | `pending_review / pending_environment` |
| host_integration_status | `pending_implementation`（P1/P2、F0/U1 事务管理、I1b、A0/A1） |

从干净 detached base 创建本包分支。仅修改 `plugins/teamwork/server/index.ts`、`plugins/teamwork/worker/register.ts`，新增本报告。未改 CP 主入口、`control-plane/test/teamwork/app.ts`、其它产品包、测试资产、依赖或共享契约。02/03/04 的历史验证安排由 07/11 覆盖；T1～T6 的历史阻断按各最新交接及已集成源码解释，包含 D1 全局关闭清单和 T6 领域禁用。

## 唯一 Host 入口与类型

`registerTeamwork<TServer extends TeamworkToolServer>(deps: TeamworkDependencies<TServer>)` 返回 `Promise<TeamworkRegistration<TServer>>`。类型直接从真实工厂参数和冻结端口提取；注册表保留 `McpScopeRegistry<TServer>` 泛型，没有 `any`、虚构 MCP server、默认认证或假 Runtime/AFS。

读取了现有 CP `src/mcp/server.ts`、`src/lib/types.ts`、`src/services/auth.ts`，以及主 checkout 已安装的 MCP SDK `registerTool<OutputArgs, InputArgs>` 声明和 pg-boss **12.18.1** 的声明/worker 实现；只读，没有在本 worktree 安装依赖或执行编译。T4 的 `TeamworkToolServer` 是实际 registerTool 的结构子集，I1b 应以 Host 的 `McpServer` 作为泛型实参消费，编译兼容性留 Claude 核对。

必填依赖与责任：

| 注入项 | 实际用途与 Host 前置 |
| --- | --- |
| `pool`, `boss` | D1 `createRepos(pool)` 创建 WithTx；D1 `createQueue(boss)` 用事务的 `tx.db` 发送。Host 先完成迁移并启动 boss，两者必须连接同一数据库且 pg-boss schema 可由该事务访问。入口不 new Pool、不启动 boss、不读环境、不迁移。 |
| `clock`, `execution`, `afs`, `resolveTarget` | 传入真实 T2/T3/T4/T5 协调工厂。resolveTarget 接收持久 Task/Run，返回受授权的 Runtime instance 和可选 owned Session；不得调用 prepare/dispatch。ExecutionPort/AfsPort 不提供生产占位实现。 |
| `authenticate`, `authorizeWorkspace` | HTTP Principal 为 Host 认证后的 `{actor, ownerId}`。CP JWT 的 `sub/role`、workspace token 的 `workspaceId/userId` 需由 I1b 明确映射并查授权；不能从请求参数选租户或把 `system` 当管理员。T1 继续逐命令核对 owner/workspace。 |
| `isAdministrator` | T6 重新检查管理员身份，位于命令重放之前；不能只相信 actor.kind。 |
| `readProtocolMajor` | Host 明确选择协议版本载体；缺失/非法返回 null，T6 拒绝。不发明默认 header 或兼容版本。 |
| `runtimeStatus` | 真实 Runtime 能力和本地/远端消费者健康；供 T6 capabilities 消费。`workers.ready` 只说明本注册已完成，不代替持续健康探测，更不证明任务结束。API-only Host 可读取 scheduler 的实际健康，不能硬编码 true。 |
| `events` | Host 提供 durable、owner-filtered SSE，scope 来自认证 Principal；负责续传、连接关闭和停止时排空。 |
| `internal.authenticate` | 返回 T5 InternalIdentity。服务凭据必须绑定 scheduler 身份，或绑定 execution 的 owner/task/run/execution/session/runtime/workspace、resource 的 owner/task/resource/op。不能由 HTTP JSON 自证绑定。 |
| `internal.loadClaimedJob` | scheduler HTTP 模式从实际已领取的队列记录加载 job，并核对调用服务有权处理该 job。T5 只接受 `{job_id}`；Host 必须在成功响应后确认、失败时重试。不能把请求正文转成持久 job。 |
| `mcpScopes`, `pluginGuards` | 必须是 Host 路由/MCP 使用的同一 registry 实例。MCP context 由 Host 认证和 Session ownership 产生，不能用普通 HTTP owner 代替。 |
| `templateUrl?` | 默认读取打包的 `templates/coordinator.json`；可显式给出资源 URL。T4 校验和生成 digest，缺失或非法直接拒绝注册，start 冻结快照。打包需携带此 JSON。 |

返回 `routes`（`/api/teamwork` Fetch handler）、`internalRoutes`（`/internal/teamwork/{reconcile,execution,resource}` Fetch handler）、`workers`（`start/stop/ready`）、领域 `pluginCommands`、失败关闭的 `guard` 和装配 `stop()`。Host 负责实际挂载路径和身份转换，当前没有改生产挂载。内部事件只是提示，T5 会重新核对持久绑定并用 ExecutionPort.get 读取权威事实；本入口不会把通知 body 或轮询次数投影成完成状态。

Host 若使用 ExecutionPort.subscribe/资源订阅转发内部提示，须持有经认证的订阅绑定、丢失后的重订阅及取消句柄，并在 teardown 中排空；I1a 不凭请求字段订阅任意 execution。事件服务未上线或早到通知被拒绝时，T2 权威 get 和持久补扫仍提供恢复路径，不伪造执行事实。

## 工厂连接和事务边界

一份 Repos、一份 D1 QueuePort、一份 T6 LifecycleGuard 贯穿 T1、协调工厂、管理命令、内部入口和两个 worker。`createCoordinatorFactory` 直接构造 T3 resources、T4 initial context、T2 runs 和 T5 reconciler，不复制业务逻辑。HTTP 每次完整命令按认证 owner 创建一组协调依赖与 T1 StateMachine/Commands；同一次 accept 的准备、verify 和 apply 保持同一 machine 私有收据。没有跨 owner 单例或无界租户 Map。

MCP scope 使用 T4 `createTeamworkScope`，四种工具仍经 T1 `machine.agentCommands`，保留 agent 主体和事务内绑定检查。工厂选择不会授予权限。T1 start 的 Settings→Task 锁序、T5 resources prepare→claim→T4 buildInitial→T2 prepare/绑定/dispatch 均由原实现执行；所有组件指向同一个 D1 Settings 行。没有另造一个“允许启动”的 guard 或独立业务队列。

## 队列注册、分页与恢复

`createTeamworkWorkers(TeamworkWorkerDependencies)` 只构造控制器；`start()` 才注册消费者和 schedule。`prepareTeamworkQueues(boss)` 在领域注册时保证命令能持久入队，worker 启动时也幂等调用。`TeamworkBoss` 直接 Pick pg-boss 的 send/createQueue/getQueue/updateQueue/work/offWork/schedule，Host 需提供这些实际方法。

两个专用队列为 D1 `teamwork-reconcile` 和 `teamwork-sweep`。创建并核对 **standard** policy；已有不同 immutable policy 明确失败，不删队列或迁移数据。重试配置为 5 次、10 秒起始延迟、退避，create/update 的错误不吞掉。

消费者使用 pg-boss `work<unknown, void>`、batchSize=1；job 身份和数据来自实际领取记录。reconcile 经 T5 worker 重新 owner-scoped 读取 Task，再选 owner 工厂；不存在/owner 不匹配不获取任务访问权。成功返回后由 pg-boss complete，异常交给 pg-boss fail/retry，不由 HTTP body 直接调用领域协调。

补扫复用 `createSweepWorker`，每页最多 100 条。next_cursor 非 null 时先 send 下一页持久任务，成功后当前处理器才返回确认。发送失败抛错、当前页重试；发送后崩溃可以重复下一页，D1 唤醒 receipt 和 T5 持久租约吸收重复。页面扫描事务与 continuation send 并非一个事务，依靠这个先持久下一页、后确认当前页的顺序保证恢复，不能宣称 exactly-once。

pg-boss schedule 每分钟从无 cursor 的首页重新开始，启动还发送一次首页。Host 必须启用 pg-boss 持久调度/维护服务；没有进程 setInterval 或第二套调度框架。D1 offset 页面在并发状态变化时可能跳过候选，下个周期从头恢复；重试耗尽也由新周期补扫恢复。T5 仍过滤 done/cancelled 和普通 backlog；D1 为关闭安全额外枚举的终态历史不会因此启动新执行。扫描/唤醒完成不代表领域任务完成。

`start()` 并发调用共享一次启动；部分失败按已返回 worker ID 回收消费者，清理成功可重试 start。清理失败保留错误并要求 stop 继续清理。成功注册不覆盖别人的 worker。`stop()` 在启动期间也可调用，等待启动收尾，再按本实例 worker ID 执行 `offWork(...,{wait:true})`，等待在途回调；停止后不可重新 start，同实例重复 stop 可等待同一结果，清理失败可重试。

## Host 关闭责任与仍缺的产品

Host 先停止接入并排空 HTTP/MCP/SSE/内部回调及自己持有的事件订阅，再 await 注册返回的 `stop()`，最后释放依赖。该方法等待本实例 workers 并移除本实例 MCP scope；不关闭共享 pool/boss，不取消 Runtime，不删除任务/队列或集群 schedule。周期 schedule 是集群恢复设施，单副本停机不能 unschedule；全局停机/卸载的调度撤销由后续 Host 生命周期实现处理。

停止刻意保留本实例 fail-closed PluginGuard：如果 Host 把 missing guard 当可写，过早注销会放开禁用/卸载。该注册以 Host registry 生命周期为单位；同 registry 直接重新 register 会按重复 ID 拒绝。Host 在所有管理入口关闭后负责最终销毁 registry，或在后续受控事务设计中管理替换。失败的初次 scope 注册仅撤销本次尚未对外发布的 guard，不覆盖既有注册。

T6 `server/plugin-guard.ts` 仍在领域允许时返回 `atomic_change_required`，I1a 原样保留。`server/plugin-commands.ts` 只完成领域 Settings enable/drain/disable。F0/U1 必须在 I1b 或 X 接线前完成 Host enable/install/disable/uninstall 与最终领域重验、Settings CAS 的共享事务/等价持久互斥，覆盖领域 enable 竞争和卸载后重新 enable；目前 `PluginGuard.check` 没有 Tx/写入回调，CP Host plugin 写入仍不共享该锁。注册成功或领域 disabled 均不等于生产卸载完成。

P1 执行账本、P2 真实 MCP scope registry/准入、A0 持久 AFS 证据及 A1 平台适配器仍是产品实现依赖，不能记作仅缺环境。I1a 只消费已冻结接口；I1b 提供实际运行装配，Claude 可在验证装配中使用既有 F1 ports，不向产品入口补假对象。D1 新关闭清单与旧共享 fake 的差异仍需 Claude 同步验证资产。

## Claude 待验证及停止

本轮未新增/运行测试、测试发现、lint、typecheck、build、PG/Runtime/AFS/Docker/Web 或环境验证，未安装依赖。仅阅读代码/已安装类型、编辑产品并进行 Git 状态/差异/本地提交核对，没有“通过编译/通过验收”的结论。

Claude 针对最终 SHA 重点检查：真实 MCP 泛型及消费者声明构建；模板打包/缺失拒绝/冻结；管理员、workspace、MCP context、跨 owner 和内部绑定拒绝；实际 T1 accept 私有收据完整调用链；首次空 Session、资源准备与 prepare 顺序；start/drain/disable 的共享 Settings 锁；D1 状态/事件/队列事务回滚；持久领取后确认/异常重试/ACK 丢失；分页 continuation 发送前后崩溃、offset 变化与下一周期恢复；多副本 schedule、重复启动及部分注册失败清理；停止不误停其它 worker、不释放共享连接、不移除关闭保护；unknown/过期租约不转成功；T6 领域允许而 Host guard 仍拒绝。Q1/app 和其它验证资产全部由 Claude 负责。

已通过 read_thread 直接核对主对话人类消息 `01a18631-237b-7062-a68a-dfb146145029` 的跨会话上报授权。最终提交并停止编辑后，只向主对话 `01a080fb-420b-71d3-b624-e1bae53951ed` 上报一次；拒绝时不重送。未修改 integration/主 checkout、push、PR、main、部署，未启动子 Agent 或后继任务。由 INT 核对接收后按现行顺序唤醒原 P1，Q1 留 Claude。
