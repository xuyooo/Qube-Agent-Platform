# Agent 提交与初始上下文修订 — 3.2.4-draft

日期：2026-10-31。承接 08/09，保留其执行事实、AFS 证据及发布门禁。本包范围由 INT 限定为 T1 修复；不实施 T4/T5，不修改 T2/T3/D1/Core MCP wire/migration。

## 1. 基线与当前结论

从 T1 原交付 `4572cc068a7c86919d58521f6443725ffb590c8a`，先 ff-only 到集成基线 `9e132e2d65d138f220c389196e71e80539024a07`，再普通 merge T4 证据 `b3ba186b25c764b211646fb166787e908abe8e5e`（实际 fast-forward）。保留历史 T1/T4 报告。

本包提供可消费的 T1 AgentCommands 与公开 schema，并冻结 T4 初始上下文/登记工具的职责。已用真实 T1/T2/T3 工厂及 F1 ports 跑通正常结束后的登记→report→submit→seal→fresh verify；这不是生产装配或真实 AFS 验收。另已复现 §5 的 T2 竞态，故修复闭环仍 incomplete，不能据此恢复 T4 或推进 T5。

## 2. 受信任的 Agent 写入口

公开 port 位于 `plugins/teamwork/server/ports.ts`：`AgentCommands.report(context,input)`、`submitReview(context,input)`、`registerArtifact(context,input)`。消费入口为 `createStateMachine(deps).agentCommands`，实现位于 `server/agent-commands.ts`，复用状态机内部唯一 submit_review 转换。不得直接导入内部组合函数自行注入替代转换。

context 是 Host 认证得到的 `McpSessionContext`，由 T4 工具工厂捕获，不能来自工具 JSON。当前要求 principal.id 等于 ownership.owner.owner_id、turn_owner=orchestrator、owner_ref=Task ID、execution_id 非空；管理员身份也不能越 owner。工具不接受裸 Actor、skipAuth、validated 标记或冒充 owner。

每次写入均由 T1 持有完整事务：Settings 行锁→owner-scoped Task 行锁→Run/SessionBinding 校验→幂等查找→业务写入/事件/队列/响应同事务提交。必须匹配 task、workspace（首版 coordinator_id）、session、execution、current_run、coordinator role/kind、空 work_item、dispatch_epoch、最新 attempt；Run 只能 running/waiting_input，不能 pending_resolution；Task 只能 in_progress/blocked，disabled 拒绝、draining 允许已存在 turn。旧/终态/越权上下文即使存在 request_id 也先拒绝。

幂等 scope 仍为 task，hash 包含操作名及完整输入，actor 固定 `{kind:'agent',id:session_id}`。HTTP commands 及公有 StateMachine.apply/allowedCommands 继续只接受 owner/admin，不能用已有 owner 请求身份重放 Agent 操作。

- report 只保存不可变 Run.result，增加 Task.version、submission_changed 事件和事务队列，不设置 result_run_id/control_intent/epoch，不 seal，不修改 Run 执行状态、seq、failure、outcome 等字段。首次报告须已完整准备好最终 manifest；同一 Run 不能更换报告内容。
- submitReview 复用 T1 acceptance/必需 WorkItem/产物归属校验，保存 result、设置 result_run_id 和 submit_review、epoch+1，排队等待收敛；不自行声明 succeeded 或 in_review。
- 提交导致自身 epoch+1 后，只能用原 RunRef、原 request_id、原输入、原 agent 重放已提交响应，且 result_run_id 和 Run.result 仍匹配；新 request_id 或新 report/登记均拒绝。terminal/旧 attempt/Session 改绑/取消暂停后的旧请求均不重放。不得将 ref.epoch 改成 Task 新 epoch 绕过检查。

## 3. 明确的产物登记路径

`contracts/tools.ts` 新增 `RegisterArtifactInputSchema` / `RegisterArtifactOutcomeSchema`，工具名固定 `register_artifact`。输入为写 envelope（run_ref/request_id/expected_version）加 relative_path、checksum、size_bytes、media_type；输出为写回执加 Artifact。仅支持相对 ASCII 安全路径段，拒绝绝对路径、反斜线、百分号编码及 `.`/`..` 段。checksum 使用现有 sha256 schema。

T1 负责事务身份校验、持久登记、幂等和审计。要求唯一当前 Resource 为 ready/read_write mount，绑定 coordinator workspace 且 external_id 非空。Task/Run/work_item/ID/created_at 均由服务端决定，path 使用 T3 `resourceRunPath(resourceRoot(owner,task),run)` 加相对路径。重复 run/path 拒绝；report 之后冻结登记，不能改变已报告 manifest。

