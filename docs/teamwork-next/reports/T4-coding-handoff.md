# T4 coding handoff — integration blocker

日期：2026-10-30（Asia/Shanghai）。WP T4；task `01a18bde-e4b0-7bf0-97b5-5b2c7b1cf379`。

- coding_status: **blocked_contract / incomplete**。本次仅交付可执行衔接缺口证据，不是 T4 工厂实现。
- acceptance_status: **pending_review / pending_environment**。不能推进 T5。
- worktree: `C:/Users/cn-yongxu02/.codex/worktrees/2feb/agent-platform`
- branch: `codex/teamwork-t4`
- base: `9e132e2d65d138f220c389196e71e80539024a07`，初始干净、detached HEAD；已创建独立分支，未改 integration。
- plan: 3.2.3-draft；AFS contract `c18401bc3f36ed1d6f06782acc225164cdabccd2`，交付 `92b6282776175938aa857e8d9c98cbdc1fff6321`。
- T1 code `a6da48616e5f446c267d9c799a3ee0e5b82c1492`；T2 integrated `cdaec4b55335d2f7f4ed7a02eaef1b3ee95841b5`；T3 code `e90d277`，交付为当前 base。依赖已纳入基线，验收仍 pending。
- 本报告和复现一起本地提交；准确最终 head 由最终回复和一次性上报给出，避免自引用。

## 已确认的阻断

本包要求复用 T1 提交状态转换、保存真实 Agent 身份，并在同一事务中重验当前 Session/Run/epoch 后写入。当前 T1 没有可消费的受信任 Agent 提交入口：

1. `server/commands.ts` 的 `commands()` 首行调用 `authorize(principal)`，只接受 owner/admin。其事务由函数内部持有，没有让 T4 在同一 Tx 内验证 Session 的入口。
2. 直接复用 `server/state-machine.ts` 的 `apply(tx, task, command, actor)` 也不可行：开头同样调用 `authorize({actor, ownerId})`；`allowedCommands()` 也调用它。`kind=agent` 即使对应正确持久 SessionBinding、当前 running coordinator Run，也一律 not_found。
3. `server/authz.ts` 的限制对 HTTP 边界是正确的，不能简单允许所有 agent。把 actor 改为 owner 再调用会丢掉真实操作主体，也违反 T1 交接明确的“不能把 agent 请求直接当作 owner HTTP 请求重放”。只在调用前检查一次 Session 不解决事务内竞态。

`test/context-tools/contract-gap.test.ts` 使用实际 T1 工厂和 F1 InMemoryRepos/FakeQueue，构造相同有效 Task/Run/Session：owner 路径成功并持久保存 result/control_intent；agent 命令入口拒绝；持有 Task 锁且读到正确 SessionBinding 后直接调用状态机仍拒绝，事务未留下 result/版本变化。它验证的是缺口存在，不是将拒绝当作 T4 功能完成。

T4 精确授权禁止改 T1、公共契约和共享 fake。未冒充 owner，未复制 Task 状态机，未引入私有扩展、空工具或兼容 fallback。本次不提交无法端到端使用的半套生产工厂。

## 最小修订建议（由 INT 授权原 owner 串行实施）

保持 HTTP Principal 的 owner/admin 校验不变；在 T1 增加受信任的事务内提交应用入口，并复用现有 submit_review 转换逻辑。该入口应能由 T4 在锁住 Task、验证持久 Session/Run 后调用，事件/命令记录保留 `kind=agent`，不能仅凭调用方自报 actor 放行。不要将通用 `authorize()` 全局放宽。

冻结这条边界的授权责任和事务所有者：同一 Tx 内按 Settings→Task 锁序、逐个 await，先校验可信 Core owner/task/session/execution/workspace 与 SessionBinding/current_run/work_item/role/epoch/attempt/非终态，再查幂等记录；同 request_id 改载荷冲突，expected_version 与写入/事件/队列原子提交。无须新增数据库列、修改 T2/T3 或复制状态机。可以由原 T1 owner 给出最小具体函数签名；T4 不擅自修改公共 port。

