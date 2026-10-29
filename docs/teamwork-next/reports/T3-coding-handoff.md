# T3 coding handoff — AFS recovery contract blocker

日期：2026-10-29（Asia/Shanghai）。WP T3；task `01a18623-f186-7911-a3e8-6eab6bc1583d`。

- coding_status: **blocked_contract / incomplete**。
- acceptance_status: **pending_review / pending_environment**。
- worktree: `C:/Users/cn-yongxu02/.codex/worktrees/22a1/agent-platform`
- branch: `codex/teamwork-t3`
- base: `cdaec4b55335d2f7f4ed7a02eaef1b3ee95841b5`
- reproduction_code_head: `3ea723ddaeb004b095bd8275aabe409673a244a3`
- 最终交付 head 是本报告后继提交，在一次性上报中提供，避免自引用。
- plan/contract: 3.2.2-draft，修订 `fd536493290552cb47e68c7579c193ecca3527a7`；prepare 交付 `ea0ba8ccbf72404f2a4f59231112a94fd85a0bba`。
- T2 code `36c9dde37c95145486fffebeee85b3e31edb270f` / 交付为本次 base；T1 code `a6da48616e5f446c267d9c799a3ee0e5b82c1492`；D1 code `1b8677508b82bbb7f2c560a80efad767cb23d482`；R0 `26b42bbe59029fb7f5bc77ade45cdf669077a24a`；F1 `25d441cb4f02cce737f0868ebb27327e4080157a`。均已在 base，编码可消费，验收不等于 done。

按 07 文末覆盖规则执行，T2 报告顶部 incomplete 为历史记录，2026-10-29 追加节已 complete。本次阻断与 T2 或缺少 Runtime 环境无关。
已核对 README、02/03/04/06/07/08、runtime-mount-probe、R0/D1/T1/T2 与 Execution-prepare-contract 交接和实际 ports/schema/FakeAfs。
从干净 detached 基线创建分支；集成分支仍为 base。没有改主 checkout、公共契约、F1 fake、D1/T1/T2、生产适配器、Runtime 或 member.ts。

## 交付范围和明确未完成项

仅新增 `server/resources/contract-gap.test.ts`、`vitest.config.mts`、`tsconfig.json`（均在 plugins/teamwork 下）和本报告。
复用现有 FakeAfs/FakeClock，没有复制状态机或测试 fake。

**ResourceManager 工厂和 prepare/operate/seal/verify/restore/release/probe 七个生产方法尚未实现，不可装配。**
本次是契约缺口证据交付，不是 T3 coding complete。没有加入永远返回 blocked 的占位实现，或私有证据验证回调绕过冻结协作者。
完整资源功能 suite、真实 PG suite/runner 尚未交付；这些在契约修复后仍是 T3 必须完成的工作，不能归为仅等待环境。

## 阻断：重启后的旧 mutation 失效证据没有可消费入口

`server/ports.ts:AfsPort` 只有 execute 和 probe。execute 接收 task/workspace/resource/external/op/path；probe 不接收 op_id，返回当前 external_id/mode/observed_at/digest。
`contracts/operations.ts:AfsObservationSchema` 是 strictObject，没有旧操作失效证明。
`EvidenceSchema` 只有人工描述、引用、时间和 actor；引用本身不是已核验的权威事实。T1 resolve_resource 只保存 resolved 和引用，明确要求 T3 另外核验。

两个合法历史可以具有相同的持久 Resource（uncertain/resolved、相同旧 op_id）和同一 probe 响应：

1. 旧 mount 已被权威来源永久拒绝，但旧响应因进程崩溃/连接丢失未保存。
2. 旧 mount 仍在等待，随时会迟到应用。

现有 FakeAfs 的 hold + invalidateOperation 能构造两者；恢复进程只使用 AfsPort 时，不能看到 invalidateOperation 的内部控制状态。
两者在一小时之后均可观察为 read_only 或 absent，但释放等待后前者 rejected，后者 confirmed/read_write。
新 seal 成功也不使旧 mount 失效；单独测试证实旧 mount 随后仍可写。

旧调用仍存活且收到其对应 rejected/definitely_not_applied 时，可以消费该次结果；本报告不否认这条可实现路径。
缺口是旧 Promise/ACK 已丢失后，无法按持久身份核验失效或检查人工证据。重新 execute 是 mutation，不是只读验证，且冻结契约没有保证重复请求的 rejected 是覆盖所有旧在途调用的持久 tombstone。
不能猜测超时、租约、重启或新观察就是失效，也不能从 references 的特定字符串或 actor=admin 推导真实性。

R0 文档 §5/§6 明确：mountinfo 不证明旧操作失效、external_id、digest、其它可写别名或产物不可达；其 absent 甚至不保证底层目录不可写。
因此等待 R1/R2/R3 实现该只读端点也不能修复本缺口。

## 建议最小修订（未获冻结、未私自实现）

