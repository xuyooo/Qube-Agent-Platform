# F0 基线、冻结边界与路径归属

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
| R1 | agents/claude-code/**；docs/teamwork-next/runtime-mount-probe.md |
| R2 | internal/acp-adapter/**；agents/{codex,goose}/** |
| R3 | internal/dsh-adapter/**；agents/dsh/** |
| D1 | plugins/teamwork/server/db/**；150_teamwork_domain.sql |
| T1 | plugins/teamwork/server/{state-machine,commands,routes,authz}.ts |
| T2 | plugins/teamwork/server/run-lifecycle/** |
| T3 | plugins/teamwork/server/resources/**（member.ts 留给 M2） |
| T4 | plugins/teamwork/server/{context,templates,tools,scope-resolver}.ts；plugins/teamwork/templates/** |
| T5 | plugins/teamwork/server/reconcile/**（members.ts 留给 M2）；plugins/teamwork/worker/{reconcile,sweep}.ts；plugins/teamwork/server/internal-routes.ts |
| T6 | plugins/teamwork/server/{lifecycle,capabilities,protocol,plugin-guard,plugin-commands}.ts；plugins/teamwork/plugin.json |
| U1 | web/src/plugins/{types,registry}.ts；web/src/lib/{host,plugin-loader,plugin-lazy-registry}.ts；web/src/lib/session-view/**；web/src/hooks/useFleetApps.ts；control-plane/src/routes/plugins.ts；control-plane/src/services/db/plugins.ts |
| U2 | plugins/teamwork/web/board/**；plugins/teamwork/web/{api,query}.ts |
| U3 | plugins/teamwork/web/detail/**（work-items/** 留给 M3）；plugins/teamwork/web/{sse,capabilities}.ts |
| I1 | plugins/teamwork/server/index.ts；plugins/teamwork/worker/register.ts；plugins/teamwork/web/{index.ts,build.mjs}；control-plane/e2e/teamwork/app.ts |
| Q1 | control-plane/e2e/teamwork/{domain,property}/** |
| Q2 | web/e2e/teamwork/**；control-plane/e2e/teamwork/ui/** |
| Q3 | control-plane/e2e/teamwork/lifecycle/**；docs/teamwork-next/reports/** |
| M1 | plugins/teamwork/server/db/work-items.ts（D1→M1）；plugins/teamwork/server/tools-members.ts；152_teamwork_members.sql |
| M2 | plugins/teamwork/server/reconcile/members.ts；plugins/teamwork/server/resources/member.ts |
| M3 | plugins/teamwork/web/detail/work-items/** |
| I2 | plugins/teamwork/server/index.ts、web/index.ts（I1→X→I2）；control-plane/e2e/teamwork/members/** |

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
- plugins/teamwork/server/index.ts、worker/register.ts、web/index.ts（I1→X）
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
