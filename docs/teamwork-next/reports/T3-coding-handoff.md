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

---

## 2026-10-30：3.2.3 基线上的实际 T3 实现（当前交付）

上文保留 2026-10-29 的历史契约阻断。公共修复已集成，本节取代历史状态作为当前交付结论。

- coding_status: **complete**；状态 **in_review**。
- acceptance_status: **pending_review / pending_environment**；不是 done 或生产可用。
- WP/task：T3 / `01a18623-f186-7911-a3e8-6eab6bc1583d`。
- worktree/branch：沿用本报告的 22a1 / `codex/teamwork-t3`。
- 本次 base：`92b6282776175938aa857e8d9c98cbdc1fff6321`。
- plan/contract：3.2.3-draft，`c18401bc3f36ed1d6f06782acc225164cdabccd2`；09 与 AFS-evidence-contract-handoff 随 base 纳入。
- code_head：`e90d27712572acc629dcae383081fcd8a3bacbcc`。
- 最终 head 为本追加报告的后继提交，在一次性上报中提供完整 SHA，避免自引用。
- T2 code `36c9dde` / 交付 `cdaec4b`，T1/D1/R0/F1/F2 及 prepare 修复均已在 base；编码集成不等于独立环境验收。

2026-10-29 已从干净 cfb9354 ff-only 到本次 base；首次写 storage.ts 被自动审批服务用量上限拦截，未执行、未绕过或循环重试。
2026-10-30 用户恢复后重查工作区干净及 HEAD，并读 09/交接/实际 ports/schema/FakeAfs 后继续。
没有再申请公共契约修订，没有修改公共 ports/schema/fake、T1/T2/D1、Core/Runtime/AFS adapter 或 member.ts。
没有子 Agent、并发工作包、push/PR/main 合并/部署或更新 integration ref。

### 工厂与实现文件

新增 `plugins/teamwork/server/resources/index.ts`，导出
`createResourceManager({repos,queue,clock,afs,ownerId,timeoutMs?})`，实现冻结的七个方法；另导出
`resourceRoot(ownerId,taskId)` 与 `resourceRunPath(root,runId)` 供 T4 使用。

| 文件（server/resources 下） | 职责 |
|---|---|
| index.ts | prepare/operate/restore/release/probe/seal 编排、发送决定、外部调用、失效证据及结果 CAS |
| storage.ts | 可信 owner/资源/路径绑定、单调 op_attempt、不可变内部记录、资源 CAS、同事务事件与队列、租约及调用时间上限 |
| review.ts | 完整 submission/artifact/Run 关联、持久 review/snapshot、fresh 验证及结果关联、T1 两阶段验收衔接 |
| resources.contract.ts / resources.test.ts | 37 项共享业务测试，使用已有 F1 repos/queue/clock/AFS，包含实际 T1 StateMachine accept |
| resources.pg.test.ts | 同一 37 项套件接 D1/F0 真 PG harness，另加 2 项双连接/真实队列事务测试 |
| run-pg.mjs / vitest.config.mts | 明确 PG 环境入口和局部发现/超时配置 |
| README.md | 工厂前置、单协调员布局、恢复规则、T4/T5/I1a 调用及验收命令 |

本次代码提交共 9 文件；原 contract-gap.test.ts 四项修复回归保持不变。未修改全局 runner 或生产注册。

### 输入来源、布局与职责边界

ownerId 来自可信 Host 认证或持久 job scope，固定在工厂闭包，不读取可变共享 owner 或客户端声明。
ReviewInput/operate Actor 是装配层已验证的主体；不能将 raw HTTP body 作为 actor。T4 通过 T1 保存提交，worker 使用可信 owner 主体封存。
Task.coordinator_id 是 T1 start 已授权的 workspace，T5 必须在 claim 活动 Run **之前** prepare；queued/unknown 同样阻止资源 mutation。