由契约 owner 决定并同步一个**只读、可认证的旧操作证据验证入口**，可扩展 AfsPort 或增加明确的冻结协作者。
它应接受可信 owner/task/resource/workspace/external/path、旧 op_id 和持久操作世代，以及人工 evidence 引用（若适用），返回有绑定的权威验证结果或 unknown。
必须明确失效覆盖的是该旧操作的所有迟到应用，能在调用进程重启后查询；不存在记录/超时/实例变化默认 unknown。
允许由人工提供可验证的隔离/权限撤销证据，不要求凭空假设 AFS 已有服务端序号能力；实际证据源、认证和有效性由契约明确。
不能将“验证证据”默认为启动一个新 mutation，也不能把新的拒绝响应自动提升为旧操作永久失效。

同步范围至少包括公共 schema/ports、F1 FakeAfs 的可消费证据接口及共享 contract tests、T3 消费规则和 R0 文档边界；生产适配器后续必须兑现同样语义。
FakeAfs.invalidateOperation 继续可以作为测试控制，但应有冻结的生产形状让 T3 在测试和真实装配中通过同一接口核验证据。
建议保留本次四项危险窗口断言，再添加真实 ResourceManager 对两条历史分别拒绝/安全解除的回归，不能把当前通过当作修复已完成。

另需明确 review digest 的消费语义：当前 AfsObservation 有 nullable digest，但未冻结其算法、覆盖的 artifact manifest、task/run/resource/review 绑定或 fresh 重算规则；R0 adapter 明确必须返回 null。
可以由契约 owner 定义现有字段背后的可信产物校验协议，或提供独立冻结接口。不能只比较 DB 中旧 checksum、把任意路径级字符串等同 submission digest，或把 mountinfo 回显的 external_id 当证明。
这是待澄清的契约语义，本次四项复现证明的是旧 mutation 恢复缺口，没有宣称已经复现所有 digest 实现问题。

## 实际检查

在 `plugins/teamwork` 使用既有 lockfile 依赖；插件与 internal/types 执行 npm ci --ignore-scripts --no-audit --no-fund，未改依赖或锁文件。

| 命令 | 结果 |
|---|---|
| npm exec -- vitest run --config server/resources/vitest.config.mts | **1 文件、4 passed**，仅证明契约缺口 |
| npm exec -- vitest list --config server/resources/vitest.config.mts | 实际发现全部 4 项 |
| npm exec -- tsc --noEmit -p server/resources/tsconfig.json | 通过，单独确认退出 0 |
| npm exec -- biome check --write server/resources | 3 文件通过并应用格式 |
| npm exec -- biome check server/resources | 3 文件通过，无修改 |
| git diff --cached --check | 代码提交前通过 |

默认 npm test 不发现 server/resources，必须使用本地配置；没有 passWithNoTests。
没有生产实现变更，因此没有声称全插件类型检查、构建或 ResourceManager 功能验收通过，也未重复无关套件。
TEST_DATABASE_URL 缺失；真实 PG 执行数 0。已读取 F0 createTestDatabase 的随机隔离库机制，未连接/修改任何数据库，未回退 PGlite。

## 恢复编码及 T4/T5/I1a 消费约束

契约 owner 修订、共享 fake 测试通过并纳入集成后，恢复原 T3 实现全部七方法；不将本报告合入视为解除依赖，也不据此推进 T4。
目前没有可供 T4/T5/I1a 调用的 T3 工厂。

恢复后的装配必须按可信 owner scope 创建工厂，不能共享可变 owner；先 owner 查 Task，再验证资源、workspace、产物路径和 Run 绑定，授权先于幂等重放。
同 Task 组合写先锁 Task；需要 Settings 时遵循 Settings→Task；每次资源写使用旧 op_id/version CAS、新 version=expected+1，数据库调用逐个 await，AFS I/O 在事务外。
操作意图/单调世代/租约必须持久化，不能用进程 Map 解决崩溃恢复；当前 Resource 有 op_attempt，无独立 operation_seq 字段，后续需明确该单调计数的使用规则。
T1 accept 在事务外 verify 后重查 Task/Resource；ready 必须意味着本次真实摘要与绑定重新校验成功。
Task 整体状态、Run 投影、lifecycle guard 仍分别归 T1/T2/T5/T6；resolved 仍不得自动释放占位。

完整待实现/验收清单：prepare 幂等、序号与租约、超时/挂起/迟到/乱序恢复、重启后权威证据解除、旧写仍可能生效时拒绝解除、只读传播、摘要变化、重复 seal/verify、恢复/释放竞争、回滚、越权、路径与 review 绑定。
真实 PG 用例应复用 F0 createTestDatabase，每例随机库并由 harness 校验身份后清理；提供专用 PostgreSQL 13+、CREATEDB、pgcrypto 和 TEST_DATABASE_URL 后运行。不得清理输入 URL 的既有对象。
Claude 最终对修复后完整实现 head 验证行锁/CAS/事务队列、崩溃恢复、真实 AFS 权威证据、产物重算、R0 观察边界和跨包装配；当前复现报告不能替代这些检查。

本次无未解决的权限阻断；未启动子 Agent/其它 task，未 push/PR/main 合并/部署。报告提交后停止代码工作并仅向主对话上报一次，主对话确认 idle 后先处理契约修复，不能将 T3 标 complete/done。
