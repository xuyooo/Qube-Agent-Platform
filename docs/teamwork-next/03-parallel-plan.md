# 多 Agent 并行开发任务板

> 当前有效版本：**3.2.5-draft（2026-10-31）**。GPT 仅编写产品代码与修复；Claude 负责测试设计、测试代码及全部验证执行。详见 [11 分工与任务审计](11-coding-validation-ownership.md) 和 [07 派发规则](07-serial-coding-tasks.md)。下方旧版本执行状态为历史背景；旧验证要求是 Claude 验收要求，不是 GPT 编码门槛。当前仅 T2 修复运行，随后恢复 T4；不以测试通过解锁编码，不降低发布门禁。

## 3.2.4-draft 当前任务衔接

T1 本次交付 AgentCommands、登记 schema/事务实现、初始上下文 port 和修复回归，详见 [10](10-agent-submission-amendment.md)。T4 仍 incomplete，不将 T1 领域 API 等同于已注册 MCP 工具。INT 须先审查并串行授权 T2 处理 submit_review 与 dispatch ACK 竞态，再恢复原 T4 的 context/templates/tools/scope-resolver；T4 完整交接后才可决定 T5。A0/A1 仍是必需的缺失产品实现。后续角色表是归属说明，不是本次启动许可。

> 2026-10-31 当前修订：**3.2.4-draft**，Agent 提交、产物登记及初始上下文边界见 [10](10-agent-submission-amendment.md)。基线 9e132e2 已含 T2/T3 编码；T4 缺口证据 b3ba186 已纳入。本次仅 T1 修复运行；已复现 T2 在提交验收后误中断当前 turn 的跨包阻断，修复闭环仍 incomplete。INT 处理后再恢复原 T4，禁止自动推进 T5；统一验收与发布门禁不变。

版本：3.2.4-draft · 日期：2026-10-31。当前仅 T1 修复获准继续，其他 task 等待。INT 须先处理 10 中 T2 跨包阻断，再恢复原 T4；波次不是自动唤醒授权。任务衔接见 [版本与接手规则](06-plan-handoff.md)。

## 1. 派发规则

用户最新调度调整：当前先串行编码、后由 Claude 统一环境验收。编码开工按 07 文末“当前调度覆盖规则”的 coding_status 与已集成代码放行；下述 done 要求继续适用于最终验收/发布，不再阻塞缺环境下的后续编码。已知代码错误及未实现依赖仍阻断。

唯一顺序来源是本文件依赖表。开工依赖必须已合入集成分支，且验收状态为 done（完成标准及适用门禁已有证据并经 review 确认）；候选提交已合入但仍为 in_review/blocked 时，不满足开工条件。合入依赖可并行开发，但依赖验收完成前不能合入。G0～G5 是验收节点，不额外规定线性合并顺序。

每个 WP 使用独立 worktree/分支 codex/teamwork-<id>，不要切换其他对话正在使用的 checkout。INT 固定一个当前 main 基线，并创建集成分支 codex/teamwork-integration。所有工作包 PR 指向集成分支；普通可独立部署的 Core/SDK 扩展通过门禁后可分批合入 main，Teamwork 生产切换单独走候选发布。

只有 INT 合并。共享文件一次只有一个 owner；文件锁从 WP 开工保持到合并，依赖重叠不能同时编辑。允许路径中的“及同目录测试”不授权修改上级注册入口。F0 生成精确路径清单，后续不得使用“其它相关文件”扩张范围。

完成=代码+适用检查+测试证据+review；开发完成、合并、环境验收、发布分别记录。不使用模糊百分比。测试只能依赖已可用实现/fake，不能把未来闸门当当前 WP 完成条件。

## 2. 工作包

下表目标路径为新方案预定位置。真实入口映射在 F0 锁定；SQL 精确路径见 02-contracts §9；现有已占用 SQL 不改名、不覆盖。表中所有测试、类型、lint、构建和门禁标准均由 Claude 实施；产品路径归 GPT，验证专用路径归 Claude，详见 11。

