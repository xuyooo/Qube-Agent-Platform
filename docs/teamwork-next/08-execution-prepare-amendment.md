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
