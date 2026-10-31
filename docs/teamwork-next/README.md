# QAP Teamwork：当前基线上的 Plugin 与并行实施方案

> 当前有效版本：**3.2.5-draft（2026-10-31）**。GPT 仅编写产品代码与修复；Claude 负责测试设计、测试代码及全部验证执行。详见 [11 分工与任务审计](11-coding-validation-ownership.md) 和 [07 派发规则](07-serial-coding-tasks.md)。下方旧版本执行状态为历史背景；旧验证要求是 Claude 验收要求，不是 GPT 编码门槛。当前仅 T2 修复运行，随后恢复 T4；不以测试通过解锁编码，不降低发布门禁。

> 2026-10-31 当前修订：**3.2.4-draft**，Agent 提交、产物登记及初始上下文边界见 [10](10-agent-submission-amendment.md)。基线 9e132e2 已含 T2/T3 编码；T4 缺口证据 b3ba186 已纳入。本次仅 T1 修复运行；已复现 T2 在提交验收后误中断当前 turn 的跨包阻断，修复闭环仍 incomplete。INT 处理后再恢复原 T4，禁止自动推进 T5；统一验收与发布门禁不变。

版本：3.2.4-draft · 日期：2026-10-31 · 状态：T1 提交入口修复待审，跨包阻断未解除；编码不等于统一验收通过。

本方案承接本对话 2.2.9 的安全原则，吸收《功能迭代和优化》的 Batch B/C 实际交付，重新划分工作包。不是把旧方案的 59 个 WP 全部重做，也不声称 2.2.9 已经实现。当前检出分支中没有 docs/teamwork-v2；本目录是独立的新提案，不自动替换未读取到的历史文件。

- [当前进展及证据](01-progress.md)
- [模块契约与安全边界](02-contracts.md)
- [多 Agent 并行开发任务板](03-parallel-plan.md)
- [F0 精确路径与归属](04-f0-ownership.md)
- [F0 已提交的 3.1 验收记录](05-f0-report.md)
- [版本修订与已有 task 接手规则](06-plan-handoff.md)
- [串行 coding 派发与 Claude 验证](07-serial-coding-tasks.md)
- [执行预登记修订及恢复约束](08-execution-prepare-amendment.md)
- [AFS 证据及产物验证修订](09-afs-evidence-amendment.md)
- [Agent 提交与初始上下文修订](10-agent-submission-amendment.md)
- [T1 修复交接及未解除阻断](reports/T1-agent-submission-handoff.md)

## 1. 决策与范围

产品采用三部分：独立 Teamwork Web Plugin、受信任第一方 Teamwork server module、随任务启动冻结的 workflow template。Web bundle 可单独发布；后端随 CP / scheduler 构建静态注册，不建设任意后端插件热安装。

Core 负责执行、Session 占用、调用结果投递、权限和 Runtime；Teamwork 负责任务状态、工作项依赖、派发资格、资源、业务验收。UI SDK 提供会话组件、Composer、Store 和 SSE 客户端，不包含 Task/Board 状态机。

必须区分两种“多 Agent”：

1. 开发本功能的多个 Agent：独立 worktree、明确文件归属、契约与 fake 先行，由集成者合并，详见任务板。
2. 产品里的多个 Agent：协调员规划 WorkItem，成员并行执行，协调员验收成员结果，owner 验收整个 Task。成员不是开发时的 Codex 子 Agent。

首批目标：先把单协调员 Task 从创建、启动、后台执行到人工验收跑通；随后叠加成员并发。七列看板的业务模型从第一批开始存在。跨用户共享执行、任意嵌套任务、自动合并代码、自动未知状态重试、通用 Workflow 编辑器不纳入本轮。

## 2. 当前基线带来的变化

| 领域 | 本轮处理 |
|---|---|
| AgentCall 持久化、自动投递、恢复扫描 | 复用已实现的 Core；不重建第二份 agent_calls |
| Session Turn Claim | 复用 DB 令牌租约，不另造同级会话锁；租约过期不能证明旧 Runtime 已停止 |
| UI SDK | 复用已导出的 Transcript、Composer、Question、Waiting、Store、SSE；Host 负责认证、缓存、草稿与 Session 业务 API |
| Managed Execution | 当前没有完整目标实现；补齐按 turn 定位的执行事实、幂等、fence、定向中断后再开放自动任务派发 |
| Teamwork Preview | 替换其会话推导状态、前端上下文注入和创建即 provision AFS 的路径 |
| 数据库编号 | 本地已用到 148_agent_calls.sql，旧方案的 142～146 不可复用；G0 重新预留编号 |

复用已有代码不代表复用其全部语义：AgentCall 的 ended 只表示调用结束；pending_agent_calls=0 不代表业务成功。现有结果投递仍有“父轮次已启动、ACK 未落库”的重复窗口，不能用它证明 Task 执行恰好一次。

## 3. Symphony 风格的产品界面

已读取本地 Symphony 的 SPEC.md 与 elixir/lib/symphony_elixir_web/live/dashboard_live.ex。其界面有运行/重试/阻塞、总 tokens、运行时长、最新事件及详细 JSON。它不是现成七列 Kanban；QAP 将这些观测信息放入用户要求的逐状态看板。

