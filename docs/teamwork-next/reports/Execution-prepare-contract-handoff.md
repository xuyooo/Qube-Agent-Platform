# Execution prepare contract handoff — 3.2.2-draft

日期：2026-10-28（Asia/Shanghai）。单一契约修复包，复用 F0 task `01a17161-a3a4-7f73-bcb3-a3666d3a4dc0`。

- coding_status：**complete**；状态 **in_review**。
- acceptance_status：**pending_review / pending_environment**。本包不是 P1 真实持久 Core 安全验收。
- worktree：`C:/Users/cn-yongxu02/.codex/worktrees/3d29/agent-platform`；branch：`codex/teamwork-f0`。
- 原 head：`9fe91f8f1bd7c4c40fb5aae16afcdd0e7e2f17bf`，确认工作区干净、祖先关系成立后 ff-only 对齐，没有 reset/覆盖。
- base / plan decision：`afba63b07cde99ce7ab6d2556185cf798302f634`，含 08 决策及 T2 阻断证据 `9acf9df`。
- code / contract / plan commit：`fd536493290552cb47e68c7579c193ecca3527a7`。
- 最终 head 为本报告的文档后继提交，完整 SHA 见一次性上报及最终回复，避免自引用。
- 集成分支只读核对仍为上述 base。05、F0/F1/T1/T2 历史报告保留，没有修改原 checkout、集成分支或生产入口。

## 完整变更范围

代码 9 个文件：

1. `internal/types/managed-execution.ts`：PrepareExecutionInput、非空身份 PreparedExecution、ExecutionPort.prepare；Core dispatch 强制 execution_id；RuntimeDispatchInput 独立逐字段 strictObject；新增 JSON schema 导出。
2. `plugins/teamwork/test/fakes/execution.ts`：两阶段登记/派发、规范化输入指纹、授权重查、Session 身份与运行占用分离、原子 fence 模拟、故障/屏障注入及 acceptedCount。
3. `plugins/teamwork/test/contracts/execution.contract.ts`：供 P1 adapter 复用的 prepare/dispatch/权限/冲突/fence 套件。
4. `plugins/teamwork/test/contracts/execution.test.ts`：ACK 丢失、双向竞争、旧 seq/终态、实例漂移、Session 所有权/占用、自动身份碰撞和现有 F1 回归。
5. `plugins/teamwork/test/contracts/ordering.test.ts`：现有 500-seed fake 排序测试先 prepare 再 dispatch，仍非 Q1 真领域属性门禁。
6. `plugins/teamwork/test/commands/respond.test.ts`：T1 初始化先 prepare；commands 业务实现未修改。
7. `plugins/teamwork/test/foundation/execution-prepare.test.ts`：Core 与 Runtime HTTP schema 隔离回归。
8. `plugins/teamwork/server/run-lifecycle/contract-gap.test.ts`：旧缺口场景改为三项修复回归，没有只删除原断言。
9. `plugins/teamwork/scripts/check-consumers.mjs`：CP/scheduler 编译 fixture 实际消费 prepare 非空身份和新 dispatch 参数。

文档：README、02、03、04、06、07、08 同步 3.2.2-draft 与当前修复约束；新增本报告。全部在 08 允许范围内，ports.ts 已转导出 ExecutionPort，无需重复定义。无新依赖或 lockfile 改动，未实施 P1 或 T2 六方法，无子 Agent、并发 task、push/PR/main/部署。

## 冻结语义

prepare 以 dispatch_key 绑定目标 runtime、workspace、可选显式 session、完整 prompt、caller(actor/service)、owner(id/ref)。严格 schema 后按全部标量字段组成规范化元组，对象 key 排列不影响等价性；省略 session 与 undefined 等价，显式 session 不等价于省略，prompt 不做 trim。owner 授权先于重放/冲突，等待故障屏障后再次授权。

首次返回 queued/not_sent、seq=0、完整 execution/session/runtime 身份、started_at=null；只登记身份，无 turn/AgentCall/模型调用。受理前失败可重新登记，登记后丢 ACK 可恢复同一身份；重入返回当前事实，不回退 queued，不清 fence、不复活终态。Fake 仅内存保存，不等价于真实持久化。

Core dispatch 携带登记 ID 与同一原始完整输入；未登记 404、输入变化 409、已 fence 409，无隐式创建 fallback。重复派发不增加 turn 数，但 T2 不能用重发找身份。Runtime HTTP 的原字段、必填项、路由及版本未变，没有 Runtime prepare 接口。

interrupt 与 dispatch 在 fake 无 await 的受理区竞争：取消先赢返回 interrupted/fenced，迟到派发拒绝；派发先赢按原执行定向中断，delivered-only 转 unknown 并保留占位。旧 seq 和终态吸收规则保留，迟到旧 interrupt 不影响同 Session 新执行。

