# D1 coding handoff

日期：2026-10-27（Asia/Shanghai）。WP D1；task `01a173ad-3a43-7d03-a9d3-41b076fce379`。

- coding_status: **complete**
- acceptance_status: **pending_review / pending_environment**
- Worktree: `C:/Users/cn-yongxu02/.codex/worktrees/09aa/agent-platform`
- Branch: `codex/teamwork-d1`
- base_sha / 消费的现行 plan_commit: `35e4e8799d06d6f97a11817345fa760ed0e7cbfd`
- code_head: `1b8677508b82bbb7f2c560a80efad767cb23d482`
- 最终 head 是包含本报告的后继文档提交，由完成回报给出完整 SHA，避免自引用。
- contract_commit: `509b340edd7c6ed3fd98cc075c22b288967a4acb`；F0 后续交付 `6d9f406e04672851106edd1a7fbff41754c8386e`。
- F1: `25d441cb4f02cce737f0868ebb27327e4080157a`；F2: `46aa8a1e37426d7a10b308a98d54411fa549834e`。
- R0: `26b42bbe59029fb7f5bc77ade45cdf669077a24a`，probe 契约 `768c8b67e78819aef5be3430c81d0d9f81b88925`。以上代码均已在 base 中。

按 07 文末现行规则先编码、后统一环境验收。前两轮只读准备无产品改动，本次从干净 detached 基线建立本包分支，没有重置或修改其它 checkout。开工确认 150 号 SQL 不存在。未修改集成分支、公共 schema/ports、F1 fake、依赖声明/锁文件、迁移加载器或生产注册。未 push、建 PR、部署或启动其它 task/子 Agent。

## 文件和实现

新增 `control-plane/migrations/150_teamwork_domain.sql`：11 张独立 `teamwork_v3_*` 表，覆盖 Task、WorkItem、Run、Resource、Command、Event、SessionBinding、Artifact、Input、PluginSettings 和持久队列幂等 receipt。没有 Preview 数据迁移，也不依赖尚待 P1 交付的 149。平台 owner/workspace/session/execution 身份通过受信任调用方校验，领域内 task/item/run 关联用外键约束，不绑定旧 Preview 或新建 Core 执行表。

新增 `plugins/teamwork/server/db/`：

| 文件 | 职责 |
|---|---|
| tx.ts | createWithTx(pool)，注入 Pool.connect；BEGIN/COMMIT/ROLLBACK、finally release、失败回滚时销毁连接；已完成 Tx 的 query/executeSql 拒绝使用 |
| index.ts | createRepos(pool)，完整实现冻结 Repos；按 owner 查询/锁 Task、Settings 行锁、版本/seq/op_id 条件写、事件和命令幂等、Session 绑定、Artifact/Input 存储 |
| work-items.ts | WorkItem 基础读写与版本 CAS；不实现 DAG/成员规划/验收工具，留 M1 接管 |
| queries.ts | 七列分页与筛选总计、详情、进展和 badges；统计 Task 与 Run 分离 |
| queue.ts | createQueue(boss)，导出 RECONCILE_QUEUE；持久 dedupe receipt + pg-boss send 均使用同一 Tx，not_before 转为 startAfter |
| sql.ts | schema 校验后的参数化行存储、JSON/日期转换、分页与唯一竞争 savepoint；不创建连接 |
| tx.test.ts / queue.test.ts | 7 项无需 PG 的事务边界与队列 adapter 测试 |
| repos.pg.test.ts | F0 真实 PG harness + F1 reposContract 的 13 项共同测试，另加 5 项真实 PG 测试 |
| vitest.config.mts | 本包显式测试入口，发现 db 同名测试；不改 F0 公共配置 |

关键约束：

