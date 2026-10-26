# F1 coding handoff

日期：2026-10-26。WP：F1。状态：in_review；coding_status=complete；acceptance_status=pending_review / pending_environment。本报告不宣告 G0 或任何真实环境门禁通过。

## 基线与提交

- 工作区：`C:/Users/cn-yongxu02/.codex/worktrees/05d1/agent-platform`。
- 分支：`codex/teamwork-f1`。
- base_sha / 当前方案提交：`9fe91f8f1bd7c4c40fb5aae16afcdd0e7e2f17bf`。
- code_head：`a2f7006d5fb5e6f1397ba9435e00974e832c1ce8`。本报告在后续文档提交中交付；最终分支 head 见交付消息或 `git rev-parse codex/teamwork-f1`。
- 消费 F0 代码 `f182941`、交付 `6d9f406`，均已包含于 base。F0 编码完成，环境验收待进行。
- 按 07 文末当前调度覆盖规则执行，不沿用旧版“等 Claude 验收后才编码”或“F1 交 Claude 实现”的安排。
- 只修改 `plugins/teamwork/test/{fakes,contracts,mocks}/**` 和本报告；无公共契约、生产实现、依赖声明或 lockfile 变更。
- 无 push、PR、main/集成分支修改、部署、子 Agent、其他 task 启动或消息。

## 文件与能力

以下均相对仓库根。

| 文件 | 交付 |
|---|---|
| plugins/teamwork/test/fakes/control.ts | 类型化 Script、手动异步屏障、结构化错误及分页辅助；未脚本化调用明确失败 |
| plugins/teamwork/test/fakes/clock.ts | FakeClock，仅实现 now；测试通过 advance 控制时间，不建立调度器 |
| plugins/teamwork/test/fakes/repos.ts | 完整 Repos、FakeQueue；复制事务状态、串行提交、回滚、版本/seq/op_id 条件写、活动 Run/资源唯一约束、事件去重、各分页查询、同事务队列 |
| plugins/teamwork/test/fakes/execution.ts | 完整 ExecutionPort；授权先于幂等重放、稳定身份、ACK 丢失、unknown/resolve、原 turn 问题响应、事件乱序/重复、迟到中断、终态吸收 |
| plugins/teamwork/test/fakes/runtime.ts | 完整 ManagedRuntimePort；冻结 HTTP 路由、鉴权、412、lookup/fence/interrupt、可选本地 HTTP listener、重启/registry 淘汰/迟到中断 |
| plugins/teamwork/test/fakes/afs.ts | AfsPort；可观察挂载、迟到操作、操作失效、权限撤销、只读回退、digest 漂移、脚本化 uncertain/失败 |
| plugins/teamwork/test/fakes/collaborators.ts | StateMachine、Reconciler、RunLifecycle、ContextBuilder、ResourceManager、LifecycleGuard 的全部方法和调用记录；不实现领域状态机 |
| plugins/teamwork/test/fakes/registries.ts | FakePluginGuardRegistry、泛型 FakeMcpScopeRegistry；重复注册拒绝、多 scope 匹配拒绝、异常传播、注销 |
| plugins/teamwork/test/fakes/client.ts | 完整 TeamworkClient；查询 seeded 仓库、脚本化写操作、权限变化、事件/连接注入与退订 |
| plugins/teamwork/test/fakes/index.ts | Node 测试入口导出；浏览器测试应直接导入 client.ts，避免带入 Runtime 的 node:http |
| plugins/teamwork/test/mocks/fixtures.ts | 经冻结 schema 校验的 Task、Run、WorkItem、Resource、TaskDetail fixture builders |
| plugins/teamwork/test/mocks/api.ts | 七状态 fixture、unknown、待验收提交、allowed_commands；fetch-compatible API 与 SSE adapter，409/分页/输入/问题回答 |
| plugins/teamwork/test/mocks/index.ts | UI fixture/API mock 导出 |
| plugins/teamwork/test/contracts/{repos,execution,runtime}.contract.ts | 可复用 contract suites；由下游提供每例独立的 adapter 和清理函数 |
| plugins/teamwork/test/contracts/{repos,execution,runtime,support,ordering}.test.ts | 自测、故障窗口、HTTP loopback、API/SSE 与 500 组编号事件顺序场景 |

所有 port 类均显式 implements 冻结接口。测试控制方法只控制 fake，不新增公共业务接口。Script 的每个方法可安排 returns/fails/hold/next；默认拒绝未脚本化调用，避免把未实现领域行为伪装成成功。

## 实际自检

运行环境：Windows PowerShell，Node v24.11.1，npm 11.6.2；插件锁定安装实际 Vitest v4.1.12。只安装插件与 internal/types 既有 lockfile 依赖，未升级依赖。

以下命令在 `plugins/teamwork` 执行：

| 命令 | 结果 |
|---|---|
| npm run typecheck | 通过，包含 test 目录 |
| npm test -- test/contracts | 5 个文件、50 项测试通过；其中一项执行 500 组确定性编号顺序，失败携带 seed/trace |
| npm test | 7 个文件、62 项通过，包含 F0 基础测试 |
| npx --no-install biome check --write test/fakes test/contracts test/mocks | 最终通过；21 个源码文件无剩余问题 |
| npm run check:imports | 通过；25 个公共源码文件；数据库边界 5 个依赖节点、8 个正负检查 |
| npm run build | 通过；类型构建，不代表生产装配或镜像验证 |