首版一个当前 `type=mount` Resource 同时拥有其新建 AFS 对象 external_id 和协调员 workspace 挂载：create→mount→seal，释放为 unmount→revoke，恢复为新世代 mount。
不为同一对象建立两条独立可写状态的 share/mount 记录。多 workspace/member 资源明确拒绝，由 M2 扩展，不在 T3 偷做成员编排。
挂载根为 `/mnt/afs/tw-<SHA256([ownerId,taskId])的前32位hex>`；Run 输出为根下 `runs/<SHA256(runId)>/<file>`。
T4 必须使用导出 helper；实际物理对象、租户及 symlink/别名隔离仍由可信 A1/provider 验证，不能仅依赖路径语法。

本包只写 Resource、内部命令、资源事件和唤醒队列，不修改 Task 整体状态/资源汇总或 Run 执行字段。
T5 基于返回资源计算汇总并按 Task 锁/version 更新；T2 保持唯一 Run 执行投影，T6 仍为 lifecycle guard。
Settings→Task 锁序用于发送/admission；其余组合写先锁同一个 owner Task，所有 Tx 操作逐个 await。
禁止在普通 in_review 或 done 上 restore/release；pause/cancel/已 cancelled 才能释放，done 的交付保留。

### 持久恢复与安全结果

每个新 op_id 使用 UUID 和旧 op_attempt+1，范围上限 2147483647；永不重置或复用。
既有 CommandRecord scope `teamwork:resource:<resource-id>` 中冻结完整 operation（含原 path/external_id）、sent 决定、confirmed/invalidated/not-sent、review、snapshot 和 verification 审计。
操作意图、资源 version/op_id CAS、事件与 queue 同事务；原 create 的 external_id=null 不被后续赋值改写。
这些记录不能沿用用户请求的短 TTL 清理；没有内存 Map 恢复状态、兼容旧协议或第二份业务状态机。

外部 execute/probe/verifyOperation/verifyArtifacts 均在事务外；默认 30 秒调用上限与持久租约（测试可注入 timeoutMs）。
发送决定提交后只发一次；即使在实际 I/O 前崩溃也不自动重发。未提交发送的 intent 可按原载荷恢复，取消则本地证明 not-sent。
ACK 丢失、超时、异常、单次 rejected、错绑定/非法响应均保留 uncertain；迟到响应不覆盖新 CAS 状态。
资源操作并发落后只读取当前状态，不重试旧 mutation。

probe 只有在完整绑定的永久 invalidation 回执加 fresh 可信观察均成立时才解除旧占位；结果为 failed/blocked，要求新操作建立目标状态，绝不把失效当作已 mount/seal/revoke。
人工 resolved/reference、当前 ro/absent、租约到期、新拒绝都不够。管理侧必须先产生权威证据；T3 不在 verify 中自动 fence。
create 若 ACK 丢失且无法从可信观察找回 external_id，保留 uncertain 供管理调查。实现选择保守占位，不用租约接手制造重复 create/孤儿，因此自身没有需要回收的自动 create 孤儿路径。
当前观察只能反映模式；释放必须有已确认 revoke（或从未发送、无外部对象的本地证明），不会把单次 absent 当产物不可达。
证据/观察时间要求在本次注入 Clock 调用区间，过期/未来结果保守失败；A1 需兑现可信 fresh 来源和可比较时间。

### review、T1/T4/T5/I1a 消费

seal 在发送前持久冻结完整 Submission 和 Artifact 清单，校验当前 succeeded coordinator Run、无新 attempt/活动执行、必需工作完成、Run 专属路径、完整 manifest 集合。
verify 每次 fresh probe + verifyArtifacts，校验 operation 所有字段、run/submitted_at/digest/source/snapshot 和时间，不相信 DB sealed/checksum 或 probe.digest。
成功后第一次持久固定 snapshot_id；即便同 digest 的新 snapshot 也不能替换旧绑定。验证前后重读 Task/Resource/Run/manifest，竞争变化不返回 ready。
成功 verify 不递增 Task/Resource 版本，以兼容 T1 的准备快照→外部验证→Task/Resource CAS；已有实际 T1 accept 集成测试通过。
对未来写入的保护依赖冻结契约要求的不可变 snapshot，不能由两次观察或本地版本取代。

