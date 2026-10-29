# T2 coding handoff — contract blocker, implementation incomplete

日期：2026-10-28（Asia/Shanghai）。WP T2；chat ID
`01a17da5-c77f-7701-b54a-b14fadf6aa98`。

- coding_status: **blocked_contract / incomplete**，不是 complete。
- acceptance_status: **pending_review / pending_environment**。
- worktree: `C:/Users/cn-yongxu02/.codex/worktrees/7092/agent-platform`
- branch: `codex/teamwork-t2`
- base / 消费的现行方案后继: `4572cc068a7c86919d58521f6443725ffb590c8a`
- reproduction_code_head: `bdcd493449296a0ba81e3081f075225adbc4dd43`
- 最终 head 为本报告的后继提交，由一次性上报给出，避免自引用。
- 已集成依赖：T1 code `a6da48616e5f446c267d9c799a3ee0e5b82c1492` / 交付 `4572cc0`；
  D1 code `1b8677508b82bbb7f2c560a80efad767cb23d482` / 交付 `6be3075`；
  F1 `25d441cb4f02cce737f0868ebb27327e4080157a`；F2 `46aa8a1e37426d7a10b308a98d54411fa549834e`；
  R0 `26b42bbe59029fb7f5bc77ade45cdf669077a24a`；F0 contract
  `509b340edd7c6ed3fd98cc075c22b288967a4acb` / 交付 `6d9f406e04672851106edd1a7fbff41754c8386e`。

已读取 README、02/03/04/06/07、T1/D1/F1 报告及实际 schema、ports、T1 state machine、D1 CAS 和 F1 execution fake。
按 07 文末先编码后统一验收规则执行；此处是已复现的接口能力缺口，不是等待旧 done 门禁或缺少真实运行环境。

## 交付范围

只新增 `plugins/teamwork/server/run-lifecycle/{contract-gap.test.ts,vitest.config.mts,tsconfig.json,README.md}`
及本报告。复用 F1 FakeExecution、FakeError，没有复制 fake 或实现隐藏业务状态机。

**RunLifecycle 的六个生产方法尚未实现，工厂尚不存在，不可装配。** 本次提交是可执行的阻断证据，
不是 T2 实现或完整定向自检。未加 NotImplemented 入口、合成执行事实或不安全自动重放。
没有修改公共 schema/ports、T1/D1/F1、全局 runner、生产入口、集成分支或主 checkout。

## 已复现的阻断

冻结 `ExecutionPort.dispatch` 是当前唯一取得新 execution ID 的入口；输入没有调用方预分配 ID。
`get / interrupt / resolve / subscribe` 都要求已知 execution_id。Run 初始 execution_id/session_id 均为 null。

首次 dispatch 存在两个合法历史：

1. 受理前暂时失败：调用者收到 503，Core 没有执行。
2. 已受理并运行，但 ACK 丢失：调用者收到相同 503，Core 已有 running 执行。

F1 `dispatchScript.fails` 和 `loseNextAck` 分别复现这两个历史。T2 的持久 Run 只知道 dispatch_key，
`GetExecutionInputSchema` 不接受按 key 查询。不能猜测 fake 的自增 execution ID；测试中的 `execution-1`
仅用于白盒证明确有执行，不是业务算法。

再调用 dispatch 不能替代只读恢复：若第一个历史发生后 pause/cancel 已提交，再派发就可能首次启动执行。
F1 现有 ACK 测试通过重复 dispatch 找回 ID，仅证明其幂等 happy path，不能满足本次禁止不明执行自动重放的约束。
即便先保存一个 pending CommandRecord，也只能记录不确定性，不能获得执行身份或完成按目标中断/人工 resolve。
将 Run 强行写 unknown 也不能解决缺 ID；凭本地合成 ManagedExecution 投影则伪造了 Core 事实和 seq。

因此，在现有冻结接口下无法同时完整满足：首次派发 ACK 丢失后的安全恢复、取消交错、定向中断、
人工两步 resolve，以及不自动重放。这不是 P1 尚未实现的问题，F1 上已可复现。

## 建议的最小契约修订（需要契约 owner 决定并冻结）

建议新增一个 Core **无执行副作用的持久预登记方法**，例如 `ExecutionPort.prepare`，而不是让 T2 直连 Core 表：

1. 以 dispatch_key、owner、workspace、caller 和预期 runtime 实例为输入，允许提供既有 session。
   原子地预登记 execution 并建立托管 Session 绑定，返回稳定 execution/session 身份及带 seq 的 queued 事实；
   绝不发送 runtime turn。身份参数变更返回冲突，授权先于同 key 重放。
2. prepare 的 ACK 丢失可安全重入，重复调用只返回同一预登记事实，不产生 turn；完成投影提交后才调用 dispatch。
   现有 dispatch 对已预登记 key 使用同一 execution/session；它不得另建身份或使已 fence/终态 key 重新执行。