| WP / Owner | 交付及允许修改路径 | 开工依赖 | 合入依赖 | Claude 最终验收标准（不是 GPT 编码门槛） |
|---|---|---|---|---|
| F0 / INT+契约 | 固定 main、冲突清单、SQL 编号；internal/types/{managed-execution,managed-session}.ts；plugins/teamwork/{contracts/**,server/ports.ts,package.json,tsconfig.json,测试/构建配置}；所有空目录/index；02-contracts §11 的独立 PG 测试配置/harness；§9 列出的 Dockerfile、逐包构建配置和 lockfile；新增 internal/types/plugin-extensions.ts 冻结 PluginGuardRegistry/McpScopeRegistry；本文基线记录 | 无 | 无 | 所有公开类型包括 Tx、TeamworkClient 完整可编译；CP/Web/scheduler 消费空包构建通过；镜像构建及生产依赖加载检查通过；test:teamwork harness smoke 通过（真实 PG）；测试命令可执行；导入禁区检查 |
| F1 / QA-fake | plugins/teamwork/test/{fakes,contracts,mocks}/**，全部共享 fake、FakeTeamworkClient 与 API mock | F0 | 无 | 全部 port 实现、自测故障开关与事务回滚；不依赖业务实现 |
| F2 / QA-runtime | control-plane/test/managed-runtime/**，共享 HTTP 契约 runner、E/O 测试工具 | F0 | F1 | 对 FakeRuntime 全绿；测试四种 runtime 的启动参数明确 |
| P1 / Core | control-plane/src/services/execution/**，新执行 repo/adapter/facts/projection；control-plane/migrations/149_managed_executions.sql | F0 | F1、F2 | 持久 prepare/输入指纹/Session 身份与运行 claim、dispatch 与 interrupt 原子 fence；对 fake 完成 E 核心测试；未接入生产入口，无运行时 NotImplemented 暴露 |
| R0 / Probe契约 | docs/teamwork-next/runtime-mount-probe.md；新增 internal/types/mount-probe.ts 及 schema 测试 | F0 | 无 | 核对现有 AFS 接口；冻结 probe 来源、认证、请求/响应/错误 schema 和实例语义；不实现各 runtime 端点 |
| R1 / Claude | agents/claude-code/** | F0、R0 | F2 | registry/lookup/fence/412/定向 interrupt 测试通过；必要 mount 端点接入并鉴权 |
| R2 / ACP | internal/acp-adapter/**、agents/{codex,goose}/** | F0、R0 | F2 | Codex、Goose 分别通过 E runtime suite；bridge 回收不丢执行身份 |
| R3 / DSH | internal/dsh-adapter/**、agents/dsh/** | R2 | F2 | DSH E suite、cancel/下一轮交错、必要 mount 观察通过 |
| P2 / Core集成 | services/chat/{executeChat,dispatchChatTurn,session-turn,agent-call-delivery}.ts；lib/{sse,sse-aggregate,session-recovery}.ts；mcp/{server,tools}.ts（修改）、mcp/scope-registry.ts（新建）、mcp/tools/agent.ts（修改）；workspaces 启动/问题/停止入口（F0 列出精确文件）；services/db/sessions.ts；普通入口相关测试 | P1、R1、R2、R3、F1、F2 | 无 | 真实本地 runtime E+O；所有普通入口托管隔离；原 Chat/AgentCall 回归；scope registry 公共化。P2 完成前托管执行仅测试装配可用 |
| D1 / 数据 | plugins/teamwork/server/db/**、control-plane/migrations/150_teamwork_domain.sql；共享 fake 若需修正由 F1 owner 另 PR | F0 | F1 | 真实 PG 与内存 repo 共用 contract suite；partial unique、版本冲突、事务 rollback |
| T1 / 命令 | plugins/teamwork/server/{state-machine,commands,routes,authz}.ts；test/commands/** 及交接报告 | D1、F1 | 无 | D 命令子集对 fake ports +真实 PG；start/pause/cancel/retry/resolve/accept；同事务入队 |
| T2 / Run | plugins/teamwork/server/run-lifecycle/** 及测试 | D1、F1 | 无 | prepare→身份/绑定投影提交→dispatch；ACK 丢失按 ID 读取、取消恢复后 fence；单一投影、seq、终态吸收、人工 resolve 两步、outcome 幂等；不等待真实执行层 |
| T3 / 资源 | plugins/teamwork/server/resources/** 及测试 | D1、F1、R0 | 无 | FakeAfs 挂起/迟到/uncertain/证据解除/只读/digest；真实 probe 接口只在 G4 环境验收 |
| T4 / 上下文工具 | plugins/teamwork/server/{context,templates,tools,scope-resolver}.ts、templates/** 及测试 | D1、F1 | 无 | 冻结模板、run_ref 越权/迟到拒绝、普通 call_agent 不暴露；用 FakeMcp/ResourceManager |
| T5 / 编排 | plugins/teamwork/server/reconcile/**、worker/{reconcile,sweep}.ts、server/internal-routes.ts 及测试 | D1、F1 | 无 | 纯判定+事务外动作、事件/补扫、合并唤醒、safe retry、control_intent 优先；全部协作者注入 fake |
| T6 / 生命周期 | plugins/teamwork/server/{lifecycle,capabilities,protocol,plugin-guard,plugin-commands}.ts、plugin.json 及测试 | D1、F1 | 无 | active/draining/disabled、admin 校验、拒绝未收尾 disable；fake 级 L；仅实现 PluginGuard，不修改 routes/plugins.ts；注册由装配层完成 |
| U1 / Host | web/src/plugins/{types,registry}.ts；web/src/lib/{host,plugin-loader,plugin-lazy-registry}.ts、session-view/**；web/src/hooks/useFleetApps.ts；control-plane/src/routes/plugins.ts、services/db/plugins.ts；新增 control-plane/src/services/plugin-guard-registry.ts 及同名测试；对应测试 | F0 | 无 | fleet app 无 MCP 也能发现；SDK SessionView 独立渲染；guard 扩展点拒绝时不写 DB。保留旧入口至 X |
| U2 / Plugin看板 | plugins/teamwork/web/{board/**,api.ts,query.ts} 及测试 | U1、F1 | 无 | 实现冻结 TeamworkClient；mock 七列/优先级编辑与筛选总计/分页/命令拖拽/409/键盘，领域 client 无 Web 私有导入 |
| U3 / Plugin详情 | plugins/teamwork/web/{detail/**,sse.ts,capabilities.ts} 及测试 | U1、F1 | 无 | 注入 FakeTeamworkClient，mock 深链、六页签、Session 按需订阅、原生问题、断线恢复；不直接引用 U2 的 api.ts/query.ts |
| I1a / 领域装配 | plugins/teamwork/server/index.ts、worker/register.ts；control-plane/test/teamwork/app.ts | T1、T2、T3、T4、T5、T6、F1 | 无 | registerTeamwork(deps) 组装真实领域、PG、队列及 FakeExecution/FakeAfs/FakePluginGuardRegistry/FakeMcpScopeRegistry；不依赖 P2/U1 或真实 runtime |
| I1b / 执行接线 | 新建 control-plane/src/teamwork-assembly.ts；control-plane/test/teamwork/real-app.ts、execution/** | I1a、Q1、P2、U1 | 无 | G2-E：向同一个 registerTeamwork 注入真实 ExecutionPort、scope/guard registry；真实本地 runtime 完成单协调员执行和原问题回答；AFS fake 范围显式记录，真实 AFS 在 G4；仅装配，不在 Core 增加 Task 业务 |
| I1c / 前端装配 | plugins/teamwork/web/{index.ts,build.mjs} | I1a、U1、U2、U3 | 无 | 接通 board/detail/SSE 与真实测试 API；IIFE 可上传加载；不修改 server/index 或 CP 装配文件 |
| Q1 / 集成QA | control-plane/test/teamwork/{domain,property}/** | I1a | 无 | G2-D：真实 PG+FakeExecution/FakeAfs，D 全套与属性种子；普通 AgentCall 回归由 P2/G1 承担 |
| Q2 / UI-QA | web/e2e/teamwork/**、control-plane/test/teamwork/ui/** | Q1、I1c | 无 | G3：U 全套，真实测试 bundle+API，关闭浏览器后推进 |
| X / INT切换 | CP/scheduler 启动入口、生产装配、旧 Teamwork 删除清单、control-plane/migrations/151_teamwork_cutover.sql、运维文档；精确文件由 F0 冻结 | Q2、I1b | Q3 的 G4 报告（候选分支验证） | 先创建候选 PR，再预发；G4 通过才合并。所有旧 API/UI 路径移除，不保留旁路 |
| Q3 / 发布QA | control-plane/e2e/teamwork/lifecycle/**、docs/teamwork-next/reports/** | I1b（可先写前置测试）；切换段需 X 候选已就绪 | 无 | G4：真实 runtime/AFS、L、迁移数据处置与回滚；可按段提交测试，不要求先合并 X |
| M1 / 成员数据工具 | server/db/work-items.ts、contracts 已冻结的成员实现、server/tools-members.ts；control-plane/migrations/152_teamwork_members.sql（仅确需新增约束时） | X 已合并 | 无 | 环与跨 task 拒绝；plan_items/accept_item/rework_item 权限与 run_ref；不改冻结 schema |
| M2 / 成员编排资源 | server/reconcile/members.ts、server/resources/member.ts 及测试 | M1 | 无 | 成员 slot/依赖/同 Workspace 排队/失败阻塞/汇总唤醒，测试用 fake |
| M3 / 成员UI | web/detail/work-items/** 及测试 | X 已合并、F1 | 无 | 成员状态/依赖/结果及返工在 mock 下可操作；不修改外层装配 |
| I2 / 成员集成 | server/index.ts、web/index.ts、成员测试装配、control-plane/test/teamwork/members/**；部署场景仅 control-plane/e2e/teamwork/members/** | M2、M3 | 无 | G5：M 全套及 PT 扩展；真实同 Workspace 并发不死锁，owner 最终验收后才 done |

P2 的热点路径集中给一名 owner；不要同时再派“AgentCall 优化”修改相同文件。U1 与现有 UI SDK 功能改造也必须排他。I1a/I1b/I1c 的允许路径互不重叠；X 在三者后接管装配文件，I2 在 X 后接管。路径标记规则：目标目录整体新建；现有文件修改；Preview 删除仅由 X 执行。F0 的逐文件清单必须标 NEW/MODIFY/DELETE；不存在的 scope-registry 不得描述为现有能力。

F0 必须冻结 WorkItem 全部接口，不使用空接口留给 M1 猜测。阶段一不启用成员功能；阶段二由 I2 接线及发布，M1/M2/M3 单独合入不会对外暴露未完成入口。

## 3. 开工波次与门禁

当前调度上限为 1。只推进已获准的 F0；后续逐个确认上一个包完成、依赖提交已合入后再派发，不自动恢复并发。优先序为 F0 → F1 → F2 → R0 → D1 → T1～T6 → I1a → Q1 → P1 → R1 → R2 → R3 → P2 → U1 → I1b → U2 → U3 → I1c → Q2 → X/Q3 → M1 → M2 → M3 → I2。X/Q3 按下面候选流程执行，不能等待 X 已合并才验收。

以下是用户恢复并发后可采用的波次；每个包仍以 §2 依赖为准：

| 波次 | 可派发 | 门禁 |
|---|---|---|
| W0 | F0 | 固定契约/构建；尚不是完整 G0 |
| W1 | F1、F2、R0、P1、D1、U1；R0 后 R1/R2；各包满足合入依赖后才能合入 | F0/F1/F2 完成 G0；R2 合入后 R3，其传递依赖含 R0/F2，不再含 R1 |
| W2 | D1/F1 后 T1/T2/T4/T5/T6；T3 还需 R0；U1/F1 后 U2/U3；P1/R1/R2/R3/F1/F2 后 P2 | P2 完成 G1 |
| W3-D | T1～T6 后 I1a → Q1；无需等 P2/U1 | G2-D 领域集成 |
| W3-E | I1a/Q1/P2/U1 后 I1b | G2-E 真实执行接线；G2 = G2-D + G2-E |
| W3-U | I1a/U1/U2/U3 后 I1c；Q1/I1c 后 Q2 | G3；可先于 G2-E 完成，但不能据此发布 |
| W4 | Q2/I1b 后 X 候选 → Q3 切换段 → G4 → X 合并 | 删除 Preview；Q3 可在 I1b 后先写前置测试 |
| W5 | X 后 M1/M3；M1 后 M2；M2/M3 后 I2 | G5 成员并发 |

## 4. 接口先行与集成风险

领域链 D1→T1～T6→I1a→Q1 与执行链 P1/R0/R1/R2/R3→P2 独立推进；真实接线在 I1b 汇合，前端在 I1c 汇合。最终 X 必须同时具备 G1、完整 G2、G3；fake 验收不能绕过真实执行或 G4 的真实 AFS 验收。

F0 冻结通用 PluginGuardRegistry 与 McpScopeRegistry，F1 提供对应 fake，T6 实现 guard，U1 实现通用插件管理接入，P2 实现 MCP registry；I1a 注入 fake registry，I1b 注册真实实例。因此 T6 无需依赖 U1，也不得修改 U1 的路由文件。具体语义见 02-contracts §9。

G0 前解决跨包 import、镜像打包、Tx 队列 adapter、完整 Row 类型、Host ABI、工具输入输出、SQL 编号和 runner。契约变更需同一交付同步 schema、ports、fake 与消费者示例，依赖分支随后对齐。R0 专门冻结 mount probe 的线协议，不改变 F0 已冻结的 ResourceManager 抽象；如确需变更，先提交契约修订。

任务卡中的 fake 验收不能代替最终真实集成；Session lease、执行受理、投递 ACK、AFS uncertain 必须记录实际故障窗口。不承诺未经估算的工期。

## 5. Agent 派发模板

~~~text
你负责 WP <ID>。当前状态 planned，基线 <commit>，目标集成分支 <branch>。
方案版本 3.2.5-draft；必读 11；记录 plan_commit、contract_commit。
必读：README、02-contracts、03-parallel-plan、06-plan-handoff、F0 精确路径清单。
旧提示词与新版方案冲突时，以新版方案为准；保留正确已有实现，列出差异，不整包重做。
开工前核对：<已合入依赖与 SHA>；未满足则报告，不补写别人的模块。
唯一允许写入：<F0 冻结的精确路径清单及测试>。
只消费冻结 port/fake；不得编辑别人的注册入口或私自复制 fake。
交付：<产品实现与本地提交>；不执行验证、不新增测试任务，验证交给 Claude。
未验证项明确标记；不得把 fake 通过写成生产通过。
禁止自动部署/合并 main；PR 指向 <集成分支>。
交付说明包括代码映射、范围、schema/状态变化、测试证据、故障窗口、发布影响。
~~~

## 6. 进展记录模板

每个 WP 记录：plan_version、plan_commit、contract_commit、status(planned/ready/in_progress/blocked/in_review/done)、owner、base_sha、head_sha、开工/合入依赖、阻塞原因、PR、checks、环境验收、发布状态、updated_at。

done 仅表示本 WP 的代码验收完成；上线状态单列。产品演示中不得把本文件 planned 的工作包展示成正在真实运行的 Agent。

## 7. Claude 专用验证命令与证据（GPT 不执行）

以下命令来自当前 package.json，只是后续实施入口，本次未执行。仅 Claude 执行检查和组合回归；GPT 不运行本节命令。

| 目录 | 检查入口 |
|---|---|
| control-plane | npm test；npm run build；本地 TypeScript --noEmit；本地 PG 集成 npm run test:teamwork（需要 TEST_DATABASE_URL）；部署集成 npm run test:e2e |
| web | npm test；npm run build（含 tsc -b）；涉及文案时 npm run i18n:check-keys |
| scheduler | npm test；npm run build |
| internal/ui-sdk | npm run build；npm run test:host（仅 SDK/Host 接口受影响时） |
| plugins/teamwork | F0 建立并验证 test、typecheck、build 脚本；不引用不存在的命令 |
| runtime | F2 给出每种运行方式的启动与契约 runner 命令，记录测试实例、版本与参数 |

F0 还要核对各包既有 lint 配置，对修改范围执行 Biome；不为通过本次检查做无关格式化或升级依赖。报告必须注明 base/head SHA、命令、通过/失败数量、fake/真实 PG/真实 runtime/真实 AFS 分类，保留失败种子和未覆盖项。

D1 已交付独立数据库测试配置，默认插件 npm test 不发现 server/db 下用例。最终门禁须显式执行（目录 plugins/teamwork）：npm exec -- vitest run --config server/db/vitest.config.mts server/db/repos.pg.test.ts（需要 TEST_DATABASE_URL）；无需 PG 的 tx.test.ts/queue.test.ts 也用同一配置显式运行。用例发现成功不能算真实 PG 通过。T1 测试使用 test/commands/**，沿现有默认发现规则，不复制新 runner 或修改 F1 共享目录。

## 3.2.3-draft 新增真实 AFS 产品工作包

| 包 / owner | 精确允许路径与交付 | 依赖 | 串行位置与完成标准 |
|---|---|---|---|
| A0 / 外部 AFS 维护者（INT 负责获取源码与派发） | 独立 AFS controller/FUSE 仓库的持久 tombstone/最终应用 fence/不可变 snapshot 与受认证证据读取实现；本仓只交付 `docs/teamwork-next/reports/A0-coding-handoff.md`，不得假称本仓有外部源码。外部仓库/源文件路径目前未知，INT 获得后必须在派发前登记精确路径；未登记则 A0 blocked | 09；外部源码、存储引擎与发布权限 | Q2 后、A1 前。提供固定源码 commit、协议与镜像 digest、重启/迟到/恢复权限/旧句柄与所有写别名测试；不是仅部署现有镜像 |
| A1 / 平台 AFS adapter owner（独立单一 coding 包） | NEW `control-plane/src/services/teamwork-afs/{index,evidence,artifacts,transport}.ts` 及同名 `.test.ts`；MODIFY `control-plane/proto/afs.proto`、`env-runner-k8s/proto/afs.proto`、`env-runner-k8s/src/afs-control.ts`；NEW `env-runner-k8s/src/afs-evidence-control.ts` 及 `.test.ts`；MODIFY `control-plane/src/teamwork-assembly.ts`（I1b 后）、`control-plane/test/teamwork/real-app.ts`；NEW `control-plane/test/teamwork/afs/**`、`docs/teamwork-next/reports/A1-coding-handoff.md` | 09、A0 已实现协议及镜像、T3、R1/R2/R3、I1b、Q2 | A0 后、X 候选前。完整实现 AfsPort 托管 mutation/只读失效验证/快照 fresh 文件校验及内置/BYOI 路由；受认证传输、持久绑定关联与错误 fail-closed；共享契约及专属测试通过。不能留下 always-unknown 占位当完成 |

本表同时是 NEW/MODIFY 归属清单。A0 外部源码路径未知是明确阻断，当前修复不伪造路径、不实现外部服务。A1 不得把既有无 op_id 的 legacy Mount 当托管写入 fallback。X 继承 A1 装配，须另在既有发布授权内钉住通过验收的 A0 镜像及凭据供应；Q3 只验证，不能补 A0/A1 产品代码。最终顺序 Q2→A0→A1→X 候选→Q3/G4→获授权后切换；缺任一实现不得发布。旧表的 X/Q3 依赖在此加严，I1b 的假 AFS 阶段不代表 A1 完成。

