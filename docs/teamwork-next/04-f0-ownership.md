# F0 基线、冻结边界与路径归属

> 当前有效版本：**3.2.5-draft（2026-10-31）**。GPT 仅编写产品代码与修复；Claude 负责测试设计、测试代码及全部验证执行。详见 [11 分工与任务审计](11-coding-validation-ownership.md) 和 [07 派发规则](07-serial-coding-tasks.md)。下方旧版本执行状态为历史背景；旧验证要求是 Claude 验收要求，不是 GPT 编码门槛。当前仅 T2 修复运行，随后恢复 T4；不以测试通过解锁编码，不降低发布门禁。

## 3.2.4-draft 本次路径例外及后续归属

本次 T1 可修改 `plugins/teamwork/server/{commands,state-machine,authz}.ts`，新增 `server/agent-commands.ts`；修改公共 `server/ports.ts`、`contracts/{tools,operations}.ts` 及直接依赖测试；新增 `test/commands/agent*`，更新 `test/commands/run-pg.mjs` 和 `test/context-tools/contract-gap.test.ts`。文档只改 README、02/03/04/06/07，新增 10 和 `reports/T1-agent-submission-handoff.md`。历史报告与 08/09 保留。

后续 T4 独占 `plugins/teamwork/server/{context,templates,tools,scope-resolver}.ts`、`templates/**`、`test/context-tools/**`：实现 InitialContextBuilder、认证 ContextBuilder 及 register_artifact 工具包装，消费 T1 AgentCommands，不私增身份绕过。T5/I1a 负责 buildInput 装配。具体 API/事务边界见 [10](10-agent-submission-amendment.md)。

本次不得修改 T2/T3/D1/Core MCP wire/migrations。已复现 T2 误中断提交 turn；所需 `server/run-lifecycle/index.ts` 及该目录测试改动必须由 INT 另行授权原 T2。A0/A1 路径和产品实现责任仍按 09，不合并成环境准备事项。

> 2026-10-31 当前修订：**3.2.4-draft**，Agent 提交、产物登记及初始上下文边界见 [10](10-agent-submission-amendment.md)。基线 9e132e2 已含 T2/T3 编码；T4 缺口证据 b3ba186 已纳入。本次仅 T1 修复运行；已复现 T2 在提交验收后误中断当前 turn 的跨包阻断，修复闭环仍 incomplete。INT 处理后再恢复原 T4，禁止自动推进 T5；统一验收与发布门禁不变。

核对日期：2026-10-25。F0 基线为启动时本地 `origin/main` 与本 worktree HEAD：`3a0540eb35614ed4e2951a524052753a4dff15fc`。未 fetch，不声称远端最新；另一本地 `main` 当前为 `0758e7e42782da045b3c59e1a7cdeb915e4a6224`，不能将两个引用混写。当前基线最高迁移为 `148_agent_calls.sql`，本地 main 最高为 147。原 checkout `C:/workspace/agent-platform` 只读，四份方案复制到本 worktree。

## 迁移预留

| 文件（control-plane/migrations/ 下） | Owner | 用途 |
|---|---|---|
| 149_managed_executions.sql | P1 | 执行事实、dispatch key、通用 Session ownership |
| 150_teamwork_domain.sql | D1 | teamwork_v3_* 全部领域基础表（含 WorkItem）与约束 |
| 151_teamwork_cutover.sql | X | 已授权历史数据处置及 Preview 切换；禁止猜测回填 |
| 152_teamwork_members.sql | M1 | 成员阶段确实需要的新增约束；无变更则不创建空 SQL |

F0 只保留编号，不添加会自动执行的空迁移。INT 合入各迁移前再次核对集成分支占用，冲突时先统一更新本表及所有依赖 WP，不覆盖旧文件。

## 路径锁

以下路径均相对仓库根。`/**` 仅授权该专属子树内文件，不授权上级入口；列出的单文件只允许同名 `.test.ts(x)` 测试。多 owner 项严格按箭头顺序接力，不能并发编辑。原 03 文件的依赖仍有效。

