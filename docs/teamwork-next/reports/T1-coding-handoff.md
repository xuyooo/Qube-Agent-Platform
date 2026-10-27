# T1 coding handoff

日期：2026-10-27（Asia/Shanghai）。WP T1；当前 chat/workspace 关联 ID：
`01a17bea-2075-7580-a677-107a38a9b977`。

- coding_status: **complete**
- acceptance_status: **pending_review / pending_environment**
- worktree: `C:/Users/cn-yongxu02/.codex/worktrees/f0d3/agent-platform`
- branch: `codex/teamwork-t1`
- base_sha / 消费的现行方案后继: `7b2bfab19c693c34a814230c2b0102e7acf448c9`
- code_head: `a6da48616e5f446c267d9c799a3ee0e5b82c1492`
- 最终 head 为本报告的后继提交，由完成消息给出，避免自引用。
- F0 contract: `509b340edd7c6ed3fd98cc075c22b288967a4acb`，后续交付 `6d9f406e04672851106edd1a7fbff41754c8386e`。
- F1: `25d441cb4f02cce737f0868ebb27327e4080157a`；F2: `46aa8a1e37426d7a10b308a98d54411fa549834e`。
- R0 probe contract: `768c8b67e78819aef5be3430c81d0d9f81b88925`，交付 `26b42bbe59029fb7f5bc77ade45cdf669077a24a`。
- D1 code: `1b8677508b82bbb7f2c560a80efad767cb23d482`，交付 `6be3075`。上述依赖均在 base 中；编码已集成不代表独立验收 done。

从干净 detached 基线创建本包分支，没有 reset、覆盖其它成果、移动集成分支或修改主 checkout。
没有子 Agent、其它 task 派发、push、PR、main 合并或部署。按 07 文末规则先编码后统一环境验收。

## 文件与实现

只新增四个获准的服务文件、`plugins/teamwork/test/commands/**` 和本报告。
未修改公共 schema/ports、D1、F1 fake、依赖声明/锁文件、全局 runner 或生产注册入口。

