# T1 Agent submission 修复交接

日期：2026-10-31（Asia/Shanghai）。task `01a17bea-2075-7580-a677-107a38a9b977`，分支 `codex/teamwork-t1`。

- coding_status: **blocked_cross_package / incomplete**。T1 入口与契约修复已实现；T2 提交期间的误中断竞态已证实，端到端解阻不能宣布完成。
- acceptance_status: **pending_review / pending_environment**。T4/T5 保持停止，A0/A1 仍缺真实产品实现。
- worktree: `C:/Users/cn-yongxu02/.codex/worktrees/f0d3/agent-platform`。
- 原 T1 交付 `4572cc068a7c86919d58521f6443725ffb590c8a`；ff-only 基线 `9e132e2d65d138f220c389196e71e80539024a07`；随后普通 merge T4 证据 `b3ba186b25c764b211646fb166787e908abe8e5e`，实际 fast-forward。
- 本次代码及方案提交：`ad6c70efbae098a85165fa4cc5ae9e8ba77bd87f`。本报告单独提交，最终 HEAD 由最终回复和一次上报给出，避免自引用。
- plan: **3.2.4-draft**，规范见 [10](../10-agent-submission-amendment.md)。原 T1/T4 handoff、08/09 不改写。集成分支仍为 `9e132e2d65d138f220c389196e71e80539024a07`。

## 已交付的修复

`createStateMachine(...).agentCommands` 提供 report/submitReview/registerArtifact，由 Host-authenticated McpSessionContext 进入。Settings→Task 锁、owner/workspace/session/execution/current_run/role/work_item/epoch/attempt/控制意图/非终态检查全部先于幂等重放；保存真实 `{kind:'agent',id:session_id}`。HTTP 及公有 StateMachine.apply 仍拒绝 agent，内部复用同一 submit_review 转换，不提供 skipAuth 或伪 owner。

report 只写不可变 Run.result、Task 版本、事件及事务队列；submitReview 设置待 seal 意图和 epoch+1。仅原提交可在自身 epoch+1 后重放，terminal/旧 attempt/改绑/其他控制意图拒绝；不修改 Run 执行投影或调用 seal。回滚、并发重复请求、HTTP request_id 冲突和身份隔离均有回归。

register_artifact 明确接收 relative_path/checksum/size_bytes/media_type 与写 envelope；服务端生成 Artifact ID/Run/Task/path/time，复用 T3 输出目录。当前 Resource 必须是正确 workspace 的 ready/read_write mount。登记仅保存代理元数据声明，不证明字节可信；事件标注 agent_declaration。T4 后续实现公开工具包装，不再假定 Host 已暗中登记；T3→A1 fresh 不可变快照校验仍是验收依据。

新增 InitialContextBuilder.buildInitial({task_id,run_id}) port/schema，明确 T4 owner-scoped 初始渲染与已认证 Session get_context 分离，共用 workflow_snapshot。首次 session/execution 为 null 合法；禁止虚构 RunRef 或在 context 中 prepare。这里只交付契约，T4 工厂尚未实现。精确文件归属、工具包装和 T5/I1a buildInput 装配见 04/10。

## 必须先处理的跨包阻断

`test/commands/agent-lifecycle.test.ts` 使用真实 T1/T2 工厂，模拟 running 事实已到达但 dispatch ACK 尚未返回；当前 agent 合法 submitReview 后，T2 `server/run-lifecycle/index.ts` 的 stopped 将 submit_review/epoch+1 视为必须中断，最终 Run=interrupted。真实 T3 `server/resources/review.ts` 只接受 succeeded，因此该路径无法封存验收。

该证据测试**通过意味着缺陷复现成功，不意味着缺陷已修复**。另一个测试使用真实 T1/T2/T3 和 F1 Execution/AFS，验证正常 ACK 返回后登记→report→submit→succeeded→seal/verify 成功，文件改变后 verify blocked。

本次授权明确禁止修改 T2/T3/D1/Core MCP wire/migrations，所以未越界修补。INT 应另行授权原 T2 区分“禁止新派发”和“中断已有执行”：仅当前 result_run_id、同一 turn、自身提交导致 epoch+1 时等待自然终态，其他控制/过时执行仍中断。覆盖 dispatch 成功、异常刷新、重复调用及取消暂停竞态；随后把本证据断言改为无误中断，并验证 T3 成功链。不能通过接受 interrupted、放宽新派发、伪造 succeeded 或取消 epoch 保护解决。

## 实际验证

命令工作目录：`plugins/teamwork`。未安装或修改额外依赖，未启动子 Agent。

| 检查 | 实际结果 |
|---|---|
| `npm run typecheck` | 通过，包含最终修改 |
| `npm test -- test/commands test/context-tools test/foundation` | 13 文件通过、2 文件跳过；**140 passed / 57 skipped** |
| `npm exec -- vitest run --config server/run-lifecycle/vitest.config.mts` | **32 passed / 30 skipped** |
| `npm exec -- vitest run --config server/resources/vitest.config.mts` | **41 passed / 39 skipped** |
| `npm run check:imports` | 55 公共源文件、29 DB 依赖节点、8 正反检查通过 |
| `npm run build` | 通过 |
| `npm run check:consumers` | control-plane/web/scheduler 契约 typecheck 与 bundle 通过 |
| `biome check` 本次 12 个代码文件 | 通过；未批量格式化其它工作包 |
| `npm run lint` 全目录 | **未通过**：94 个文件中 72 个 format 诊断；包括未改动 contracts/tx.ts、client.ts、host.ts、T2/T3 tsconfig 等 CRLF/LF 差异。JSON 汇总确认全部为 format、无其它类别；未把它描述为全仓 lint 通过 |
| `git diff --cached --check` | 代码提交前通过；报告提交前再次检查 |

以上三组测试合计 213 passed / 126 skipped，其中含一个“已观察到错误行为”的 blocker 证据测试。真实 PostgreSQL 未运行：TEST_DATABASE_URL 缺失。新增 agent.pg.test.ts 与 F1 共用 36 项事务契约，使用 F0 createTestDatabase 的每例随机独立数据库和 D1/pg-boss；run-pg.mjs 已包含原 T1 与新增套件，缺 URL 必须非零退出，不用 PGlite 替代。不将未运行的 PG、真实 Runtime、生产 MCP、AFS/A0/A1 或完整用户流程写成通过。

## 后续与停止条件

INT 先 review 本次局部修复与 T2 blocker，决定串行授权原 T2；更新统一基线后再恢复原 T4。T4 仍需 context/templates/tools/scope-resolver、register_artifact 包装及完整集成验收，不能自动推进 T5。A0 外部存储协议与 A1 平台 adapter 均是缺失实现；本包不解除发布门禁。

已核验主对话人类消息 `01a18631-237b-7062-a68a-dfb146145029` 授予派发任务跨会话上报权限。最终提交后仅向主对话 `01a080fb-420b-71d3-b624-e1bae53951ed` 上报一次，随即停止。未 push/PR/main/部署，未改 integration，未唤醒 T4/T5。