### 3.1 总览

顶部显示：当前筛选下任务总数、执行中 Run 数、等待输入数、重试队列数、待验收数、最后同步时间；另列 worker 健康与连接状态。任务数和 Run 数分开，不能混用。

固定列：

| 待规划 | 待执行 | 进行中 | 阻塞 | 待验收 | 已完成 | 已取消 |
|---|---|---|---|---|---|---|
| backlog | ready | in_progress | blocked | in_review | done | cancelled |
| 编辑目标与验收项 | 等资源或可用槽位 | 有执行或等待成员 | 展示明确原因与处理入口 | owner 审核交付 | 已人工验收 | 已确认停止 |

每列独立、空列保留；宽度约 260px，视口不足时横向滚动，不把状态合并到一个列。已完成/已取消默认加载最近记录，按列分页。列头计数取服务端筛选后的总数，不用当前页卡片数。

卡片：编号、标题、优先级、协调员、当前执行成员、已验收必需工作项 n/m、最新业务进展、最后活动时间。附加 badge 展示 waiting_input、retry_due、cancelling、unknown、suspected_stall，不能把这些 badge 当成新的 Task 状态。

用户可以筛选 owner 范围内的协调员、成员、优先级和文本（标签筛选不纳入首批）。拖拽只发送 allowed_commands 中的命令：待规划→待执行触发 start；待验收→已完成触发 accept；拖到已取消需确认 cancel。运行中不能直接拖到已完成。提供键盘/菜单等价操作；409 后撤销乐观更新并刷新。

### 3.2 任务详情

点击卡片打开右侧约 600px 详情栏；可展开为完整页。taskId、workItemId、runId、tab 进入导航参数，刷新可恢复。页面包括：

- Overview：目标、验收条件、当前进展、阻塞原因、下一步动作、owner 决策。
- WorkItems：成员、依赖、ready/running/submitted/blocked/done/cancelled、每次提交与返工。第二阶段启用。
- Runs：attempt、执行状态、运行时长、重试时间、错误、执行身份、Session 链接。
- Sessions：协调员与成员会话树；仅打开此页签时订阅对应 token 流，复用 SDK，原生问题回答原 Session。
- Artifacts：交付文件、所属 Run、checksum、预览/下载、验收结果。
- Activity：持久化业务事件，展示谁在何时发起什么命令，包含人工解除 unknown/资源 uncertain 的证据。

### 3.3 进展展示规则

同时显示三种事实，禁止折成一个“AI 百分比”：

- 业务进展：必需 WorkItem 已验收数/总数、待验收数、未满足依赖数；规划未冻结时显示“规划中”，分母修改留事件。
- 执行进展：正在运行的 Agent、attempt、持续时间、最后事件、重试倒计时。
- 交付进展：已提交验收项、证据、owner 是否已接受。

例如“必需工作项 2/5 已验收；1 项待协调员验收；2 个 Agent 执行中”是可验证进展。Run succeeded、token 数、聊天里说“完成”均不能让 Task 自动 done。缺少 usage 时显示“未提供”，不估算费用。

数据同步：先建立业务 SSE，再取快照；事件仅触发缓存失效。断线显示旧快照时间，重连重新拉取；Activity 用游标补拉。snapshot 含 serverTime/version，避免客户端时钟成为状态依据。看板未打开时任务仍由后端推进。

## 4. 架构与成员交互

~~~mermaid
flowchart TD
  UI[Teamwork Plugin 看板/详情] --> API[领域 Command / Query API]
  API --> DB[(Task / WorkItem / Run / Event / Resource)]
  DB --> QUEUE[事务内入队 + 周期补扫]
  QUEUE --> REC[Teamwork reconcile]
  REC --> EXEC[Core Managed Execution]
  EXEC --> TURN[现有 executeChat / Session Claim / admission]
  TURN --> RT[Runtime 执行]
  RT --> FACT[Core 持久执行事实]
  FACT --> REC
  SDK[公共 UI SDK] --> UI
  CALL[普通 Chat call_agent] --> DELIVERY[现有 Core AgentCall 投递]
  DELIVERY --> TURN
~~~

Task → WorkItem（成员阶段）→ Run（一次 turn）→ ManagedExecution → Session → Runtime。Run 与 execution 一一绑定；Session 可被多轮续跑复用，但执行未知后换 Session。协调员 Run 的 work_item_id 为空。

典型流程：owner 创建目标→start→协调员生成结构化工作项→本轮结束释放槽位→reconcile 检查依赖/资源/并行上限→成员运行→成员 report(result,run_ref)→WorkItem submitted→协调员汇总并 accept_item/rework→全部必需项完成→submit_review→seal/probe/校验→in_review→owner accept→done。

协调员不通过长时间轮询等待成员。它结束本轮后，由事件和补扫唤醒；多个成员同一批完成合并成一次协调员输入。成员等待用户输入时，人从详情回答原 Session；协调员不会假装已经得到结果。成员不能擅自新增成员或改依赖。

