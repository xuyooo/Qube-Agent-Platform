# 多 Agent 并行开发任务板

日期：2026-10-25。所有工作包初始状态 planned；本次没有启动实施 Agent、创建开发分支或修改产品代码。

## 1. 派发规则

唯一顺序来源是本文件依赖表。开工依赖必须已合入集成分支；合入依赖可并行开发，但依赖验收完成前不能合入。G0～G5 是验收节点，不额外规定线性合并顺序。

每个 WP 使用独立 worktree/分支 codex/teamwork-<id>，不要切换其他对话正在使用的 checkout。INT 固定一个当前 main 基线，并创建集成分支 codex/teamwork-integration。所有工作包 PR 指向集成分支；普通可独立部署的 Core/SDK 扩展通过门禁后可分批合入 main，Teamwork 生产切换单独走候选发布。

只有 INT 合并。共享文件一次只有一个 owner；文件锁从 WP 开工保持到合并，依赖重叠不能同时编辑。允许路径中的“及同目录测试”不授权修改上级注册入口。F0 生成精确路径清单，后续不得使用“其它相关文件”扩张范围。

完成=代码+适用检查+测试证据+review；开发完成、合并、环境验收、发布分别记录。不使用模糊百分比。测试只能依赖已可用实现/fake，不能把未来闸门当当前 WP 完成条件。

## 2. 工作包

下表目标路径为新方案预定位置。真实入口映射与 migration 编号在 F0 锁定；现有已占用 SQL 不改名、不覆盖。所有“单测”均要求相应包类型检查及改动范围 lint 通过。