根目录 `git diff --cached --check` 通过。本 worktree 没有根 node_modules/knip，也没有生成的 `.husky/_/pre-commit`；未修改或禁用 hooks，未声称全仓 knip 已执行。F1 修改范围的 Biome 已单独执行。

首轮发现 Runtime 测试将 dispatch 对象用于严格 target schema（9 项失败），已修正测试输入而未放宽 schema；随后修正 guard/ownership 测试类型及参数重赋值 lint。最终全部适用自检通过，没有把实际失败记作环境缺失。

## 使用示例

示例相对 `plugins/teamwork/test/contracts`：

```ts
import { FakeClock } from '../fakes/clock.js'
import { InMemoryRepos, FakeQueue } from '../fakes/repos.js'
import { taskFixture } from '../mocks/fixtures.js'

const clock = new FakeClock()
const repos = new InMemoryRepos(clock)
const queue = new FakeQueue(repos)
await repos.withTx(async (tx) => {
  await repos.insertTask(tx, taskFixture())
  await queue.enqueue(tx, {
    task_id: 'task-1', owner_id: 'owner-1', reason: 'command',
    dedupe_key: 'start-1', not_before: null,
  })
  // 此时 queue.messages 仍为空；抛错会同时回滚任务和队列。
})
```

```ts
import { FakeResourceManager } from '../fakes/collaborators.js'
import { FakeRuntime } from '../fakes/runtime.js'
import { runtimeInput } from './runtime.contract.js'

const resources = new FakeResourceManager()
resources.prepareScript.returns({ state: 'uncertain', resources: [], evidence: null })
const runtime = new FakeRuntime()
const held = runtime.beforeDispatch.hold()
const pending = runtime.dispatch(runtimeInput())
await runtime.fence({ dispatch_key: 'key-1', expected_runtime_instance_id: runtime.instanceId })
held.resolve() // pending 将拒绝，证明 fence 先于受理生效。
await pending.catch(() => {})

// F2 如需真实 HTTP transport：
const server = await runtime.listen() // 随机端口，仅绑定 127.0.0.1
// Authorization: Bearer <runtime.token>，以 server.url 为 base URL。
await server.close()
```

```ts
import { sevenStateClient, createApiMock } from '../mocks/api.js'
import { FakeError } from '../fakes/control.js'

const client = await sevenStateClient()
client.commandsScript.fails(new FakeError(409, 'version_conflict'))
const fetchMock = createApiMock(client)
const snapshot = await fetchMock(new Request('http://fake/api/teamwork'))
client.setConnection('disconnected')
client.setConnection('connected') // 消费者重新拉快照，不自动补造业务状态。
```

D1 复用 `reposContract(name, setup)`：setup 返回 `{repos, queue, jobs, close}`，jobs 读取已提交队列中的 ReconcileJob，close 清理本例资源。真实适配器必须注入 F0 harness 的独立测试库连接，不能引用 CP 全局 pool。每例初始化隔离数据；测试使用 task-1/owner-1/workspace-1 等固定 fixture 身份，如数据库关联平台身份，setup 负责在测试库建立这些前置。

F2 复用 `runtimeContract`，将 HTTP 错误转换为含 status 的错误。P1 可复用 `executionContract`。这些共享套件只覆盖公共基础语义，不能替代 F2/Q1 的完整发布门禁。

## 模拟边界与最终 Claude 验收

- 内存事务串行执行、深拷贝隔离，不模拟 PostgreSQL 行锁/MVCC/死锁，也不执行任意 SQL；嵌套 withTx 不支持。FakeQueue 通过当前 tx.db 写入事务副本，只识别自己的测试命令，拒绝外来或已结束事务。真实 pg-boss SQL/多连接原子性待 D1/Q1 + F0 harness 验收。
- Repos 的 schema/CAS/存储约束不是命令授权、DAG 业务规则或完整 RunLifecycle。getDetail 的 allowed_commands 默认空；UI fixture 显式配置示例命令；写操作必须由测试脚本设定，不运行隐藏业务状态机。
- FakeExecution 与 FakeRuntime 独立，不偷接尚未实现的 Core。HTTP loopback 通过只证明 fake transport；未运行 Claude/Codex/Goose/DSH 真实 runtime。
- FakeAfs 的当前只读观察不能证明挂起旧 mount 失效；只有显式 invalidateOperation 才阻断该迟到操作。时钟推进与慢调用屏障可供 T3 测试续租，但真实续租、mount probe、fuse/AFS 权限传播仍需环境验证。
- 500 组顺序是 fake 自测；不计作 Q1 的真实领域并发属性门禁。最终评审需针对统一集成 head，补真实 dispatch/interrupt/resolve 与 reconcile/command 并发场景及失败种子证据。
- FakeMcpScopeRegistry 接收冻结泛型 TServer；消费者传其 recording server。注册的工具集合/通用 call_agent 隔离须由 T4/P2/I1b 验证，registry 不伪造 MCP SDK。
- API mock 表达的是示例数据与脚本，不是生产进展。业务 SSE 断线后关闭流并退订；没有实现真实服务器身份认证、浏览器看板或后台 worker。

待 Claude/后续工作包提供：专用 TEST_DATABASE_URL（CREATEDB、pgcrypto 权限）、真实 pg-boss、四种 Runtime 服务及认证、真实 AFS/probe、完整 Web/Host 和 Docker 环境。按 F0 harness README、F2 runner 以及各后续 WP 的命令执行。当前未验证这些环境项、普通 Chat/AgentCall 回归、生产切换或 G0～G5。

无已知阻断下游编码的公共契约问题。完成本地交付后停止，等待 INT 串行调度，不自行启动 F2。