Session 身份属于 owner/workspace，终态不移交身份。prepare 不取得运行 claim，dispatch 只允许一个活动 turn，unknown 保留占用。自动生成 Session 不覆盖已有显式 Session。fake 只模拟自身登记的托管 Session；普通 Session、真实租约与所有权路径仍须 P1/P2 通过既有 Core claim 验证，不能用新 Map 绕过。

## T2 恢复与 P1 前置

接口缺口已修复，INT 核对并集成后可以恢复原 T2。**T2 仍 incomplete；本包没有实现 RunLifecycle 六方法，不能启动 T3。**

T2 顺序：prepare → 在领域事务持久 execution/session 绑定与投影 → dispatch。首次 prepare seq=0 与 Run.applied_exec_seq 初始值相同，首次绑定不能被旧 seq 过滤丢弃；绑定须独立核验身份，不能覆盖已有新事实。prepare 省略 session 时，dispatch 保持省略；自动生成的 Session 用于绑定，不补进冻结输入改变指纹。

prepare ACK 丢失可原输入重入，即使取消意图已提交，也可安全恢复身份再 fence。dispatch ACK 丢失只按已存 ID get；404/unknown 不是未执行证明，不自动重派发。身份绑定未提交不能 dispatch；Task 意图/epoch 的重查仍由 T2 实现。

P1 必须持久化登记、指纹和 Session 身份，保证重启重入稳定；以真实事务/锁协调 dispatch 与 fence，覆盖派发不明窗口和运行 claim。共享套件及屏障场景须移植至真实 Core adapter，并补双连接、崩溃恢复、权限变更证据。fake 通过不等于 P1 安全通过。

## 实际检查

使用现有依赖；插件 Vitest 4.1.12，CP Vitest 4.1.5。

| 命令/范围 | 结果 |
|---|---|
| 插件 npm test（最后一次） | **14 文件通过、1 跳过；163 passed、21 skipped**。含 F1、500-seed 排序、T1 respond/commands、schema；21 项为缺 TEST_DATABASE_URL 的 T1 真 PG，未记通过 |
| 插件 npm exec -- vitest run --config server/run-lifecycle/vitest.config.mts | **1 文件、3 passed**：两种 dispatch 503 通过已存 ID 恢复、取消阻止迟到派发、prepare ACK 丢失后恢复并 fence |
| 插件 npm run typecheck | 通过，最终行为修改后再次执行 |
| 插件 npm exec -- tsc --noEmit -p server/run-lifecycle/tsconfig.json | 通过 |
| 改动代码定向 Biome | 9 文件通过；最后仅修正测试文件换行后检查无修改 |
| 插件 npm run check:imports | 公共 42 文件通过；数据库边界 29 节点、8 正反例通过 |
| 插件 npm run check:consumers | CP/Web/scheduler 类型与 bundle 通过，CP/scheduler fixture 消费新 prepare/dispatch |
| 插件 npm run build | tsc 通过 |
| CP npm test -- test/managed-runtime | **4 文件、41 passed**，含 F2 HTTP/fixture/ownership evidence/loopback live runner；不是四种真实 runtime 验收 |
| CP npm exec -- tsc --noEmit -p test/managed-runtime/tsconfig.json | 通过 |
| CP npm run build | esbuild 通过 |
| 代码提交前 git diff --cached --check | 通过 |

新增自动 Session 用例最初继承了 fixture 显式 session 而失败；改为省略后最终完整插件测试通过。初次根目录格式化选择了错误配置，已按插件配置统一并通过最终检查，无遗留失败。

## 待独立验收

Claude 针对最终 head review 完整输入绑定、授权、Session 所有权/claim、两阶段顺序；在 plugins/teamwork 与 control-plane 各目录复跑上表适用命令。共享 executionContract 应由 P1 真实 adapter 消费。

真 PG 执行数为 0；待专用 TEST_DATABASE_URL 环境补 T1 PG 及后续 T2/P1 持久化、双连接竞争。未回退 PGlite。真实 Core/runtime/AFS、普通入口所有权、进程停止、Docker、完整 Web 及最终 G0～G5 仍 pending。本包未更新历史验收结论。

报告首次写入/提交命令被自动审批服务用量限制拦截，未执行；代码提交已保存。用户明确“继续”后同一审批流程恢复，无绕过审批。

本报告提交后停止代码工作，按 07 用户授权向主对话 `01a080fb-420b-71d3-b624-e1bae53951ed`（local）上报一次并立即 final。由 INT 确认 idle 后集成并恢复原 T2；本 task 不唤醒 T2/T3。