| WP / Owner | 交付及允许修改路径 | 开工依赖 | 合入依赖 | 独立完成标准 |
|---|---|---|---|---|
| F0 / INT+契约 | 固定 main、冲突清单、SQL 编号；internal/types/{managed-execution,managed-session}.ts；plugins/teamwork/{contracts/**,server/ports.ts,package.json,tsconfig.json,测试/构建配置}；所有空目录/index；根/相关包构建清单、lockfile；本文基线记录 | 无 | 无 | 所有公开类型包括 Tx、TeamworkClient 完整可编译；CP/Web/scheduler 消费空包构建通过；测试命令可执行；导入禁区检查 |
| F1 / QA-fake | plugins/teamwork/test/{fakes,contracts,mocks}/**，全部共享 fake、FakeTeamworkClient 与 API mock | F0 | 无 | 全部 port 实现、自测故障开关与事务回滚；不依赖业务实现 |
| F2 / QA-runtime | control-plane/test/managed-runtime/**，共享 HTTP 契约 runner、E/O 测试工具 | F0 | F1 | 对 FakeRuntime 全绿；测试四种 runtime 的启动参数明确 |
| P1 / Core | control-plane/src/services/execution/**，新执行 repo/adapter/facts/projection；F0 预留的 Core SQL | F0 | F1、F2 | 对 fake 完成 E 核心测试；未接入生产入口，无运行时 NotImplemented 暴露 |
| R1 / Claude | agents/claude-code/**；在 docs/teamwork-next/runtime-mount-probe.md 写 probe 调研结论与 HTTP schema | F0 | F2 | registry/lookup/fence/412/定向 interrupt 测试通过；必要 mount 端点接入并鉴权 |
| R2 / ACP | internal/acp-adapter/**、agents/{codex,goose}/** | F0 | F2、R1（仅 probe schema） | Codex、Goose 分别通过 E runtime suite；bridge 回收不丢执行身份 |
| R3 / DSH | internal/dsh-adapter/**、agents/dsh/** | R2 | F2 | DSH E suite、cancel/下一轮交错、必要 mount 观察通过 |
| P2 / Core集成 | services/chat/{executeChat,dispatchChatTurn,session-turn,agent-call-delivery}.ts；lib/{sse,sse-aggregate,session-recovery}.ts；mcp/{server,tools,scope-registry}.ts、mcp/tools/agent.ts；workspaces 启动/问题/停止入口（F0 列出精确文件）；services/db/sessions.ts；普通入口相关测试 | P1、R1、R2、R3、F1、F2 | 无 | 真实本地 runtime E+O；所有普通入口托管隔离；原 Chat/AgentCall 回归；scope registry 公共化。P2 完成前托管执行仅测试装配可用 |
| D1 / 数据 | plugins/teamwork/server/db/**、领域预留 SQL；共享 fake 若需修正由 F1 owner 另 PR | F0 | F1 | 真实 PG 与内存 repo 共用 contract suite；partial unique、版本冲突、事务 rollback |
| T1 / 命令 | plugins/teamwork/server/{state-machine,commands,routes,authz}.ts 及测试 | D1、F1 | 无 | D 命令子集对 fake ports +真实 PG；start/pause/cancel/retry/resolve/accept；同事务入队 |
| T2 / Run | plugins/teamwork/server/run-lifecycle/** 及测试 | D1、F1 | 无 | 单一投影、seq、终态吸收、人工 resolve 两步、outcome 幂等；不等待真实执行层 |
| T3 / 资源 | plugins/teamwork/server/resources/** 及测试 | D1、F1、R1 | 无 | FakeAfs 挂起/迟到/uncertain/证据解除/只读/digest；真实 probe 接口只在 G4 环境验收 |
| T4 / 上下文工具 | plugins/teamwork/server/{context,templates,tools,scope-resolver}.ts、templates/** 及测试 | D1、F1 | 无 | 冻结模板、run_ref 越权/迟到拒绝、普通 call_agent 不暴露；用 FakeMcp/ResourceManager |
| T5 / 编排 | plugins/teamwork/server/reconcile/**、worker/{reconcile,sweep}.ts、server/internal-routes.ts 及测试 | D1、F1 | 无 | 纯判定+事务外动作、事件/补扫、合并唤醒、safe retry、control_intent 优先；全部协作者注入 fake |
| T6 / 生命周期 | plugins/teamwork/server/{lifecycle,capabilities,protocol,plugin-guard,plugin-commands}.ts、plugin.json 及测试 | D1、F1 | 无 | active/draining/disabled、admin 校验、拒绝未收尾 disable；fake 级 L |
| U1 / Host | web/src/plugins/{types,registry}.ts；web/src/lib/{host,plugin-loader,plugin-lazy-registry}.ts、session-view/**；web/src/hooks/useFleetApps.ts；control-plane/src/routes/plugins.ts、services/db/plugins.ts；对应测试 | F0 | 无 | fleet app 无 MCP 也能发现；SDK SessionView 独立渲染；guard 扩展点拒绝时不写 DB。保留旧入口至 X |
| U2 / Plugin看板 | plugins/teamwork/web/{board/**,api.ts,query.ts} 及测试 | U1、F1 | 无 | 实现冻结 TeamworkClient；mock 七列/优先级编辑与筛选总计/分页/命令拖拽/409/键盘，领域 client 无 Web 私有导入 |
| U3 / Plugin详情 | plugins/teamwork/web/{detail/**,sse.ts,capabilities.ts} 及测试 | U1、F1 | 无 | 注入 FakeTeamworkClient，mock 深链、六页签、Session 按需订阅、原生问题、断线恢复；不直接引用 U2 的 api.ts/query.ts |
| I1 / 装配 | plugins/teamwork/server/index.ts、worker/register.ts、web/{index.ts,build.mjs}；control-plane/e2e/teamwork/app.ts | P2、T1～T6、U1～U3 | 无 | 共用 registerTeamwork(deps) 完整组装、hook/scope/guard/路由/worker；UI entry 接上 board/detail/SSE；IIFE 可上传加载，真实 API 测试装配单协调员端到端 |
| Q1 / 集成QA | control-plane/e2e/teamwork/{domain,property}/** | I1 | 无 | G2：真实 PG+FakeRuntime/AFS，D 全套与属性种子；普通 AgentCall 回归无退化 |
| Q2 / UI-QA | web/e2e/teamwork/**、control-plane/e2e/teamwork/ui/** | Q1 | 无 | G3：U 全套，真实测试 bundle+API，关闭浏览器后推进 |
| X / INT切换 | CP/scheduler 启动入口、生产装配、旧 Teamwork 删除清单、切换 SQL、运维文档；精确文件由 F0 冻结 | Q2 | Q3 的 G4 报告（候选分支验证） | 先创建候选 PR，再预发；G4 通过才合并。所有旧 API/UI 路径移除，不保留旁路 |
| Q3 / 发布QA | control-plane/e2e/teamwork/lifecycle/**、docs/teamwork-next/reports/** | I1（可先写前置测试）；切换段需 X 候选已就绪 | 无 | G4：真实 runtime/AFS、L、迁移数据处置与回滚；可按段提交测试，不要求先合并 X |
| M1 / 成员数据工具 | server/db/work-items.ts、contracts 已冻结的成员实现、server/tools-members.ts；成员 SQL | X 已合并 | 无 | 环与跨 task 拒绝；plan_items/accept_item/rework_item 权限与 run_ref；不改冻结 schema |
| M2 / 成员编排资源 | server/reconcile/members.ts、server/resources/member.ts 及测试 | M1 | 无 | 成员 slot/依赖/同 Workspace 排队/失败阻塞/汇总唤醒，测试用 fake |
| M3 / 成员UI | web/detail/work-items/** 及测试 | X 已合并、F1 | 无 | 成员状态/依赖/结果及返工在 mock 下可操作；不修改外层装配 |
| I2 / 成员集成 | server/index.ts、web/index.ts、成员测试装配、e2e/teamwork/members/** | M2、M3 | 无 | G5：M 全套及 PT 扩展；真实同 Workspace 并发不死锁，owner 最终验收后才 done |

P2 的热点路径集中给一名 owner；不要同时再派“AgentCall 优化”修改相同文件。U1 与现有 UI SDK 功能改造也必须排他。I1 和 X/I2 对同一装配文件通过依赖顺序串行。

F0 必须冻结 WorkItem 全部接口，不使用空接口留给 M1 猜测。阶段一不启用成员功能；阶段二由 I2 接线及发布，M1/M2/M3 单独合入不会对外暴露未完成入口。

## 3. 开工波次与门禁

| 波次 | 可派发 | 完成后 |
|---|---|---|
| W0 | F0 | 基线/契约检查；不能把此时称 G0 已全部完成 |
| W1 | F1、F2、P1、R1、R2、D1、U1；F2/P1/R1/R2/D1 先按契约开发，等各自合入依赖满足后合入 | F0/F1/F2 全绿形成 G0；R3 等 R2 合入 |
| W2 | T1～T6（D1/F1 就绪）、U2/U3（U1/F1 就绪）、R3；P2 等 P1+R1～R3 就绪 | P2 验收形成 G1 |
| W3 | I1（所有前置已合入）→Q1→Q2；Q3 可在 I1 后编写生命周期前置测试 | G2、G3 |
| W4 | X 候选→Q3 切换段→G4→X 合并 | 新 Plugin 正式取代 Preview |
| W5 | M1 与 M3 并行；M1→M2；M2+M3→I2 | G5 成员并发 |

此处不是要求同一波全部同时启动；按每个 WP 的依赖即可。没有 QA 等实现、实现又等 QA 的循环：F2 对 fake 先验收；没有切换前先通过切换后测试的循环：X 候选可先部署，Q3 只在候选上验收。

建议 6～8 个开发 Agent + 1 位集成者，按实际容量缩减。不是同时启动全部 WP：

- Core owner：P1→P2。
- Runtime owner A：R1；owner B：R2→R3。
- Domain owner A：D1→T1→T6。
- Domain owner B：T2→T5。
- Domain owner C：T3→T4。
- UI owner：U1→U2；有余量再独立派 U3。
- QA owner：F1→F2→Q1→Q2→Q3。
- INT：F0、I1、X、I2；可指定单独集成 Agent，但共享入口仍由一个 owner 持锁。

F1/F2 优先，不要让 QA owner 先去编写依赖未就绪的集成测试。上述是人员分配建议，不改变依赖；只有一个 UI owner 时 U2/U3 顺序执行即可。

## 4. 接口先行与集成风险

关键链候选为 F0→F1/F2→P1/R2/R3→P2→I1→Q1→Q2→X/G4；领域侧 D1→T1～T6 也是 I1 前置。尚未估算 runtime 定向中断成本，不承诺固定天数或伪精确 Agent 工作日。

G0 前一次性解决：跨包 import、构建/测试配置、Tx 队列 adapter、缺失 Row 类型、Host ABI、所有工具输入输出、migration 号与测试 runner。契约 RFC 必须同 PR 同步 schema、ports、fake 与消费者示例，合入后依赖分支 rebase。

任务卡中的 fake 验收不能代替最终真实集成；特别是 Session lease、执行受理、投递 ACK、AFS uncertain 四处必须记录实际故障窗口。

## 5. Agent 派发模板

~~~text
你负责 WP <ID>。当前状态 planned，基线 <commit>，目标集成分支 <branch>。
必读：本目录 README、02-contracts 对应章节、当前源码映射。
开工前核对：<已合入依赖与 SHA>；未满足则报告，不补写别人的模块。
唯一允许写入：<F0 冻结的精确路径清单及测试>。
只消费冻结 port/fake；不得编辑别人的注册入口或私自复制 fake。
交付：<工件>；本包完成标准：<可实际运行的测试与断言>。
未验证项明确标记；不得把 fake 通过写成生产通过。
禁止自动部署/合并 main；PR 指向 <集成分支>。
交付说明包括代码映射、范围、schema/状态变化、测试证据、故障窗口、发布影响。
~~~

## 6. 进展记录模板

每个 WP 记录：status(planned/ready/in_progress/blocked/in_review/done)、owner、base_sha、head_sha、开工/合入依赖、阻塞原因、PR、checks、环境验收、发布状态、updated_at。

done 仅表示本 WP 的代码验收完成；上线状态单列。产品演示中不得把本文件 planned 的工作包展示成正在真实运行的 Agent。

## 7. 验证命令与交付证据

以下命令来自当前 package.json，只是后续实施入口，本次未执行。每次只跑对应改动需要的检查，闸门再跑组合回归。

| 目录 | 检查入口 |
|---|---|
| control-plane | npm test；npm run build；本地 TypeScript --noEmit；集成测试 npm run test:e2e |
| web | npm test；npm run build（含 tsc -b）；涉及文案时 npm run i18n:check-keys |
| scheduler | npm test；npm run build |
| internal/ui-sdk | npm run build；npm run test:host（仅 SDK/Host 接口受影响时） |
| plugins/teamwork | F0 建立并验证 test、typecheck、build 脚本；不引用不存在的命令 |
| runtime | F2 给出每种运行方式的启动与契约 runner 命令，记录测试实例、版本与参数 |

F0 还要核对各包既有 lint 配置，对修改范围执行 Biome；不为通过本次检查做无关格式化或升级依赖。报告必须注明 base/head SHA、命令、通过/失败数量、fake/真实 PG/真实 runtime/真实 AFS 分类，保留失败种子和未覆盖项。