**登记是带可信身份归属的元数据声明，不是字节证明。** checksum/size/media_type 来自代理声明，事件明确 metadata_source=agent_declaration；不新增“已验证”字段。已有 workspace 文件读取路由（`control-plane/src/routes/workspaces/agent.ts`）及 Runtime `/files/*`、`/afs-files/*` Dufs 代理可读取普通文件，但不提供不可变快照和 fresh AFS 证据，不能替代 A1。文件先由协调员在已挂载的 run 输出目录写入，再显式登记；本包不新增上传 API，不假定 Host 隐式 insertArtifact。

T4 在 `server/tools.ts` 实施 register_artifact 注册与 schema 映射，调用已交付 AgentCommands；`server/context.ts` 返回持久资源和输出目录；`server/templates.ts`/`templates/**` 说明写文件→登记取 ID→报告→提交顺序。T4 使用登记返回的完整 Artifact 和稳定资源绑定，通过公共 `afsArtifactManifest` 计算 manifest digest；不猜测字节或自行插入数据库。

T3→A1 在 seal/verify 时对不可变快照 fresh 读取文件原字节、重算 checksum/size、验证路径/资源/Run/manifest，任何缺失、符号链接/替换/写别名风险无证据即 fail closed。登记成功或旧 digest 永远不等于验收通过。A0/A1 仍缺产品实现，不只是缺环境。

## 4. prepare 前的初始上下文

新增公开 `InitialContextInputSchema={task_id,run_id}` 与 `InitialContextBuilder.buildInitial(input):Promise<Context>`；返回现有 Context，不新增伪 Session。T4 在 `server/context.ts` 导出 `createInitialContextBuilder({repos,ownerId})`，ownerId 由可信 Host/job 装配捕获，不从输入取。实现必须 owner-scoped 查询 Task、Run 归属/当前 attempt/epoch/控制意图/queued 状态，读取 start 冻结的 workflow_snapshot 和当前资源，允许 session_id/execution_id 为 null。初始读不触发 prepare、dispatch、挂载或任何网络副作用。

活动会话另由同文件 `createContextBuilder({repos,context})` 实现既有 `ContextBuilder.build(ContextInput)`；context 为捕获的 Host-authenticated McpSessionContext，验证 Session/Execution/RunRef/角色与任务归属，输入 actor 只能与真实 agent 相符，不能作为授权来源。`get_context` 仅走该路径。两入口共享同一纯渲染函数，模板来自 Task.workflow_snapshot，不能读取“最新版”替换快照。

T5/I1a 装配将 T2 `buildInput(task,run)` 的 prompt 取自 owner-scoped buildInitial，runtime instance 与可复用 session 由原 Host 执行装配提供。顺序保持 resources prepare→claim Run→buildInitial→Core prepare→持久绑定→dispatch；不能在 context 中预先创建执行，也不能虚构 RunRef.session_id。当前只有 port/schema，工厂归 T4，未以空实现宣称完成。

## 5. 已证实的 T2 跨包阻断（须 INT 另行授权）

证据：`plugins/teamwork/test/commands/agent-lifecycle.test.ts` 第二例，真实 createRunLifecycle/createStateMachine，F1 Execution 模拟 running 事实先于 dispatch ACK 到达。T2.project 保存 running，Agent 合法 submitReview 把 control_intent=submit_review、epoch+1；dispatch 返回后 T2 `stopped()` 将任意控制意图/epoch 改变视为中断原因，调用 execution.interrupt，最终 Run=interrupted。T3 `resources/review.ts` 只接受 succeeded，因此正常代理提交被阻断。

最小后续改动归原 T2：`plugins/teamwork/server/run-lifecycle/index.ts` 区分“禁止新派发”和“必须中断已派发 turn”。当前被选为 result_run_id 且只有自身 submit_review 导致 epoch+1 的同一运行 turn 应保持观察/等待权威终态；取消、暂停、旧 attempt、其他 epoch 变化仍定向中断。覆盖 dispatch 返回、异常刷新、重复 dispatch 的分支，不能简单全局忽略 submit_review 或放宽新发送条件。

原 T2 补 `server/run-lifecycle/lifecycle.contract.ts` 及 PG 共用套件的竞态/取消回归，并将本次“观察到错误中断”的证据用例转成“不误中断且正常 succeeded 后 T3 可验证”的验收断言。本包未修改 T2/T3 文件。INT 未授权修复和集成前，保留 incomplete；不要把复现测试通过误读为缺陷已修复。

## 6. 接手与验收

先 review 本地 T1 修复和上述跨包证据，由 INT 串行指派原 T2 完成所需调整；统一基线后再恢复原 T4。T4 补 scope/tool/template/context 工厂及 register_artifact/初始上下文/agent audit/字节不可信的集成测试，再由 INT 决定 T5。未运行真实 PG 时显式记 skipped，不能用 F1 或测试数量替代 PG/Runtime/AFS 验收。禁止 push/PR/main/部署和自动唤醒后继。