- 协调员活动槽按 Task、成员活动槽按 WorkItem 建部分唯一索引；queued/starting/running/waiting_input/**unknown** 全部占位。dispatch_key/execution_id 全局唯一。
- Resource 的 NULL workspace 与非 NULL workspace 各自建立部分唯一索引；released 仍占当前槽，orphan/replaced 历史排除。resources() 保留历史，T3 汇总时应排除被替换记录。
- Task/WorkItem/Resource/Settings 保存要求新 version 为 expected + 1；条件更新仍匹配数据库旧 version。Run 匹配旧 applied_exec_seq，拒绝 seq 回退、终态状态回退、已绑定 execution 身份改写、已写 outcome 时间改写。Resource 同时匹配 op_id（NULL-safe）和 version。
- insertRun 唯一竞争返回 false；saveRun/saveResource 唯一竞争通过 savepoint 恢复事务后返回 false，避免留下 aborted transaction。
- Command claim 使用 ON CONFLICT；save 保留 scope/request/hash/actor 身份及已完成响应。授权先于 getCommand/replay 属 T1，仓库不推断调用者授权。
- Event ID 为 bigint identity，返回十进制字符串；同 Task 分配前取 Task 行锁，防止同任务较新已提交事件越过较早未提交事件。去重重放返回原事件。
- Session 既有绑定不可改 task/item/workspace/role，只更新 current_run_id。Input 按 Task 消费，已消费项不改绑其它 Run。
- PluginSettings 在首次 getSettings 事务内用 ON CONFLICT 建立 active/version 0 单例；start/drain 必须调用 getSettings(tx,true) 锁同一行。
- 队列 receipt 保留 dedupe_key 和规范化 JSON job，重复相同 job 返回 null，改变 payload 报错；receipt 和真实消息一起提交/回滚。队列创建、启动、worker 注册由装配层负责。

## 下游使用与边界

```ts
import { createRepos, createQueue, RECONCILE_QUEUE } from './db/index.js'

// hostPool / hostBoss 是装配层已创建和启动的连接、队列实例。
await hostBoss.createQueue(RECONCILE_QUEUE)
const repos = createRepos(hostPool)
const queue = createQueue(hostBoss)
await repos.withTx(async (tx) => {
  // 先按可信 owner 查 Task/锁定，再做命令幂等和业务写入。
  // 所有数据库调用和 queue.enqueue 使用同一个 tx。
})
```

withTx 使用 PG 默认 READ COMMITTED，不自动重试，不把网络动作包入数据库事务。Tx 回调必须 await 所有数据库操作，不并行发起嵌套 savepoint 操作。事件、命令、Run 业务转换仍由 T1/T2/T5 组合；本包不提供隐藏状态机。

allowed_commands 保持空数组，与 F1 的基础 repo 一致；T1 查询/路由层根据业务状态与可信 actor 补齐，不由存储层复制状态机。分页沿 F1 的数字 offset cursor（总数为筛选总数）；事件按数字 ID 顺序，其它实体按稳定 ID 顺序。详情与 board 的 snapshotVersion 是数据库事务 ID 形式的 opaque snapshot 标识（Task.version 单独保存在 task 字段）；serverTime 来源于数据库。多语句查询使用 READ COMMITTED，不能声称跨查询的可重复读快照；业务 SSE 后应重新获取快照。

## 实际自检

Node 24.11.1，插件 Vitest 4.1.12，pg-boss 12.18.1，@types/pg 8.20.0。只按现有锁文件安装 plugins/teamwork、internal/types 和 control-plane 依赖。没有启动数据库、Docker、Runtime 或 AFS。

以下命令在 `plugins/teamwork` 执行：

| 命令 | 实际结果 |
|---|---|
| npm run typecheck | 通过，含 D1 及真实 PG 测试类型；依赖安装尚在进行时的首次尝试失败于缺 zod，安装完成后重跑通过 |
| npm exec -- vitest run --config server/db/vitest.config.mts server/db/tx.test.ts server/db/queue.test.ts | **2 文件、7 项通过**；注入连接/队列记录型单测，不是真实数据库 |
| npm test -- test/contracts/repos.test.ts | **1 文件、16 项通过**；F1 内存 repo/fake 队列契约与补充测试，不是真实 PG |
| npm exec -- vitest list --config server/db/vitest.config.mts server/db/repos.pg.test.ts | **发现 18 项**（13 shared + 5 PG-specific），只验证导入/发现，未执行 hooks/连接或测试 |
| npm run check:imports | 通过：36 个公共源文件，29 个数据库边界依赖节点，8 个正反边界检查 |
| npm run build | 通过；最终事件行锁改动后再次通过 |
| node node_modules/@biomejs/biome/bin/biome check server/db | 10 个文件通过；此前格式/单个无插值模板字符串 lint 已修复 |
| git diff --cached --check | 提交前通过 |

**TEST_DATABASE_URL 不存在，真实 PG 执行数为 0。** 未重复启动已知不可用环境，不把发现用例、mock 单测、类型检查或构建视为 PostgreSQL/migration 验收。

## Claude 环境验收与集成注意

先提供符合 `control-plane/test/teamwork/README.md` 的专用可销毁 PostgreSQL 13+，具备 CONNECT/CREATEDB、自建库清理、pgcrypto 创建权限；通过 shell/CI secret 注入 TEST_DATABASE_URL，不能使用生产 DATABASE_URL。需要安装上述三个包的锁定依赖。F0 setup 会创建每文件独立随机库、调用原迁移加载器应用实际 SQL，再清理本次库；D1 不实现第二套 loader。

从 `plugins/teamwork`：

```text
npm exec -- vitest run --config server/db/vitest.config.mts server/db/repos.pg.test.ts
```

预期 18 项执行通过。必须记录 PostgreSQL 版本、隔离库身份、SQLSTATE、实际锁等待及 cleanup；失败需保留脱敏证据，不能用 PGlite 或 fake 替代。两个 race 场景用独立 backend PID 和 pg_blocking_pids 屏障，非固定 sleep。额外可见性场景从另一连接观察未提交 Task/Event/真实 pg-boss job，并验证回滚、提交和 fetch；共享套件也验证 rollback/partial unique/version/seq/op_id/unknown。

公共配置接入差异：现行插件 vitest.config.ts 只扫描 test/**/*.test.ts；默认 npm test **不会执行 D1 db 测试**。本包提供上面的可执行配置解决定向测试，未越权修改公共 runner。INT 后续统一测试时应将此命令纳入门禁，或由配置 owner 扩展公共发现规则并保持真实 PG 独立环境边界。

其它独立复核：真实 migration 150 应用与回滚、FK/索引、命令授权先于重放、同任务事件锁次序、Run/T2 投影职责、Settings 生命周期竞争、资源替换汇总、队列 receipt 保留策略和高数据量查询。F1 fake 对某些写入较宽松（例如不强制 version + 1），不得以 fake 通过替代真实仓库约束；需要扩展共享测试时由 F1 owner 修改，本包未改 fake。

当前无已知阻断后续编码的公共类型缺口；真实 PG、统一独立 review、Q1 属性测试、Runtime/AFS、镜像/Web/生产切换门禁均未验收。本包不宣告 done/G0/G2 或发布。完成最终提交并发送一次主对话回报后停止代码工作，由 INT 确认 idle 后串行推进。