另需明确 report 的业务边界：冻结工具 schema 有 `result: Submission`，TaskCommand 不含 report。建议 report 保存当前 Run 的业务 result 和事件/版本/队列，submit_review 再复用 T1 设置待 seal 意图；不要把 report 偷换成自动 submit_review。需与原 owner 确认入口分工后实施。

## Artifact 与上下文装配发现（不混称新增已证实阻断）

- `Repos.insertArtifact` 和 D1 实现确实存在；当前生产消费者没有登记 Artifact 的调用，T3/T1 只读持久清单。工具 strict schema 只接收 artifact_ids，没有 path/checksum/size/media_type，不能私加 `artifacts` 字段或猜测文件。复现第 4 项验证多余字段拒绝、未登记 ID 无法提交。
- INT 应明确可信 Artifact 登记的装配责任/输入来源。已有 ID 的提交可以消费持久记录，但不能将“宿主先写入”的未实现前置宣称端到端文件交付已完成。字节可信性仍由 T3→A1 fresh verification 保证，模型自报 checksum/probe.digest 不是验收依据。
- T3 `resourceRoot(ownerId,taskId)`、`resourceRunPath(root,runId)` 与公共 `afsArtifactManifest` 是后续必须复用的路径/摘要定义；摘要只包含稳定资源身份和持久 Artifact，seal op_id/attempt 由后置 receipt 绑定。
- T2 `buildInput(task,run)` 在 Core prepare 前调用，首次 run.session_id/execution_id 为 null。不能伪造 RunRef.session_id 调用面向活动 Session 的 ContextBuilder，也不能在 context build 内偷偷 prepare。T4 后续需明确可信 owner scoped 初始渲染入口与已绑定 Session 的 get_context 校验职责，复用同一冻结模板渲染；T5 prepare resources before claim。
- 模板必须从 start 保存的 workflow_snapshot 消费。不能用运行中重新加载“最新版”替换快照。

## 本次实际检查

使用现有锁文件安装插件依赖；没有更改依赖声明或锁文件。首次 typecheck/build 因本工作区未安装 internal/types 与 control-plane 依赖失败，补装其锁文件依赖后复核通过；未把依赖缺失诊断为业务代码错误。

以下命令工作目录为 `plugins/teamwork`：

| 检查 | 实际结果 |
|---|---|
| `npm exec -- vitest run test/context-tools/contract-gap.test.ts` | 1 文件，4 passed；实际运行，不是仅发现 |
| `npm exec -- vitest list test/context-tools/contract-gap.test.ts` | 列出全部 4 项，默认配置能够发现 |
| `npm run typecheck` | 补齐锁定依赖后通过 |
| `npm exec -- biome check test/context-tools` | 1 文件通过，无修改 |
| `npm run check:imports` | 54 公共源文件、29 DB 依赖节点、8 正反检查通过 |
| `npm run build` | 补齐锁定依赖后通过；不代表生产装配通过 |
| `git diff --cached --check`（仓库根） | 提交前通过 |

没有修改产品代码，未反复跑全仓或无关回归。复现直接调用真实 T1 工厂；没有新 fake，也没有修改 T1 的既有测试。

无 TEST_DATABASE_URL，真实 PG 未运行；本次复现不涉及新增 DB 实现，未新增 PG 套件，未使用 PGlite。真实 Runtime/AFS、Session 竞态、T4 模板/工具/manifest 与 T1/T3 端到端协作尚未实现或验证。A0/A1 仍是后续缺失的产品实现，不仅是环境缺失，当前不能部署。

## 恢复与上报

先由 INT 核对最小复现与 T1 边界，串行修订并集成后恢复原 T4；不能把本证据提交视为 coding complete 或派发 T5。本次没有完整 ContextBuilder、模板读取/渲染、scope resolver、工具工厂可供 T5/I1a 消费；Claude 先 review 缺口，完整 T4 恢复后再执行其完整验收清单。

已使用 read_thread 核验主对话人类消息 `01a18631-237b-7062-a68a-dfb146145029` 原文：“为分发的这些task都授予跨会话权限，让他们可以及时的上报task状态”。提交本报告后停止代码工作，仅向主对话 `01a080fb-420b-71d3-b624-e1bae53951ed` 上报一次并立即 final；不唤醒后继、不 push/PR/main 合并/部署。