T4 使用公共 afsArtifactManifest 与 SHA-256 生成提交 digest；稳定资源身份和持久 artifacts 在提交前可知，后置 seal op_id/attempt 不进入 manifest 摘要。
T5 在 seal ready 后重查并推进 in_review；控制意图优先、补扫 pending/uncertain/结果、Task 汇总与状态仍由 T5 实现。
I1a 直接注入本工厂与新冻结 FakeAfs；certifyArtifacts/invalidateOperation/setFile 仅为测试控制，不能成为生产装配的私有接口。
A0/A1 是后续明确缺失的产品实现，不是本包接口阻断，也不只是 pending_environment；本包没有宣称可生产部署。

### 本次实际自检

目录 `plugins/teamwork`，使用既有锁文件依赖；CP harness 依赖缺失后执行 `npm ci --prefix control-plane --ignore-scripts --no-audit --no-fund`，没有改依赖声明/锁文件。

| 命令 | 最终实际结果 |
|---|---|
| npm exec -- vitest run --config server/resources/vitest.config.mts | **2 文件、41 passed；1 文件、39 skipped**。41=37 资源业务 + 4 既有修复回归；39=37 共享 PG + 2 PG 专属 |
| npm exec -- vitest list --config server/resources/vitest.config.mts | 实际列出 41 项可运行测试；缺环境 skip 的 PG 不在 list 输出，未冒充其已执行 |
| npm run typecheck | 通过，包含新增生产代码和真实 PG 测试类型 |
| npm exec -- biome check server/resources | 10 源码/配置/脚本文件通过，无修改；此前 --write 应用格式 |
| npm run check:imports | 公共 54 源文件、DB 29 节点和 8 正反检查通过 |
| npm run build | 最终类型构建通过，不代表生产装配/镜像通过 |
| node server/resources/run-pg.mjs | **退出 1**，明确 TEST_DATABASE_URL 缺失，PG 未运行 |
| git diff --cached --check | 代码提交前通过 |

最初一次 tsc 误在仓库根执行，npm exec 选到了非 TypeScript 的 tsc 包并失败；改在插件目录使用已锁定 TypeScript 后通过。
没有因此修改仓库依赖或锁文件，也未将失败隐去。没有重复无关全仓测试/环境门禁。

37 项覆盖幂等、并发 prepare、授权/路径、序号耗尽、挂起/迟到/重启、发送结果回滚、取消前未发送、权威证据与错绑定、观察漂移、只读传播、fresh 内容变化/不安全路径、快照替换、旧 Run、重复 seal/verify、恢复释放竞争、事务回滚、Task/Resource 验证竞争、T1 实际 accept。
共享 fake 测试不证明真实 PostgreSQL 行锁或 AFS 持久化安全。

### Claude 最终环境验收

**TEST_DATABASE_URL 缺失，真实 PG 执行数 0。** 提供专用 PostgreSQL 13+、CREATEDB、pgcrypto 环境后，在插件目录执行：

```text
node server/resources/run-pg.mjs
```

预期实际运行 39 项。每例复用 F0 createTestDatabase 创建随机隔离库，并按库名/OID/owner 验证后清理；没有清表/清队列或迁移输入 URL 的既有数据库，没有 PGlite。
双连接用例通过 pg_blocking_pids 观察真实 Task 等待；另一连接确认未提交 Resource/Command/Event/pg-boss job 不可见。
另有真实 pg-boss 入队后的回滚检查；尚未运行，不将源码准备视为通过。

独立 review 重点：单协调员资源布局与 T4 路径、可信 owner 装配、发送决定崩溃窗口、证据关联与时间假设、保守 create 恢复、内部记录保留、T1 CAS、lease/未知占位及竞争结果。
待 A0/A1 实现后再验证真实永久失效/所有迟到 worker、撤权恢复、对象/物理路径绑定、不可变 snapshot、别名/打开句柄、安全字节读取与 BYOI 认证。
真实 Runtime/AFS、统一 Q1 属性测试、跨包装配、Docker/Web、G0～G5/发布仍未完成。本交付不能替代这些门禁。

代码与本追加报告提交后停止编辑；依据已核验的人类跨会话授权仅向主对话上报一次，并立即结束。由主对话确认 idle、核对并集成后推进 T4，本任务不自行派发。