3. Core interrupt 必须能取消/阻断尚未发送的预登记执行，与未来 dispatch 原子竞争；先取消后迟到 dispatch 不能启动。
   dispatch ACK 丢失后，T2 使用已持久 execution_id 读取事实，不重新 dispatch；404 继续保持占位，不推断未执行。
4. F0 同步 schema/port，F1 同步 fake 与共有契约测试，P1 实现上述持久及 fence 语义；只冻结接口和 fake 即可恢复 T2，
   不需要提前实现 P1 的真实 Core。T2 继续保持唯一投影和已有 D1 存储接口。

这只是修订建议，不是已经冻结或已经实现的 API。也可由 owner 选择按 dispatch_key 的权威查询/人工 fence 方案，
但必须覆盖“没有可查询记录、旧调用仍可能迟到受理”的窗口；单加查 key 后返回 null 不足以证明安全停止。
不得将修订私下藏在本包回调中，绕过冻结 ports 或只给测试添加接口。

## 实际检查与运行方式

目录 `plugins/teamwork`，使用现有 lockfile 依赖：

| 命令 | 实际结果 |
|---|---|
| npm exec -- vitest list --config server/run-lifecycle/vitest.config.mts | 发现 1 文件、2 项复现用例 |
| npm exec -- vitest run --config server/run-lifecycle/vitest.config.mts | 1 文件、2 项通过；只证明契约缺口 |
| npm exec -- tsc --noEmit -p server/run-lifecycle/tsconfig.json | 通过，覆盖复现测试及其直接导入的冻结类型/F1 依赖 |
| npm exec -- biome check --write server/run-lifecycle | 3 文件通过，修正 1 处导入顺序 |
| git diff --cached --check | 复现代码提交前通过 |

默认插件 `npm test` 不发现本目录，必须使用上面的局部配置。未修改全局 runner，没有 passWithNoTests。
没有生产实现变更，未宣称插件全量类型检查、生产构建或 RunLifecycle 功能 suite 已通过。

TEST_DATABASE_URL 缺失；真实 PostgreSQL 执行数为 0，未准备完整 T2 PG 契约套件，未回退 PGlite。
后续必须补齐生命周期功能测试、F0 harness/D1 的 PG 用例，以及本次任务要求的所有定向竞态覆盖。
Runtime/AFS、500-seed Q1、跨包装配和 Claude 独立验收均未执行。

首次创建分支因共享 Git 元数据目录写权限被拦截，经平台审批成功创建。
2026-10-27 安装 internal/types 依赖曾因审批服务用量限制未执行；没有绕过审批。
用户在 2026-10-28 明确“继续”后，安装和上述检查均获执行；无未解决的权限阻断。

## 恢复与 T5 消费约束

契约 owner 修订完成后，仍由 T2 在本分支继续实际六方法实现，不把本次阻断证据当成已完成模块。
实现时须遵循 T1 的 Settings→Task 锁序；Task/WorkItem 与 Run 业务变化先锁同一个 Task；
ExecutionOwner 固定 `{owner_id: task.owner_id, owner_ref: task.id}`；T1 retry 在保存 Task 的新 epoch 之前调用 claim，
必须按实际调用前置设计，不错误拒绝该事务内新 Run。

T5 目前**没有可消费的 T2 工厂**，不能以此报告推进集成。后续仍由 T5 负责总体 reconcile、控制意图优先和补扫，
T3 负责资源动作、T6 负责生命周期 guard；本包未提前实现这些职责或 M2 编排。

完成此报告提交并一次性上报后停止代码工作。主对话应先处理本契约阻断并恢复 T2，不能将本包标 complete/done
或按“完成后派发 T3”的条件自动推进。未启动子 Agent/其它 task、未 push/PR/合并 main/部署。

---

## 2026-10-29：3.2.2 修复基线上的实际实现交付（当前状态）

**上文是 2026-10-28 的历史阻断记录，原文保留；本节记录修复后新的交付，不改写历史检查结果。**

- coding_status: **complete**；状态 **in_review**。
- acceptance_status: **pending_review / pending_environment**，不是 done 或发布。
- WP / task: T2 / `01a17da5-c77f-7701-b54a-b14fadf6aa98`。
- worktree / branch 沿用本报告开头的 7092 / `codex/teamwork-t2`。
- 本次 base: `ea0ba8ccbf72404f2a4f59231112a94fd85a0bba`。
- 现行 plan / contract 修订: `fd536493290552cb47e68c7579c193ecca3527a7`，3.2.2-draft；
  准备接口交付报告包含在本次 base。T1/D1/F1/F2/R0 依赖仍包含在 base 内。
