# Teamwork Claude 统一验收清单

当前代码候选包含 R1–R3、P2 和 U1。U1 的 Fleet 发现与延迟加载见 `9bad08a`，事务守卫及只读会话视图见 `522fd01`。已在本地提交代码，整体验收状态 `pending_claude`。用实际候选 SHA 记录每项结果、工具版本、镜像 digest、环境和复现证据。后续提交改变相关代码时按影响范围复验。验证分工见 [11](11-coding-validation-ownership.md)。

## 基础与领域

| 工作包 | 验收内容 |
|---|---|
| F0/F1/F2 | 契约 schema 和消费构建，迁移隔离，fake 与 HTTP runner 的用例发现及一致性。F2 真实运行时 transport 需给每个托管 Session 传对应的 `X-Session-Token`，与 Runtime Bearer 分开。 |
| D1、T1–T3 | 真 PostgreSQL 隔离库。命令幂等、并发 claim、取消与 ACK 竞态、终态 CAS、事务事件与持久队列回滚。模拟外部超时、迟到和未知资源状态，检查只读与产物验收证据。 |
| T4–T6、I1a | 冻结模板和上下文、MCP scope、授权与拒绝路径、重启恢复和补扫、停机后阻止新增派发、逐项清空执行/资源库存才允许卸载。真 PG 和 Worker 配合 FakeExecution/FakeAfs 跑通单协调员的创建到人工验收。 |
| P1（`367ac22`） | 派发登记、相同 key 重放、发送/取消竞争、执行事实序号、终态吸收、unknown 保持占用、启动恢复及原生问答回执幂等。 |

## Runtime 契约

环境须有隔离的 Linux 工作区、独立受信 `MANAGED_RUNTIME_TOKEN`、同一 Core 登记的 Session 凭据、可观察的进程身份、可控制的 AFS 挂载及固定镜像版本。采用 F2 共享套件，并在以下四种实际镜像上分别执行。

| Runtime | 本地交付 | 重点验收 |
|---|---|---|
| Claude Code | [R1](reports/R1-coding-handoff.md) · `4c433b7` | 首个 result 后仍有后台任务，问答和取消竞争，错误 execution/instance/request 的原生问答被拒。只有 SDK 空闲、流结束及匹配子进程退出后释放占用。 |
| Codex | [R2](reports/R2-coding-handoff.md) · `53121a1` | 原生会话映射复用，worker 单独死亡、bridge cache 回收、进程组仍存活、旁路会话接口，迟到取消不能影响下一轮。 |
| Goose | [R2](reports/R2-coding-handoff.md) · `53121a1` | 不同工作区或会话相同 native id 时 data dir 隔离，重建后的继续加载、权限请求和进程组证据。 |
| DSH | [R3](reports/R3-coding-handoff.md) · `7869926` | 启动/受理/ACK 前后取消、Composition 会话凭据隔离、持久 Session 日志恢复、turn/end 和 idle 顺序、崩溃及进程退出不明。 |

四种 Runtime 共同覆盖：

- Bearer 缺失、重复、错误、跨工作区；目标实例不符返回 412，且在路径读取、执行、fence 或取消前拒绝。
- 同 key 并发、不同输入冲突、受理前 fence、普通请求试图操作托管 Session、HTTP 断开或丢 ACK、重启后缺记录、执行 unknown。无权威停止证据时继续占用，不自动重发。
- Linux 只读探测。首次执行前、生存子进程与 HTTP namespace、一致快照、只读/可写与 absent、嵌套挂载、符号链接与目录替换、挂载变化。探测不包含 AFS 原操作失效或不可变产物证明。
- 原普通 Chat、AgentCall、Session 控制和镜像启动回归。记录退出/中断证据和相关时间线。

## 集成与发布待办

| 阶段 | 后续验收 |
|---|---|
| [P2](reports/P2-coding-handoff.md) · `bcdbafc` / G1 | 普通 Session 路径及 AgentCall 隔离，同一 turn gate 恢复占用，诊断旧 execution token 请求，固定实例 HTTP、Claude 定向问答和 149 迁移。验证原生问题回答 ACK 丢失、旧响应和后台恢复并发。 |
| I1b / G2-E | 核对真实 Runtime Bearer 与可信 placement 的供应。验证共同 registry 接线、授权问题读取、持久消息和事件、端到端执行及启动/关闭装配。 |
| [U1](reports/U1-coding-handoff.md) / Host | 真 PostgreSQL 并发 start/enable 与 Host disable/uninstall，检查同一 Settings 锁、零旁路写入、失败回滚和卸载后禁止领域启用。验证 Fleet 无 MCP 发现、延迟加载、只读会话隔离、单次问题回答和只传问题 ID 与答案。 |
| U2/U3、I1c、Q2 / G3 | 可加载 bundle、七列看板、详情深链和 Session 面板功能，重连、刷新和关闭页面后的后台推进。 |
| A0/A1、X、Q3 / G4 | 外部 AFS 控制层和平台适配实现后，验证晚到旧操作永久失效、不可变快照、证据鉴权、真实 Runtime/AFS、生命周期、旧数据处置和回滚演练。A0 源码与权限待落实。 |
| M1–M3、I2 / G5 | 成员依赖、并行上限、同工作区排队、失败阻塞、汇总续跑和协调员/成员/owner 权限全链路。 |

本次只整理验收范围。真实 PostgreSQL、Runtime、AFS、预发及发布门禁均无本候选的通过结论。
