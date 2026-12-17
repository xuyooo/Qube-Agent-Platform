# 执行预登记契约修订：T2 阻断处理

2026-10-28。INT 核对 T2 的 contract-gap.test.ts、现有 ExecutionPort 和 FakeExecution 后确认缺口成立。T2 head 9acf9df 只交付阻断复现，coding_status=blocked_contract/incomplete，无 RunLifecycle 工厂，不能解锁 T3。将复现纳入集成分支仅用于修复验证，不代表 T2 编码完成。

## 决策

采用 Core prepare 预登记，先持久获得稳定 execution/session 身份，再由 T2 投影/绑定提交后派发。prepare 不发送 Runtime turn，不产生 AgentCall、不调用模型；允许持久登记执行与托管 Session 身份，不把“无 turn”误写为完全无数据库副作用。

以 dispatch_key 幂等，授权先于重放；固定 owner/workspace/caller/预期实例/显式 session 及执行输入的规范化指纹（含 prompt），变化返回冲突。prepare ACK 丢失可重入并恢复同一身份；不得重新分配已登记身份、清除 fence 或复活终态。首次登记返回 queued/not_sent 且身份完整的 Core 事实；之后重入返回当前事实，不能强制回退 queued。具体 schema 由本次契约修复包落实。

Core dispatch 只消费已登记身份，禁止隐式登记的兼容路径；重复 dispatch 不建立第二个 turn。T2 仍不能用重发 dispatch 找回身份。prepare 已登记但尚未派发时，interrupt 必须能持久 fence，且与未来 dispatch 原子竞争；取消先赢则迟到 dispatch 不启动，派发先赢则按实例/执行身份定向中断，未证明停止前保持 unknown/活动占位。取消与 prepare ACK 丢失交错时可以重入 prepare 找回登记身份再 fence，重入本身不启动 turn。

prepare 的 Session 身份归属与运行时占用分开说明；Core Session claim 仍在正确的执行准入边界校验，不能重复持有或绕过所有权。单加 lookup-by-key 返回 null 无法证明旧请求永不生效，故不采用它替代此修订。runtime HTTP 的 lookup/fence 和独立 RuntimeDispatchInput 不因新增 Core prepare 自动改变；不得把 Core-only 必填参数意外继承进 runtime wire。

## 单一修复 owner 与顺序

本次复用 F0 task 作为唯一契约修复 owner，串行修改公共 schema、F1 fake、直接受影响的已有测试与文档。F1/T2 不同时写这些文件。修复后上报主对话，主对话核对集成并恢复原 T2；不是推进 T3，不提前实现 P1。

允许路径：internal/types/managed-execution.ts；plugins/teamwork/server/ports.ts 仅必要导出；plugins/teamwork/test/fakes/execution.ts；test/contracts/{execution.contract,execution.test,ordering.test}.ts；test/commands/{support,respond.test}.ts（均在 plugins/teamwork 下）；plugins/teamwork/scripts/check-consumers.mjs 仅受影响编译 fixture；plugins/teamwork/test/foundation/** 仅 prepare schema 测试；plugins/teamwork/server/run-lifecycle/contract-gap.test.ts 将旧缺口复现改为真实回归断言，保留其历史事实在报告中。必要类型引用若有额外命中先报告，不顺手修改业务行为。

文档范围：本目录 README、02/03/04/06/07（同步修订与 P1/T2 派发约束）、本记录、reports/Execution-prepare-contract-handoff.md。不得改写 05、F0/F1/T1/T2 历史报告。修订发布为 3.2.2-draft，明确仅执行身份恢复契约变化，原安全与先编码后统一验收规则保留。

验收：prepare 并发同 key 稳定身份、受理前失败与登记后 ACK 丢失、身份/输入变更冲突、越权先于重放、prepare 重入不启动、未 prepare 的 dispatch 拒绝、已预登记取消与迟到 dispatch 的双向竞争、派发后 ACK 丢失按 ID 读取而不重发、旧 seq/终态不回退；T1 respond 与现有 F1 套件回归、类型/导入/构建检查。F2 HTTP runner 如未改 runtime wire 仍需适用回归证明无意外变更。没有真实 Core/runtime 环境时只能声明 schema/fake 自检通过，P1 真实持久化及 fence 验收仍待完成。

## 落实的 schema 与错误语义（3.2.2-draft）

- PrepareExecutionInput：原 dispatch 的 dispatch_key、expected_runtime_instance_id、workspace_id、可选 session_id、prompt、caller(actor_id/service_id)、owner(owner_id/owner_ref)，严格 schema。完整字段规范化绑定；可选 session 省略与 undefined 等价，显式 session 不等价于省略；prompt 精确比较，不擅自 trim/归一化。对象 key 排列不影响等价性。
- PreparedExecution：ManagedExecution 的 runtime_instance_id/session_id 均收紧为非空 string；首次 queued/not_sent/seq=0、started_at=null，重入可返回后续任意当前事实。
- DispatchExecutionInput：同一 prepare 输入加必填 execution_id。保留完整输入以核验冻结载荷，不能替换 prompt/caller/身份；Core 只消费登记载荷。必须仍传 prepare 时的显式/省略 session 输入，返回的 Session ID 用于领域绑定，不把自动生成 ID 补进原 prepare 输入。
- 未登记 ID 拒绝 404/not_found；登记输入变化 409/dispatch_conflict；他人 owner/已撤权 404，先鉴权不泄露重放结果；已 fence 拒绝 409/execution_conflict；运行占用冲突 409/session_owned；首次登记/尚未发送时实例漂移 412。历史重入返回旧事实，不因实例更换抹除原登记身份。
- interrupt 对 queued/not_sent 返回 fenced 和 interrupted/fenced 事实；派发先赢则使用定向中断，delivered 不等于停止，fake 显示 unknown 并保留 Session 运行占用。重复派发返回当前事实且不创建第二 turn；这不是允许 T2 用重派发恢复 ACK。
- Session 身份所有权持久且按 owner/workspace 验证。prepare 不持有运行占用；dispatch 在已有 Core claim 边界原子准入，终态释放运行占用但不释放身份所有权，unknown 必须保留占位。Fake 只模拟自己登记的托管身份；真实普通 Session/租约/所有权路径由 P1/P2 验证，不以新 Map 替代真实机制。
- RuntimeDispatchInputSchema 为独立 strictObject，与原 HTTP 字段/必填列表一致；无 prepare HTTP 路由或新 wire 字段。FakeExecution 仍独立于 FakeRuntime，acceptedCount 只计 fake 模拟 turn，不代表真实 Runtime 已调用。

T2 旧报告与 05 等历史记录不改写。contract-gap.test.ts 改为三项修复回归：两种 dispatch 503 都可用已存 ID 读取；取消阻止迟到派发；prepare ACK 丢失后重入并 fence 无 turn。真实 Core 持久化/崩溃恢复/双连接取消竞争仍待 P1 与最终环境验收。

T2 首次绑定必须能保存 seq=0 的 prepare 身份；Run.applied_exec_seq 初始也为 0，不能仅因常规旧 seq 判定而丢弃首次 execution/session 绑定。绑定与后续事实单调投影分别处理，重复绑定须核验身份一致且不能覆盖已有新事实。准备时未传 session_id 的请求后续仍保持省略；不得为了投影方便改变被冻结的输入。