- 本次 code_head: `36c9dde37c95145486fffebeee85b3e31edb270f`。
- 最终 head 是包含本追加节的文档提交，完整 SHA 在一次性上报中给出。

原分支干净后 ff-only 到修复基线；中途用户中断后按明确恢复指令继续。没有 reset、覆盖主 checkout、
修改集成分支、子 Agent、其它 task、push、PR、合并 main 或部署。

### 工厂与实现

新增 `plugins/teamwork/server/run-lifecycle/index.ts`，导出
`createRunLifecycle({repos,execution,queue,clock,lifecycle,ownerId,buildInput})`，完整实现冻结的
claim/project/applyOutcome/dispatch/interrupt/resolve。未修改公共 ports/schema、F1 fake、T1/D1 或生产注册入口。
原 contract-gap.test.ts 保留修复后的三项回归，本次没有再次改变其测试语义。

`ownerId` 必须是 Host 认证或持久 job 提供的可信 owner scope，工厂按 owner 创建；不可在多用户之间共享可变 owner。
I1a 可按请求/job scope 装配 T1 StateMachine 和本工厂。所有方法在读取内部持久记录前检查并锁定同一个 owner Task。
ExecutionOwner 始终是 `{owner_id: task.owner_id, owner_ref: task.id}`。

`buildInput(task,run)` 是装配层的可信初始 prompt/目标实例/可选显式 Session 提供函数，只返回冻结 PrepareExecutionInput
对应字段，不启动 turn；T2 填入 workspace/key/caller/owner。该函数在事务外执行，其输入输出在短事务重新校验后
持久冻结。它不是新公共 port，也不要求提前实现 P1；Host/T4 的实际内容生成与实例解析留给装配层提供。

- claim 仅接受 pristine queued、新 attempt 和正确 Task/WorkItem 关联；活动唯一约束仍包含 unknown。
  普通 claim 对齐持久 epoch；对 T1 retry 的明确调用时点，允许已应用、可安全重试终态在 blocked(execution_failed)
  下创建 epoch+1 的新 Run，再由 T1 在同事务保存 Task。旧 Run 永不覆盖。
- project 是现有 Run 执行字段的唯一写入者，核验完整身份；允许首次 prepare seq=0 绑定，之后旧/重复 seq 忽略，
  终态吸收包括更高 seq 的相反终态。Session 绑定不会被旧 attempt 抢回。Core 文本结果不被伪造为 Submission。
- applyOutcome 在同事务更新 Task/WorkItem 业务结果、outcome_applied_at、Event 与 Queue；失败全部回滚。
  coordinator 成功不会自动 done/in_review；成员结构化报告仅 submitted，缺报告 blocked，不提前实现成员验收/编排。
  submit_review/control_intent/result_run_id、waiting_resource 及其它资源阻塞保持其所属包职责。
- dispatch 先提交原始 prepare 输入，再调用无 turn 的 Core prepare，再提交 execution/session 绑定，最后提交发送决策后
  调用 Core dispatch。自动生成的 Session 只用于领域绑定，原输入省略 session_id 时始终省略，不改变冻结指纹。
- interrupt 始终按原 execution/key/runtime 定向执行；prepare ACK 丢失且取消已提交时，按持久输入恢复身份再 fence。
  delivered 只投影 Core 返回事实，不被当成本地已停止。
- resolve 消费 T1 持久 pending_resolution，事务外调用 Core，再由唯一投影和 outcome 事务收敛；
  request/actor/evidence/time 在重入时稳定，不用当前时间替换。ACK 丢失、重复与乱序不会覆盖旧终态或重复后果。

### 持久恢复与锁序

复用 Repos 的 CommandRecord 存储不可变内部记录，scope 为 `teamwork:run:<run-id>`，与 T1 用户命令 scope 分离：
prepare 记录原始完整输入；dispatch 记录已提交的发送决定及 execution_id；dispatch-uncertain 记录观察不到确认结果的证据。
没有进程缓存、额外数据库表、影子 Core 状态机或兼容派发路径。这些记录是恢复必需数据，在 Run 仍可访问期间不能清理。

dispatch 记录一旦提交，后续调用仅按持久 execution_id 查询，不能重发旧 key；提交发送决定后、真正 I/O 前崩溃也采取同样策略。
null/404/租约到期不作为未执行证明。若尚无 Core unknown 事实，Run 可保留 queued，但仍占活动唯一槽，Task 记录 execution_unknown
阻塞和审计唤醒；T5/人工可以继续观察或定向 interrupt/fence。不会为了释放槽位捏造本地执行事实或 seq。

只有 failed、retryable + definitely_not_sent、not_sent/fenced 且非人工 resolution 的事实允许安全重试，
attempt 1/2/3 分别持久计划 10/30/120 秒；后续无自动时间。T5 负责创建新 Run/key，不由 T2 自动重派旧 Run。

