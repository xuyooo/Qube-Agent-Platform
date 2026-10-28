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