## 5. 避免两个自动推进器竞争

普通 Chat 的 call_agent 继续由 Core AgentCall 投递。Teamwork 的成员派发只走 plan_items/report/accept_item 与 Run reconcile，不调用普通 call_agent 作为隐藏的第二条派发路径。

Core 为新建托管 Session 保存通用 turn_owner=orchestrator 与 owner_ref（不含 Task/Board 语义），并提供服务端所有权校验。托管 Session 创建和绑定必须在任何可执行 turn 之前持久化，不能等首个 SSE 事件后才设置。

所有执行入口统一检查此标记：普通 Web/API chat、MCP call_agent、AgentCall delivery、pending_message drain、scheduler/connector 直接启动都不能绕过。该 Session 的新 turn 必须携带经服务端验证的 execution 身份；人工补充走 Teamwork inputs，原生问题回答只继续原 turn。UI 只读限制不是安全边界。

Teamwork scope 不注册通用 call_agent/get_agent_result；即便手工直接调用，Core 也拒绝托管 Session 的普通子调用。这样 Teamwork 不接管普通 AgentCall 的租约/投递实现，Core 也不依赖 Plugin 的任务表。首版托管 Session 不产生 AgentCall 行；违规行视为隔离错误，不静默自动续跑。

这一改动需要跨 Core、MCP 和 Session API 集成测试。它是 G1 前置，不能仅通过模板提示“不要调用”实现。

## 6. 安全与恢复基线

1. 先锁 Task 并创建 queued Run、提交事务，再派发；唯一约束防止重复活跃 Run。网络调用不持有数据库事务。
2. ManagedExecution 持久 dispatch_key、runtime_instance_id、send_state、last_seq。发送与取消用条件写竞争；失败方只读，终态不可回退。
3. runtime 按 dispatch_key 去重并支持 lookup/fence/目标实例检查。404、失联、租约超时都不等于“从未执行”；无法证明时 unknown，占用活动约束并等待人工处理。
4. 定向 interrupt 只能作用于目标执行。隔离失败不能通过 capability 降级掩盖；不具备安全定向中断的 runtime 不开放托管派发。
5. Run 的执行字段只有投影函数可写，按 seq 单调。业务完成由验收产生，终态业务后果与 outcome_applied_at 同事务落库。
6. 仅确定未发送的暂时失败可有限自动重试（10/30/120 秒）；执行未知及有副作用的不明失败必须人工决策。stall 先 probe，不自动杀死重跑。
7. AFS create 在 start 后执行，失败保留 Task/Resource。挂载修改必须租约+op_id；超时进入 uncertain，不能凭租约过期或 fuse 重启重发。仅服务端过期操作拒绝证明或人工明确证据可解除。
8. submit_review 必须等执行停止、资源可确认只读、产物 digest 固定后进入 in_review；accept 再 probe/digest，失败回 blocked。in_review 期间周期探测写权限漂移。
9. Task owner 范围内授权先于幂等重放；首版同 owner、同 AFS 环境。人工 resolve 属 owner/admin，记录证据及 actor。
10. 后台 lifecycle=active/draining/disabled 是唯一业务执行开关。disabled 拒绝新执行；draining 允许已授权任务收尾。UI bundle 下线不能绕过在途任务检查。

本轮采用单活 CP 作为新托管执行发布前提；已有 DB Session 租约不等于完整多 CP admission/stream 路由安全。多 scheduler 可投递重复 job，由幂等收敛。多活 CP 是独立后续设计。

## 7. 分层交付与切换

G0：固定当前 main、预留未占用 SQL 编号、冻结编译可用契约和共享 fake。
G1：Core 执行身份与所有入口隔离完成；四种 runtime 契约测试及普通 Chat/AgentCall 回归通过。
G2-D：I1a/Q1 以真实 PG/队列 + FakeExecution/FakeAfs 跑通单协调员领域链，不等待真实 runtime。
G2-E：I1b 接入真实 Core/runtime、MCP scope 与 Plugin guard 并验收；G2 = G2-D + G2-E。两项都通过才能进入生产切换。
G3：I1c/Q2 的七列看板与详情使用 G2-D 的真实测试 API、可上传 Plugin bundle，关闭浏览器后任务继续、刷新恢复。
G4：切换候选 PR 在预发通过生命周期、真实 runtime/AFS 与回滚演练后再合并，删除旧路由和内置 UI。没有两套路由同时接收写入。
G5：成员工作项、依赖与并发完整通过后发布；不能将仅单协调员版本宣传为已完成成员并发。

不构造旧 Preview 自动状态推导或兼容 API。切换前 owner 确认旧任务停止，导出历史并记录数据处置；旧会话和产物不自动删除。新任务在新业务模型中创建，不把历史聊天猜测为已完成工作项。

当前仅授权 T1 修复包串行推进，其余等待。T2/T3 编码已在基线，T4 只有缺口证据；T2 提交期间的中断竞态须另行授权原 owner 修复。具体交付以提交与验收证据为准。


- [3.2.5 GPT 编码与 Claude 验证分工及任务审计](11-coding-validation-ownership.md)