| 文件 | 内容 |
|---|---|
| server/authz.ts | 可信 Principal、owner/admin 范围校验、owner 过滤查询、统一领域错误及版本检查 |
| server/state-machine.ts | 冻结 StateMachine 的实现；十二类命令、服务端 allowed_commands、业务事件和同事务入队；验收验证收据与资源 CAS |
| server/commands.ts | 创建与命令幂等、持久响应、规范化 payload hash、查询、补充输入、原 turn 问题响应、事务外资源核验 |
| server/routes.ts | Fetch-compatible 工厂；固定路由优先、严格 schema、400/404/409/426/503 和异步 202；认证、协议、T6 及 SSE 注入边界 |
| test/commands/** | F1 fake 定向测试、D1/真实 pg-boss 共用命令和验收 suite、显式 PG 入口及说明 |

创建只写 backlog、创建事件和原始 TaskDetail 幂等响应，不 provision、不自动 start、无执行唤醒。
owner/角色授权和任务归属检查先于命令占位或重放；创建、草稿协调员修改和 start 另外调用 Host 的 workspace 授权函数。
同 request 不同规范化 payload 或 actor 返回 409；成功重放返回最初持久响应，不重新执行或要求旧 version 仍有效。

start 锁 PluginSettings，同事务冻结注入模板并写 ready/事件/队列。服务入口对 start/resume/retry 先锁 Settings，再锁 Task；
T6 应采用同一顺序。所有 D1 Task/Resource 更新均使用 expected + 1；数据库操作串行 await，不并发嵌套 savepoint。

pause/cancel 先写 control_intent、递增 dispatch_epoch、清除计划时间并同事务唤醒；不在命令线程直接中断 Runtime，
也不提前写 cancelled。取消处理中仍允许 resolve，以免 unknown 无法人工收敛。
resume 仅接受已确认暂停、无活动执行和不确定资源的状态。retry 仅针对当前单协调员的可安全重试终态，
要求 outcome 已应用、无更新 attempt；通过注入的 RunLifecycle.claim 创建全新 Run/key，旧 Run 不变。

submit_review 校验当前协调员 Run/epoch、必需 WorkItem、产物归属和验收条目；保存业务 result 与待 seal 意图，
不把执行停止或资源 seal 伪装成已完成。rework 保留旧 result_run_id/历史，记录原因事件并 blocked(waiting_resource)，
等待 T3/T5 确认恢复后再创建后续执行。

resolve_execution 只写 pending_resolution，Core 调用及执行字段投影归 T2/T5。resolve_resource 校验当前资源/op_id 和
非空证据引用，使用服务端 actor/time 写 resolved；resolved 仍禁止 resume/dispatch。引用本身不被当作可信失效证明，
T3 必须验证旧操作失效并 probe 后才能推进。事件中的证据 actor/time 同样由服务端规范化。

accept 分为短准备事务、事务外 ResourceManager.verify、短回写事务。回写重新校验 version、status、result_run_id、
当前 submission、活动执行、必需工作项、资源身份/op_id/完整版本；最后对每个资源执行 version CAS 并持锁到提交，
防止资源在读取后被并发修改。失败核验写 blocked(review_failed)，绝不 done；verifier 抛异常时返回 unavailable，
保留 pending 命令供相同请求重试。内部收据为一次性私有 WeakMap 数据，调用者不能自行伪造成功验证。

inputs 同事务保存 InputRecord/任务 version/事件/队列，不直接执行聊天。respond 检查 task/session/current_run/epoch，
先持久化 pending 命令及原 Run 身份，再在事务外调用 ExecutionPort.respond。Core 负责 question request 归属和
response_id 幂等；T1 复核返回 execution/session/dispatch_key/owner，回写再检查原 turn 关联。ACK 丢失后复用已保存身份，
即使同一 Run 已投影为 running 也可重试原回答；不启动新 turn、不写 Run 执行字段。完成后的响应持久重放。

## 装配与后续工作包约束

工厂均从具体文件导入，I1a 再统一导出/注册；本包未修改 server/index.ts。

1. `createStateMachine({repos,queue,clock,lifecycle,runs,resources,workflow})`；workflow 为 T4 提供的可信模板快照。
2. `createCommands({repos,queue,clock,machine,execution,authorizeWorkspace})`；Principal 必须由 Host 认证产生，不能取自 body/query。
3. `createRoutes({commands,authenticate,capabilities,checkProtocol,pluginCommand,events})` 返回 `(Request) => Promise<Response>`，
   在独立测试 app 挂载 `/api/teamwork`。T6 提供 capabilities、协议验证和管理员管理处理；events 提供 owner 范围 SSE。
   协议拒绝可使用 authz.ts 的 `fail('protocol_mismatch', ...)`；本包未发明新的必需协议 header。

资源管理 `verify(ReviewInput)` 的 **ready 必须表示已重新探测可信资源绑定并重算匹配该 submission.digest**，
不能仅返回 schema 合法或数据库中的 sealed。R0 probe 仅能证明当前挂载模式，不提供 digest 或旧操作失效证明。
本包测试用 F1 FakeResourceManager 注入这些结果，不声称已实现 T3 或验证真实 AFS。

T2/T5 和后续成员写路径须先锁同一个 Task 再组合 Run/WorkItem 业务变更，避免在验收事务中绕过 Task 关联锁。
T1 不投影已有 Run 的 status/seq/session/execution/failure；新 Run 初始 queued 通过 T2 claim。
执行装配采用 `ExecutionOwner {owner_id: task.owner_id, owner_ref: task.id}`，respond 与 T2 dispatch 必须一致。

T5 应按持久 control_intent 优先处理 pause/cancel/submit_review，读取 pending_resolution、resolved 资源和
waiting_resource/rework 事件推进。唤醒 job 只携 task/owner/reason，不将外部动作假装已在事务中完成。
所有异步意图仍需 sweep 恢复；不依赖浏览器在线。T4 工具的 Session token/run_ref 校验和 agent 写权限归 T4；
本包 HTTP Principal 仅 owner/admin，不能把 agent 请求直接当作 owner HTTP 请求重放。

## 实际检查

在 `plugins/teamwork` 执行，使用既有锁文件依赖。没有启动 PG、Runtime、AFS 或 Docker。

| 检查 | 最终结果 |
|---|---|
| npm run typecheck | 通过，含真实 PG 入口类型 |
| npm test -- test/commands | **5 文件、40 项通过；1 文件、21 项 PG 用例明确跳过** |
| npm exec -- biome check --write server/authz.ts server/commands.ts server/state-machine.ts server/routes.ts test/commands | 14 个源码/脚本文件检查通过，应用项目格式 |
| npm run check:imports | 通过，40 源文件；数据库边界 29 节点、8 正负检查 |
| npm run build | 通过，类型构建；不代表生产装配或镜像验证 |
| node test/commands/run-pg.mjs | 预期退出 1：TEST_DATABASE_URL 缺失，明确 **未执行真实 PG** |
| git diff --cached --check | 通过 |

首轮类型检查因尚未安装 CP 的 pg/pg-boss/Vitest 依赖失败；按既有 lockfile 安装后通过。
安装期间曾遇自动审批服务用量限制，命令未执行，后续测试写入也未执行；人类发送“继续”后恢复并完成。
未绕过审批、修改 hooks 或声称全仓 knip 已运行。没有重复无关全仓测试。

## Claude 独立验收

从最终集成 head 安装既有依赖，在插件目录设置专用 `TEST_DATABASE_URL` 后运行：

```text
node test/commands/run-pg.mjs
```

预期执行 **21 项实际 PostgreSQL/pg-boss 用例**。F0 harness 要求 PostgreSQL 13+、CREATEDB、pgcrypto 权限，
只创建/清理本次随机临时库。细节见 `plugins/teamwork/test/commands/README.md`。

重点独立审查：owner-before-replay、跨命令 request 冲突、持久响应、十并发 start、同事务回滚、
start/drain 同行锁及跨包锁顺序、cancel/unknown 收敛、原 turn 回答与 ACK 丢失、
验收 Task/Run/Resource 并发变化、T3 verify 的 digest/可信资源语义和迟到 mutation。

真实 PG、跨包装配、500-seed Q1、真实 Runtime/AFS、SSE 实际传输、镜像/Web/生产切换均待后续统一验收。
当前无已知阻断本包类型或 fake 定向测试的错误；不宣告 done、G0～G5 或发布。
完成报告提交后向主对话上报一次并停止，由主对话确认 idle 后串行推进；不自行唤醒 T2。