| WP | 精确文件/封闭子树 |
|---|---|
| F0 | internal/types/{managed-execution,managed-session}.ts、internal/types/package.json；plugins/teamwork/contracts/**、server/ports.ts；plugins/teamwork/{package.json,package-lock.json,tsconfig.json,tsconfig.build.json,biome.json,vitest.config.ts}、scripts/**、test/foundation/**；四份方案及本记录/05-f0-report.md；根 package.json 与 control-plane/web/scheduler package.json 的 check:teamwork 脚本；空入口与 .gitkeep |
| F1 | plugins/teamwork/test/{fakes,contracts,mocks}/** |
| F2 | control-plane/test/managed-runtime/** |
| P1 | control-plane/src/services/execution/**；149_managed_executions.sql |
| R0 | docs/teamwork-next/runtime-mount-probe.md、internal/types/mount-probe.ts、plugins/teamwork/test/foundation/mount-probe.test.ts、docs/teamwork-next/reports/R0-coding-handoff.md（NEW）；internal/types/package.json 仅新增 ./mount-probe 公共子路径导出（MODIFY）；本行由 INT 明确补充 |
| R1 | agents/claude-code/**；开工依赖 F0/R0，不再拥有 probe schema |
| R2 | internal/acp-adapter/**；agents/{codex,goose}/** |
| R3 | internal/dsh-adapter/**；agents/dsh/** |
| D1 | plugins/teamwork/server/db/**；150_teamwork_domain.sql |
| T1 | plugins/teamwork/server/{state-machine,commands,routes,authz}.ts；plugins/teamwork/test/commands/**（NEW，现有默认 Vitest 可发现）；docs/teamwork-next/reports/T1-coding-handoff.md |
| T2 | plugins/teamwork/server/run-lifecycle/** |
| T3 | plugins/teamwork/server/resources/**（member.ts 留给 M2） |
| T4 | plugins/teamwork/server/{context,templates,tools,scope-resolver}.ts；plugins/teamwork/templates/** |
| T5 | plugins/teamwork/server/reconcile/**（members.ts 留给 M2）；plugins/teamwork/worker/{reconcile,sweep}.ts；plugins/teamwork/server/internal-routes.ts |
| T6 | plugins/teamwork/server/{lifecycle,capabilities,protocol,plugin-guard,plugin-commands}.ts；plugins/teamwork/plugin.json |
| U1 | web/src/plugins/{types,registry}.ts；web/src/lib/{host,plugin-loader,plugin-lazy-registry}.ts；web/src/lib/session-view/**；web/src/hooks/useFleetApps.ts；control-plane/src/routes/plugins.ts；control-plane/src/services/db/plugins.ts；control-plane/src/services/plugin-guard-registry.ts 及同名测试（NEW） |
| U2 | plugins/teamwork/web/board/**；plugins/teamwork/web/{api,query}.ts |
| U3 | plugins/teamwork/web/detail/**（work-items/** 留给 M3）；plugins/teamwork/web/{sse,capabilities}.ts |
| I1a | plugins/teamwork/server/index.ts、plugins/teamwork/worker/register.ts（MODIFY F0 空入口）；control-plane/test/teamwork/app.ts（NEW） |
| I1b | control-plane/src/teamwork-assembly.ts、control-plane/test/teamwork/real-app.ts、control-plane/test/teamwork/execution/**（NEW） |
| I1c | plugins/teamwork/web/index.ts（MODIFY F0 空入口）、plugins/teamwork/web/build.mjs（NEW） |
| Q1 | control-plane/test/teamwork/{domain,property}/** |
| Q2 | web/e2e/teamwork/**；control-plane/test/teamwork/ui/** |
| Q3 | control-plane/e2e/teamwork/lifecycle/**；docs/teamwork-next/reports/** |
| M1 | plugins/teamwork/server/db/work-items.ts（D1→M1）；plugins/teamwork/server/tools-members.ts；152_teamwork_members.sql |
| M2 | plugins/teamwork/server/reconcile/members.ts；plugins/teamwork/server/resources/member.ts |
| M3 | plugins/teamwork/web/detail/work-items/** |
| I2 | plugins/teamwork/server/index.ts、plugins/teamwork/web/index.ts（I1a/I1c→X→I2）；control-plane/test/teamwork/members/** |

### P2 入口集中锁

前缀均为 `control-plane/src/`：

- services/chat/{executeChat,dispatchChatTurn,session-turn,agent-call-delivery,turn-gate,request}.ts
- lib/{sse,sse-aggregate,session-recovery}.ts
- mcp/{server,tools,scope-registry}.ts；mcp/tools/agent.ts
- services/db/sessions.ts
- routes/workspaces/{chat,agent-requests,sessions,lifecycle,_shared}.ts
- routes/{system-workspaces,proxy}.ts

`system-workspaces.ts` 的直接 runtime /chat 及 proxy 的 respond/reconnect/hooks 均需审计；停止、删除、重启不能误伤后续 turn。若实现需要改 scheduler/connector 入口，先由 INT 在该工作包开工前追加明确路径，不能私自扩张。

### X 切换/旧入口清理锁

- control-plane/src/{index,app}.ts；scheduler/src/index.ts
- control-plane/src/routes/teamwork.ts；control-plane/src/services/{teamwork,workspace-transfer,workspace-transfer-plan}.ts；control-plane/src/services/db/teamwork.ts
- control-plane/src/routes/workspace/config.ts
- control-plane/src/mcp/{server,tools}.ts；control-plane/src/mcp/tools/agent.ts（P2→X）
- control-plane/src/services/chat/{executeChat,dispatchChatTurn,turn-gate}.ts；control-plane/src/lib/sse.ts；control-plane/src/routes/workspaces/chat.ts（P2→X）
- internal/types/api.ts（删除 Preview API 定义；禁止把新领域模型塞入公共 Core）
- web/src/components/teamwork/{TeamworkSection,TeamworkTimeline}.tsx（删除）
- web/src/components/{CommandPalette.tsx,shell/apps/wsApps.tsx}
- web/src/components/workspace/{WorkspaceFilesPanel,WorkspaceChatPanel}.tsx；web/src/components/workspace/transfer/TransferPlanView.tsx
- web/src/stores/AgentSessionContext.tsx；web/src/lib/{session-source.ts,api/client.ts}；web/src/hooks/useFleetApps.ts（U1→X）
- web/src/locales/{zh-CN,en-US}.json
- plugins/teamwork/server/index.ts、worker/register.ts、web/index.ts（I1a/I1c→X）
- control-plane/migrations/151_teamwork_cutover.sql；docs/teamwork-next/cutover.md

此清单覆盖基线中搜索到的 Preview 生产引用。X 验收仍须全仓搜索旧路由/状态推导残留，新增命中先更新所有权记录。不能提前删普通聊天功能；不能保留 Preview 写入旁路。

## 契约澄清

1. `unknown` 属活动占位，人工 resolution 的终态仅 succeeded/failed/interrupted。确定未发送由 failure.definitely_not_sent 表达，不增加第四种终态。
2. D1 首次建立 WorkItem 表和基础 CRUD；M1 之后接管 work-items.ts 实现成员依赖/工具业务，不重写冻结 schema。阶段一不注册成员功能。
3. Tx 直接提取 PoolClient.query 与 pg-boss SendOptions.db。库本身的 values/rows 使用宽类型，但连接不允许 unknown/any。编译样例展示同一个 client 的 query 与 executeSql，真正原子性由 D1 的 PG 测试证明。
4. F0 的 SessionView 是 React ComponentType，Host 供应，只读 transcript 与原 turn 问题响应分开；不允许普通 Composer 启动新 turn。
5. API body 使用 snake_case，快照元数据沿方案采用 serverTime/snapshotVersion；Event ID 使用十进制字符串避免 JS bigint 精度损失。
6. 原方案 README 的“本次只交付方案”与 03 的“尚未启动”保留为来源快照；本次实施进度以 05-f0-report.md 为准。README 中“G0 预留编号”明确由 F0 完成，G0 还需要 F1/F2。
7. F0 只交付类型/schema/检查，没有可调用的假业务入口。目录占位不构成 F1 或其它 WP 实现。
8. F0 另拥有 control-plane/vitest.config.ts 的 managed-runtime 测试发现配置；其它 CP 测试行为不变。该配置随后仅由 INT 处理公共变更。

## 3.1 差异归属（2026-10-26）

本节与新版 03 的依赖表优先于上方保留的旧基线说明。方案来源为原目录未提交的 3.1-draft 文件，plan_commit 尚未由 INT 提供，不虚构 SHA。F0 在自己的提交中保存来源快照，不代表原目录或集成分支已提交该方案。

- NEW：internal/types/plugin-extensions.ts；PluginGuard/PluginGuardRegistry/McpScopeRegistry 只定义接口，U1/P2 分别实现；F1 提供两个 registry fake。
- MODIFY：control-plane/Dockerfile、scheduler/Dockerfile；control-plane/tsconfig.json、scheduler/tsconfig.json、web/tsconfig.json、web/vite.config.ts；scheduler/package.json 和 scheduler/package-lock.json（添加运行时 zod）。
- MODIFY：根 package.json（逐包检查入口）、control-plane/package.json、web/package.json（检查入口）、internal/types/package.json（公共子路径导出）。这些修改不改变依赖，原有对应 lockfile 不需刷新；根 package-lock.json 已存在，但不是子包依赖管理器。
- NEW：plugins/teamwork/package.json、package-lock.json、tsconfig.json、tsconfig.build.json、vitest.config.ts、biome.json、scripts/**；插件构建产物忽略，不引入 npm workspace。
- NEW：control-plane/src/mcp/scope-registry.ts（P2）；MODIFY：control-plane/src/mcp/server.ts、tools.ts。旧 Preview 注册仅 X 删除。
- NEW：所有专属新子树内的实现文件（plugins/teamwork/server 下各业务模块、web/board、web/detail、test/fakes/contracts/mocks、control-plane/test/managed-runtime、control-plane/src/services/execution）。F0 占位 index 随 I1a/I1c MODIFY，不能以占位存在为已实现。
- MODIFY：上述 P2/U1/X 清单中的既有文件；DELETE：X 的 web/src/components/teamwork/TeamworkSection.tsx、TeamworkTimeline.tsx、control-plane/src/routes/teamwork.ts、services/teamwork.ts、services/db/teamwork.ts；其它 X 文件只移除旧路径相关代码，不能整文件删除。
- NEW：149/150/151/152 预留 SQL；M1 无新增约束时不创建 152。
- X MODIFY：control-plane/src/teamwork-assembly.ts（I1b→X），复用同一个 registerTeamwork；server/index.ts/worker/register.ts 由 I1a→X，web/index.ts 由 I1c→X。

R1/R2 开工依赖增加 R0；T3 改为 D1/F1/R0。I1a→Q1 完成 G2-D；I1b 依赖 I1a/Q1/P2/U1，完成 G2-E；I1c 依赖 I1a/U1/U2/U3；Q2 依赖 Q1/I1c；X 依赖 Q2/I1b。G2-D 与 G2-E 均是发布前置。当前只允许 F0 active，后续按 03 的串行顺序由 INT 派发。

镜像目录：CP backend 的 /app 对应 control-plane，插件 /plugins/teamwork、公共类型 /internal/types；CP frontend /app/web、插件 /app/plugins/teamwork；scheduler /app/scheduler、插件 /app/plugins/teamwork。builder 安装插件锁定依赖；最终镜像只保留 bundle，外部 zod 由各消费包生产依赖提供，Dockerfile 在最终阶段运行 schema 加载 smoke。Web 使用 Host 的 React/SDK；插件当前仅引用 React 类型、不安装第二份 React，I1c 的 IIFE 必须将 Host React/SDK 外置，沿用 Web dedupe。

Docker 不可用时镜像构建与最终镜像 smoke 必须保持待验收，不能以本地 smoke 或类型检查标绿。

## 3.2 修订归属（2026-10-26）

本文件合并自 F0 已提交的 a3a7ae1 文档，以上日期/基线是历史事实；现行依赖以 03 为准。F0 新增 control-plane/vitest.teamwork.config.ts、test/teamwork/setup.ts、test/teamwork/db-harness.ts、test/teamwork/harness.test.ts、test/teamwork/README.md，修改 control-plane/package.json 添加 test:teamwork。F0 仅交付隔离库/多连接/队列回滚基础设施 smoke，不实现 Q1 业务验收。INT 此后维护公共配置；I1a/I1b/Q1/Q2/I2 不重写 harness。U1 新建 services/plugin-guard-registry.ts，Host 路由与 I1b 必须消费同一注入实例。Q3 及 I2 真实部署用例仍在 e2e/teamwork 下；本地装配放 test/teamwork。

插件 @types/pg 固定为 8.20.0，由 F0 更新插件 package.json/lockfile 并重跑 Tx 与消费者检查；此处是待实施要求，不表示已经更新依赖。05 保留原 3.1 验收记录，新检查需追加新证据，不覆盖历史测试结果。

## 3.2.1 迁移边界补充

F0 新增（NEW）control-plane/src/services/db/migrations.ts、migrations.test.ts；修改（MODIFY）control-plane/src/services/db/pool.ts，按 02 §12 提取无全局连接副作用的 runMigrations，生产 initDb 保留入口与迁移语义。test/teamwork/README.md 需列 CREATEDB 与 CREATE EXTENSION pgcrypto 等实际权限。03 的 F0 完成标准包含真实 PG harness smoke；只添加命令不能算通过。

## 3.2.3-draft 单一契约修复路径例外

仅本次 F0 owner 可修改 08 逐项列出的公共 managed-execution、F1 FakeExecution/共享契约/直接消费者测试、消费编译 fixture，以及 T2 contract-gap.test.ts。此授权不移交 F1/T1/T2 的长期归属，不扩张至 P1 真 Core 或 T2 六方法。恢复派发须引用本修复已集成 head 与 08；真实持久化、Session claim、并发 fence 的验收仍归 P1。

## 3.2.3-draft 新增真实 AFS 产品工作包

| 包 / owner | 精确允许路径与交付 | 依赖 | 串行位置与完成标准 |
|---|---|---|---|
| A0 / 外部 AFS 维护者（INT 负责获取源码与派发） | 独立 AFS controller/FUSE 仓库的持久 tombstone/最终应用 fence/不可变 snapshot 与受认证证据读取实现；本仓只交付 `docs/teamwork-next/reports/A0-coding-handoff.md`，不得假称本仓有外部源码。外部仓库/源文件路径目前未知，INT 获得后必须在派发前登记精确路径；未登记则 A0 blocked | 09；外部源码、存储引擎与发布权限 | Q2 后、A1 前。提供固定源码 commit、协议与镜像 digest、重启/迟到/恢复权限/旧句柄与所有写别名测试；不是仅部署现有镜像 |
| A1 / 平台 AFS adapter owner（独立单一 coding 包） | NEW `control-plane/src/services/teamwork-afs/{index,evidence,artifacts,transport}.ts` 及同名 `.test.ts`；MODIFY `control-plane/proto/afs.proto`、`env-runner-k8s/proto/afs.proto`、`env-runner-k8s/src/afs-control.ts`；NEW `env-runner-k8s/src/afs-evidence-control.ts` 及 `.test.ts`；MODIFY `control-plane/src/teamwork-assembly.ts`（I1b 后）、`control-plane/test/teamwork/real-app.ts`；NEW `control-plane/test/teamwork/afs/**`、`docs/teamwork-next/reports/A1-coding-handoff.md` | 09、A0 已实现协议及镜像、T3、R1/R2/R3、I1b、Q2 | A0 后、X 候选前。完整实现 AfsPort 托管 mutation/只读失效验证/快照 fresh 文件校验及内置/BYOI 路由；受认证传输、持久绑定关联与错误 fail-closed；共享契约及专属测试通过。不能留下 always-unknown 占位当完成 |

本表同时是 NEW/MODIFY 归属清单。A0 外部源码路径未知是明确阻断，当前修复不伪造路径、不实现外部服务。A1 不得把既有无 op_id 的 legacy Mount 当托管写入 fallback。X 继承 A1 装配，须另在既有发布授权内钉住通过验收的 A0 镜像及凭据供应；Q3 只验证，不能补 A0/A1 产品代码。最终顺序 Q2→A0→A1→X 候选→Q3/G4→获授权后切换；缺任一实现不得发布。旧表的 X/Q3 依赖在此加严，I1b 的假 AFS 阶段不代表 A1 完成。