每个组合写入都先锁 Task；claim/project/applyOutcome 不在锁 Task 后申请 Settings。dispatch admission 先 Settings→Task，
再调用注入 LifecycleGuard。Task/WorkItem 新 version=expected+1，Run CAS 使用旧 applied_exec_seq；数据库操作逐个 await。
Core prepare/get/dispatch/interrupt/resolve、输入生成均不持 DB 事务。外部动作前后重查 epoch/control，最后的发送/取消窗口
依赖已经冻结的 Core 原子 fence，真实实现仍由 P1 负责验证。

### 实际自检（目录 plugins/teamwork）

| 命令 | 本次结果 |
|---|---|
| npm exec -- vitest run --config server/run-lifecycle/vitest.config.mts | **2 文件、32 passed；1 文件、30 skipped**。32=29 生命周期用例+3 prepare 修复回归；30=29 共享 PG 用例+1 双连接可见锁等待用例 |
| npm test -- test/commands | **5 文件、40 passed；1 文件、21 skipped**（T1 PG）；T1 未修改 |
| npm run typecheck | 通过，含生产工厂与真实 PG 测试类型 |
| npm exec -- biome check server/run-lifecycle | 8 源码/配置/脚本文件通过，最后无修改 |
| npm run check:imports | 公共 46 文件通过，DB 边界 29 节点/8 正反检查通过 |
| npm run build | 插件类型构建通过，不代表生产装配或镜像验收 |
| node server/run-lifecycle/run-pg.mjs | **退出 1**，明确 TEST_DATABASE_URL 缺失，PG 未运行 |
| git diff --cached --check | 本次代码提交前通过 |

独立 runner 的加载和发现由上述实际运行结果证明；默认 npm test 仍不发现 server/run-lifecycle，必须使用局部配置。
另执行的 vitest list 对缺环境而跳过的 PG suite 不输出用例，未把空输出当成发现成功。

初次类型检查发现 CP harness 依赖未安装，按原 lockfile 安装后通过；首轮一个断言误读 F1 Script.calls 的参数数组，
修正后通过。新增 PG 类型的格式化曾产生不被 OXC 接受的 import type-query 尾逗号，改用直接 type import 后文件加载和类型检查通过。
这些代码/测试问题均已修复，未归因于真实 PG 环境缺失。

自动审批曾拒绝包含批量清表的 PG 测试草稿写入，理由是不能确认清表目标为隔离库；该草稿没有落盘。
读取 F0 harness 后改为每个测试新建独立随机库，不写 TRUNCATE 或队列清空逻辑；安全替代实现已成功写入。
没有绕过审批，也没有未解决的权限请求。

### Claude 验收与 T5/I1a 消费

TEST_DATABASE_URL 缺失，真实 PostgreSQL 执行数为 **0**。提供 PostgreSQL 13+、CREATEDB、pgcrypto 的专用测试环境后：

```text
node server/run-lifecycle/run-pg.mjs
```

预期实际执行 30 项。每例调用 F0 createTestDatabase，只操作本次随机库，close 根据库名/OID/owner 检查后清理。
没有回退 PGlite。双连接用例观察 pg_blocking_pids，另一个连接检查未提交 Run/真实 pg-boss job 不可见；不是固定 sleep 假并发。
README 提供工厂前置、精确命令及恢复语义。PG 未运行意味着真实 CAS、行锁、migration 和 pg-boss 事务仍待环境验收。

T5 必须使用可信 job owner 创建本工厂；按控制意图优先处理 interrupt/resolve，补扫没有投影或没有应用的结果。
外部收到事实时在同一事务依次 project/applyOutcome；不要另写 Run 执行字段。安全自动 retry 采用 T1 相同的 claim + Task epoch/status
同事务模式。T3 继续负责资源恢复/释放，T6 提供 guard，T4/Host 提供输入与实例解析，M2 负责未来成员 admission/dependencies。
取消/暂停整体 Task 收尾与提交资源校验不在本模块；不会因一个 Run 停止就假装 Task 已 cancelled/in_review。

Claude 需重点复核内部持久记录保留、owner-scoped 装配、seq0 初次绑定、发送决定与网络 I/O 的崩溃窗口、Core fence 假设、
T1 retry/resolve 衔接、旧 seq/旧终态、资源意图保留及同事务后果。真实 Core/runtime/AFS、500-seed Q1 组合属性、Docker/Web、
完整跨包装配及 G0～G5 均留待后续统一验收，不宣告发布门禁通过。

本次未发现阻断编码的公共契约缺口。报告提交后停止编辑并一次性上报主对话；由主对话确认 idle、核对与集成后串行推进，
本任务不自行启动 T3。
