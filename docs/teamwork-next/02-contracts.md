# 实施契约与验收边界

状态：3.1-draft 的设计契约。F0 将本文落实为可编译类型与运行时 schema 后冻结；以下路径为待创建目标，不代表已有实现。

## 1. 所有权与依赖方向

- internal/types/managed-execution.ts：平台 Execution 类型，不能导入 Teamwork。
- internal/types/managed-session.ts：通用 Session turn owner 与执行准入类型。
- plugins/teamwork/contracts/**：Task/WorkItem/Run/Command/Event/Resource/API/Tx/WithTx 等全部类型、schema、常量；只能引用公共类型。
- plugins/teamwork/server/ports.ts：只从 contracts 与 internal/types 导入；所有签名中使用的 Row/Input/Outcome 必须在 F0 中定义，不引用未来 db/tx.ts 实现。
- plugins/teamwork/server/db/tx.ts：实现 WithTx，复用 pg client；队列 adapter 的 executeSql 必须使用同一事务连接，不能退回 pool.query。
- shared fake 全部在 plugins/teamwork/test/fakes/**；各工作包只消费，由 F1 维护。测试用 fake 与生产模块组装相同接口。

F0 冻结以下 ports：ExecutionPort（dispatch/get/interrupt/resolve/respond/subscribe）、Repos、StateMachine、Reconciler、RunLifecycle、ContextBuilder、ResourceManager、LifecycleGuard、QueuePort、Clock、TeamworkClient（Web 领域客户端）、HostSessionView、PluginManifest、PluginGuard/PluginGuardRegistry、McpScopeRegistry。各模块通过工厂注入，不引入通用事件总线。

Tx 的 query 与 QueuePort 所需 db adapter 明确定型，不使用 unknown 或 any 隐藏事务连接；优先从当前安装的 pg/pg-boss 类型提取最小接口。F0 实际检查已安装类型及调用方式，给出编译样例，不能仅按库名猜测能力。

## 2. 数据模型与约束

| 实体 | 最小内容 / 约束 |
|---|---|
| Task | owner、title/brief/acceptance、priority(low/normal/high/urgent，默认 normal)、coordinator、status、version、control_intent、dispatch_epoch、blocked_reason、workflow_snapshot、result_run_id、next_run_at、资源汇总、起止时间 |
| WorkItem | task、assignee、title/criteria、required、status、version、result_run_id；依赖同 task 且无环 |
| Run | task、work_item 可空、attempt、kind、dispatch_key 唯一、execution_id 唯一、session、status、applied_exec_seq、result、pending_resolution、outcome_applied_at |
| ManagedExecution | 稳定执行 ID、dispatch_key 唯一、runtime instance、session、status、send_state、last_seq、failure、resolution、起止及最后事件 |
| Command | scope_key+request_id 唯一、payload_hash、actor、状态、持久响应；拒绝也可审计，授权检查先于重放 |
| Event | 单调 ID、task、kind、actor、payload、dedupe_key 唯一；低频业务事件，不保存 tokens |
| Resource | task/workspace/type、external_id、state、op_id、op_attempt、lease_until、observed_mode/at、replaced_by、证据及错误 |
| SessionBinding | session 唯一绑定 task/work_item/role；关联当前 Run，但调用者身份仍以服务端绑定 run_ref 验证 |
| PluginSettings | lifecycle、protocol_major、版本、操作 actor；start 与 drain 锁同一行 |

协调员活动 Run：task 级、work_item_id IS NULL 的 partial unique；成员活动 Run：work_item_id IS NOT NULL 的 partial unique。queued/starting/running/waiting_input/unknown 均占位。Resource 分 task 级与 workspace 级 partial unique，避免 NULL 漏约束。released 行仍可作为当前资源，恢复时复用；被替代 orphan 不参与汇总。

新结构使用独立的新表名或明确替换旧结构，不写 Preview 推导/回填迁移。为避免旧路由提前访问新 schema，建议新领域使用 teamwork_v3_* 表；切换后仅保留新实现，旧数据仅做离线归档，非运行时兼容层。SQL 编号由 F0 在固定基线上统一预留，迁移不覆盖历史 SQL。

## 3. 状态与命令

Task：backlog / ready / in_progress / blocked / in_review / done / cancelled。
WorkItem：ready / running / submitted / blocked / done / cancelled。
Execution/Run：queued / starting / running / waiting_input / succeeded / failed / interrupted / unknown。

- update_draft：仅 backlog，可编辑 title/brief/acceptance/coordinator；set_priority：非终态可修改 priority。均经命令幂等/version 校验，追加业务事件。创建输入允许 priority，默认 normal；标签首批不支持。
- start：backlog→ready，明确授权执行并冻结模板，创建不自动 start。
- pause/cancel：先持久 control_intent、递增 dispatch_epoch，再发定向中断；未确认停止时显示处理中，不能先写 cancelled。
- resume：仅从可解除阻塞恢复；unknown/uncertain 不能靠 resume 越过。
- retry：确认终态且策略允许后创建新 Run/key；旧终态永远只读。
- submit_review：先记录当前提交与待 seal，再禁止新派发；执行停止且资源/产物复核后 in_review。
- accept：只允许 in_review，version 与 result_run_id 匹配，重新检查挂载和 digest 后 done。
- rework：保留旧结果和历史，恢复资源后新 Run；未确认恢复不能派发。
- resolve_execution：命令事务内记录 pending_resolution；reconcile 事务外调用 Core；Run 只经投影更新。
- resolve_resource：证据与 op_id 校验通过后 uncertain→resolved，事务外 probe 后继续；不是直接改 ready。

所有命令带 request_id、expected_version；命令占位用 INSERT ON CONFLICT，后续业务状态/事件/入队在同一事务。相同 request_id 不同 payload 返回 409。异步命令 202，版本/状态冲突 409，协议不符 426，未授权或不存在统一 404。

## 4. Core 执行与 runtime HTTP

F0 需要冻结真实 JSON schema、错误码与每种 runtime 的用例，以下为最低必须项：

- dispatch 输入：dispatch_key、目标实例、workspace、可选 session、prompt、caller 身份、通用 execution owner。凭据由 Core 注入，不信任客户端自报。
- runtime /chat 接收 dispatch_key + expected_runtime_instance_id；错误实例在执行任何副作用前返回 412。
- GET /executions/:key 返回该实例已知执行事实；查询 404 不是未执行证明。
- fence(key, expected_instance) 原子阻止该 key 将来受理并报告当前状态；记录淘汰或实例不明时返回 not_authoritative。
- POST /executions/:key/interrupt 定向处理，结果 interrupted/delivered/execution_mismatch/ended/fenced/unknown；delivered 仅代表送达，必须等待停止事实。
- 终态保存、seq 单调、重复 key 返回同一事实；registry 与会话 bridge LRU 生命周期分离。
- 执行接受前的句柄登记、取消与下一轮交错必须实测。Claude 用每轮句柄；ACP/DSH 必须证明协议 cancel 的隔离，否则在受保护临界区终止对应子进程。

不得将现有 Session Claim 的 60 秒租约到期当作执行结束。Core 恢复先核对 execution/runtime，再收敛 Session；unknown 不可被普通恢复流程写成“安全可重试”。

新的 managed-session 准入只用于新建托管 Session；普通 Session 路径不是兼容旧 Teamwork 的 fallback，而是继续支持既有普通聊天产品。每个入口都通过相同准入校验，不能依赖 source 字符串或前端传 taskId 决定所有权。

## 5. HTTP 与工具

目标根路径 /api/teamwork；新模块仅在独立测试 app 中注册，生产直到 G4 才原子替换旧挂载。

| 接口 | 职责 |
|---|---|
| GET /capabilities | 协议、lifecycle、workerReady、支持的 runtime 能力 |
| GET / | 每列独立游标，coordinator/member/priority/q 筛选（owner 由服务端鉴权确定）、筛选总计、任务摘要、snapshotVersion/serverTime |
| POST / | 创建 backlog；不 provision AFS |
| GET /:id | 详情、allowed_commands、进展摘要、当前提交 |
| POST /:id/commands | 唯一业务转换入口 |
| GET /:id/work-items,runs,sessions,artifacts,events | 各资源分页；固定路由先注册 |
| POST /:id/inputs | 持久补充输入 + 唤醒，不直接 executeChat |
| POST /:id/requests/:requestId/respond | 校验 task/session/request/run 关系，回答原 turn |
| GET /events | owner 范围业务 SSE 失效信号；断线快照恢复 |
| POST /plugin/commands | 管理员 enable/drain/disable；与通用插件管理 guard 共用校验 |
| POST /internal/teamwork/reconcile | scheduler 服务身份，短任务，不对用户公开 |

工具：get_context、report、submit_review；成员阶段增加 plan_items、accept_item/rework_item。所有写工具携带 run_ref，由认证 Session token + 服务端当前 Run 关联验证；旧 turn、终态 turn、越权成员结果不能覆盖当前结果。

MCP scope 是有所有者的扩展点；移除 Preview 的 task 查询硬编码后由 Plugin 注入。Core 只执行通用 owner 校验，不 import Plugin schema。

## 6. 资源与提交

AFS 路径按 task/work_item/run 隔离输出；Agent 不共同覆盖 deliverables 的同名文件。初期允许读共享 inputs、写各自 Run 目录，协调员汇总到提交目录。路径隔离不能替代 AFS 权限检查。

所有 create/mount/seal/unmount/revoke 步骤持久化。只有 create 对象允许过期接手与迟到孤儿回收；mutate_mount 不确定时整挂载点禁止继续修改，直到旧操作失效证据成立。人工证据不能只写“已重启”。资源恢复基线不依赖尚未存在的 AFS 服务端序号能力。

R0 先决定 probe 来源：优先现有 AFS 状态接口；缺失则在四种 agent-server 增加受认证的只读 mount 观察端点。观察只能证明当前挂载模式，不能证明旧请求永不生效。R0 冻结的条件变更与 endpoint 由 R1/R2/R3 各自实现，资源模块不跨 runtime 写文件。

## 7. 共享 fake 与契约测试

F1 交付：FakeExecution、FakeRuntime HTTP、FakePluginGuardRegistry、FakeMcpScopeRegistry、InMemoryRepos、FakeClock、FakeQueue、FakeAfs，以及 RunLifecycle/ResourceManager/ContextBuilder/LifecycleGuard 的脚本化 fake。不能只提供底层 AFS fake 却让命令工作包等待真实 ResourceManager。

所有 fake 必须 implements 冻结 port；真实 repo 与内存 repo 跑同一 contract suite。模拟事务回滚、唯一约束、事件乱序、重复 hook、runtime 换实例、ACK 丢失、迟到 cancel、迟到 mount、只读回退、权限撤销、慢调用续租。FakeQueue 必须能证明回滚无消息，但真实 PG/pg-boss 同事务仍需独立集成测试。

F0 在 contracts/client.ts 冻结 TeamworkClient：list/get/commands/inputs/respond，以及 workItems/runs/sessions/artifacts/activity 查询和业务事件订阅适配接口。U2 的 api.ts/query.ts 实现它；U3 只通过 props/Provider 注入消费冻结接口，不依赖 U2 尚未合入的实现。F1 提供 FakeTeamworkClient，I1c 统一装配真实实现。

UI 共享 API mock 由 F1 按 schema 生成，覆盖七状态、分页、409、断线、unknown 与待验收；不得伪造生产进展。F2 用 fake runtime 先跑通 runtime 契约 runner，因此 runtime 工作包无需等 Core 完成才测试。

## 8. 不可省略的门禁

- E：同 key 并发×10 只受理一次；发送/取消竞争；迟到 cancel 不影响新 turn；重启/404/实例变化不重放不明执行；旧 seq 不回退终态；普通 AgentCall 回归。
- O：每个普通启动入口对 orchestrator-owned Session 均拒绝；原生问题继续原 turn；不产生隐藏 AgentCall；普通聊天自动投递不退化。
- D：命令幂等+授权、并发 claim、业务状态与队列同事务、资源迟到操作、review/accept 两阶段、暂停/取消优先、关闭 UI 后推进。
- U：七列空态/优先级默认值与修改/过滤计数/分页、拖拽命令、409、详情深链、按需 Session 订阅、等待输入、断线快照恢复、键盘操作。
- M：依赖无环、同 Workspace 成员不死锁、并发槽位、结果乱序、合并唤醒、失败依赖不能当满足、过期结果不能验收。
- L：有在途/unknown/in_review 时不能 disable/uninstall；旧入口删除；真实环境切换与回滚。

属性测试覆盖 dispatch/interrupt/resolve、reconcile 与命令并发，每个场景至少 500 个可复现种子，失败保留事件序列。代码对照验收与模拟故障仅证明其覆盖范围，不能标记真实运行验收已通过。

## 9. 仓库落地与文件归属（3.1 修订）

### SQL 唯一加载目录

保留 control-plane/src/services/db/pool.ts 的现有加载规则。所有 SQL 放在 control-plane/migrations/，Plugin 的 server/db 仅放仓库实现，不另建迁移加载器。以下沿用 F0 工作区预留，合入前由 INT 再检查编号占用；冲突则先更新全套清单再编码，不覆盖已有 SQL。

| Owner | 精确路径 | 用途 |
|---|---|---|
| P1 | control-plane/migrations/149_managed_executions.sql | 执行账本与通用 Session 所有权 |
| D1 | control-plane/migrations/150_teamwork_domain.sql | teamwork_v3_* 领域结构，含 WorkItem |
| X | control-plane/migrations/151_teamwork_cutover.sql | 经确认的数据处置；不推导历史状态，不做兼容迁移 |
| M1 | control-plane/migrations/152_teamwork_members.sql | 仅确需新增成员约束时创建；不造空 SQL |

### 构建与依赖

根目录不是 npm workspace；根 package-lock.json 存在，但不能管理子包依赖。保持现有逐包安装及 internal/types 的源码引用方式，不引入 workspace 改造。F0 冻结真实 import 示例、tsconfig paths、打包解析及运行时依赖落点，不只写一个类型 alias。

F0 允许修改的构建文件明确为：control-plane/Dockerfile、scheduler/Dockerfile；根及 control-plane、scheduler、web、internal/types 的 package.json/package-lock.json（仅确有依赖变化时更新已有 lockfile）；control-plane/tsconfig.json、scheduler/tsconfig.json、web/tsconfig.json、web/vite.config.ts；plugins/teamwork/package.json、package-lock.json、tsconfig.json、tsconfig.build.json、vitest.config.ts、biome.json、scripts/**；control-plane/vitest.config.ts 的 runner 发现配置。新增插件配置标 NEW，已有文件标 MODIFY。业务前端入口和 web/build.mjs 留给 I1c，F0 只冻结构建接口及空骨架。

CP 后端阶段的目录布局为 /app 对应 control-plane，仓库相对源码依赖位于 /internal 与 /plugins/teamwork；CP 前端为 /app/web，插件位于 /app/plugins/teamwork。scheduler 按自身 Dockerfile 的 /app/scheduler 布局保留 /app/plugins/teamwork。COPY、依赖安装和解析路径必须一起验证。源码打包不代表外部 npm 依赖已打包：运行时 external 依赖须在最终镜像可解析，不能只存在于 builder 的插件 node_modules。Web 复用 Host 的 React/SDK 单例，避免重复安装造成上下文隔离。

F0 完成标准包含 CP、scheduler 镜像构建、最终镜像依赖加载 smoke、Web bundle 构建。无 Docker 环境时记录待验收并交由具备环境的执行者完成，不能用 tsc 通过替代镜像门禁。此时仍不注册 Teamwork 生产入口。X 再验证真实生产装配。

### 通用扩展点与真实装配

F0 在新增 internal/types/plugin-extensions.ts 冻结最小通用接口，不引用 Task/Run schema：PluginGuard 接收服务端认证主体、plugin ID、disable/uninstall 操作，返回允许或结构化拒绝原因；PluginGuardRegistry 按 plugin ID 注册、查找及注销 guard。U1 的 plugins 路由必须先 await guard，拒绝或异常时不修改安装/启用状态；T6 负责领域检查。授权不能交给调用者自报。并发 start/drain/disable 仍由 T6 对 PluginSettings 同行加锁保障，不能把一次外部检查当作互斥锁。

McpScopeRegistry 注册 scope resolver/tool factory，以经认证的 Session 上下文解析工具，不向 Core 暴露领域表。P2 新建 control-plane/src/mcp/scope-registry.ts 实现通用注册，并修改 server.ts 的硬编码入口；移除旧 Preview 生产注册在 X 完成。注册名重复应失败，不静默覆盖。F1 提供两个 registry fake，I1a 使用它们，避免隐性依赖 U1/P2。

I1a 维护唯一 registerTeamwork(deps)；I1b 在 control-plane/src/teamwork-assembly.ts 注入真实平台依赖并由 real-app.ts 验证，X 复用该装配接入生产。I1c 仅负责前端接线，三者不共同写一个入口。G2-D 使用真实 PG/队列与 FakeExecution/FakeAfs；G2-E 使用真实 Core/runtime 和 scope/guard 实现；G3 可用 G2-D 的测试 API 验证 UI。发布前仍须完整 G2 与 G4 的真实 AFS 验收。
## 10. F0 编译契约定位（2026-10-26）

可编译事实以 `internal/types/managed-{execution,session}.ts`、`plugins/teamwork/contracts/index.ts` 和 `plugins/teamwork/server/ports.ts` 为准。公共 types 通过独立子路径导出，避免普通 Core 消费者意外加载新契约。所有 wire schema 使用 Zod 4，可通过 `z.toJSONSchema` 导出。

- FakeExecution 实现 ExecutionPort；FakeRuntime HTTP 实现 ManagedRuntimePort；FakeAfs 实现 AfsPort；FakeClock 实现 Clock；FakeQueue 实现 QueuePort；InMemoryRepos 实现 Repos。
- 脚本化协作者 fake 实现 StateMachine、Reconciler、RunLifecycle、ContextBuilder、ResourceManager、LifecycleGuard；Web fake 实现 TeamworkClient。仅 F1 创建 fake，不在各 WP 复制。
- Runtime 路由由 MANAGED_RUNTIME_ROUTES 固定。GET lookup 的 key 是 URL 路径参数，expected_runtime_instance_id 是 query 参数；POST fence/interrupt body 分别使用 RuntimeTarget/RuntimeInterruptInput，body.dispatch_key 必须与路径 key 相同，否则 400。先注册 /executions/capabilities，再注册动态 key 路由。
- /chat 的 managed 请求使用 RuntimeDispatchInput，成功受理或同 key 重放返回 RuntimeExecutionFact（200）；GET lookup 返回 RuntimeLookupOutcome，found 为 200，not_found 为 404 且 authoritative=false；fence 返回 RuntimeFenceOutcome（200），interrupt 返回 RuntimeInterruptOutcome（200）。实例冲突统一 412 + ManagedExecutionError；其它错误按该 schema 的 status 返回。鉴权由既有 Runtime 服务认证机制处理，caller/owner 只接受 Core 注入的可信身份。
- ManagedRuntimePort 是逻辑 HTTP 适配接口，不要求 Runtime 反向调用 Core，也不将 Web 的身份字段直接传入 Runtime。
- ReconcileJob.owner_id 必须取自持久化 Task，补扫返回 task/owner 二元组；不能让 worker 绕过 owner 过滤。Resource.version 与 op_id 一起用于条件更新，租约续期也必须校验操作身份。
- `coordinator_id` 与 `assignee_id` 表示 Workspace ID；展示名称由 Host 查询。持久事件和历史 Run 保存旧提交，WorkItem.submission 仅为当前提交投影。
- Clock 只提供 now()，补扫/重试由持久队列的 not_before 调度，不另加进程内计时器。QueuePort.enqueue 必须使用 tx.db；编译样例位于 test/foundation/tx-compile.ts，不能把该样例当作真实 PG 原子性验收。
- Plugin 测试发现 `test/**/*.test.ts`，CP 测试发现 `test/managed-runtime/**/*.test.ts`；F1/F2 新目录无需改动冻结测试配置。

本节冻结 HTTP 形状，不替代 F2 的并发、故障、412 副作用前置及定向 interrupt 隔离测试。F0 测试中的四个 Runtime 名称仅验证共用协议 schema，不声称运行过四种 Runtime。

