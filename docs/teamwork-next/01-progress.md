# 当前进展与来源

源码基线核对时间：2026-10-25；调度与方案修订：2026-10-26。此处展示的是代码/文档证据，不是生产环境实时指标。

## 1. 基线

- 本地检出分支：codex/webhook-array-filter，HEAD 14b254d2f1c054c161a2b3425fe63d3d128911a5。
- 本地 origin/main 引用：3a0540eb35614ed4e2951a524052753a4dff15fc；本轮未 fetch，因此不保证远端当前仍为此值。
- 另一个对话《功能迭代和优化》报告 Batch A/B/C 已合入 main@3a0540e；本轮核对了工作区对应源码，未重新执行测试或验证部署。
- 本地 docs 下有 Batch A/B/C 报告，没有此前 docs/teamwork-v2，也没有 plugins/teamwork。不能将历史方案评审通过计作功能已经实现。

## 2. 交付进展看板（证据快照）

| 已有代码 | 已有设计、待实施 | 待验证 |
|---|---|---|
| AgentCall 调用账本、租约、结果快照 | 完整 Managed Execution 与 runtime dispatch 身份 | 已有 AgentCall 真实崩溃/断网/DB 故障验收 |
| Core 自动投递、30 秒补扫 | Task/WorkItem/Run 状态机与 reconcile | 本轮托管执行全 runtime 安全门槛 |
| DB Session Turn Claim | Teamwork 专用 Session 所有权与入口隔离 | 真实 AFS 超时、只读及旧请求隔离 |
| SDK 会话 Store、SSE、Composer、Question、Waiting | 独立七列 Kanban Plugin、详情、业务事件 | Plugin 独立宿主与实际发布/回滚 |
| Preview Task/成员/Session 关系、AFS 工具 | 资源状态、人工验收、成员并行、命令幂等 | 生产部署健康 |

“已有代码”不表示已通过本轮验收。“待验证”不能伪装为缺少实现，也不能伪装为已发布。没有访问生产任务 API，无法提供当前真实任务数、运行 Agent 数或完成率。

## 3. 源码证据

| 结论 | 位置及观察 |
|---|---|
| AgentCall 已持久化 | ../../control-plane/migrations/148_agent_calls.sql；../../control-plane/src/services/db/agent-calls.ts：running/ended/failed 与 pending/delivered/consumed/dropped 分开，带投递租约 |
| 自动投递归 Core | ../../control-plane/src/services/chat/agent-call-delivery.ts：settleSessionTurn、deliverAgentCallResults、sweepAgentCalls，StartTurn 注入 |
| Session 互斥已实现 | ../../control-plane/src/services/chat/session-turn.ts：claim/adopt/renew/release；不能替代外部执行身份 |
| 普通执行入口已共享一部分 | ../../control-plane/src/services/chat/dispatchChatTurn.ts 调 executeChat；还不能当作已实现 dispatch_key/fence |
| Task 尚无业务状态 | ../../control-plane/src/services/db/teamwork.ts 的 TeamworkTask 只有 id/owner/name/brief/coordinator/afs/timestamps |
| UI 仍推导协作 | ../../web/src/components/teamwork/TeamworkSection.tsx：deriveMemberSessions、buildTeamworkContext |
| AFS 仍是 Preview 生命周期 | ../../control-plane/src/services/teamwork.ts：provisionTeamworkShare、mountTeamworkShareForMember、teardownTeamworkShare |
| Plugin 还需 fleet 贡献扩展 | ../../web/src/plugins/types.ts：WorkspacePlugin 当前为 toolResultHandlers + panels，没有目标 fleet app 契约 |
| SDK 可复用 | ../../internal/ui-sdk/src/index.ts；../batch-c-sdk-contract.md，含实例 Store/SSE 与会话公共组件 |
| SQL 编号已占用 | 142～148 已有正式 SQL；不能照旧 Teamwork 方案复用这些编号 |

## 4. 跨对话提取结果

来源一：《功能迭代和优化》，对话 ID 01a09ea4-e5db-7b80-9343-3a0560588deb。

用户明确约束：Agent 异步结果投递属于 QAP Core；Teamwork Kanban 独立 Plugin；不向 AgentCall 加 Task/Board 必填字段；Kanban 可用公共 UI SDK，不依赖 Web 私有 Store；SDK 不含 Kanban 逻辑；Batch B 不建设通用 Workflow Engine/完整事件总线。本方案按这些约束设计两个互斥的执行所有权场景，详见 README §5。

来源二：《QAP-看板插件设计架构讨论》，对话 ID 6aacf10b-c300-83e8-9e9d-5064c68d53fd。

采用 Task→WorkItem→Run→Managed Execution→Session；执行成功不等于业务完成；queued Run 是 durable claim；安全有限重试；stall 检测先行；资源失败保留证据；人工验收。该对话基于 main@80361d0，不能覆盖后来的 Batch B/C 源码事实。

来源三：本对话 2.2.3～2.2.9 的评审结论。

沿用 R1 单一执行投影、R2 终态吸收、R3 资源操作身份、R4 外部确认，以及契约/fake 先行、统一任务板依赖、公共装配、候选切换验收。历史文档不在本次分支，本文不声称逐字恢复了旧版完整契约。

来源四：本地 C:/workspace/symphony/SPEC.md 与 elixir/lib/symphony_elixir_web/live/dashboard_live.ex。

复用任务驱动 reconcile、claim、retry、运行观测和人工接管思想；本地 UI 的运行/阻塞/重试与用量信息映射进七列 Kanban。七列是 QAP 产品要求，不误称 Symphony 原生七列。

## 5. 下一步可执行进展

已下发 F0/F1/F2/P1/R1/R2/D1/U1 共 8 个 task。最近确认 F0 正在落实契约与构建，其他 7 个等待 F0；这不是实时运行状态查询，也不表示已通过门禁。当前仅 F0 获准继续，按用户要求串行调度。3.1 将 R0 独立，并把 I1 拆为 I1a/I1b/I1c；详见 03 的依赖表与 06 的衔接记录。上面的源码表保留为原始基线，不代表其他 worktree 中没有新实现。后续进展以每个 WP 的提交、测试报告与闸门为准，不按文档页数或 Agent 自报“完成百分比”累计。

## 6. F0 最新已知交付与 3.2 待办（2026-10-26）

F0 已提交 head a3a7ae1de824d2585eb70ccac73f88054803d627，契约候选 509b340edd7c6ed3fd98cc075c22b288967a4acb，当前对话状态 idle。其报告记录 12 项契约测试及消费检查通过，Docker 与完整 Web 构建未验证；详见 [原始验收记录](05-f0-report.md)。不能继续描述为 19 项未提交或缺少报告。3.2 新增真实 PG harness、类型版本对齐等收尾要求，尚未实施；集成分支和统一 plan_commit 仍待 INT 完成。未唤醒后续 task。
