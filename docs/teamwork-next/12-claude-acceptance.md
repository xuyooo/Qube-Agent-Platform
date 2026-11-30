# Teamwork Claude 统一验收清单

本地集成分支 `codex/teamwork-integration` 已包含 R1–R3、P2、U1、I1b、U2、U3 和 I1c。U1 的 Fleet 发现与延迟加载见 `9bad08a`，事务守卫及只读会话视图见 `522fd01`。已交付项的验收状态为 `pending_claude`。A0 和 A1 已交付本地源码。X 和 M1–M3、I2 的产品源码已在本地提交。整体验收待 Claude 执行。用实际候选 SHA 记录每项结果、工具版本、镜像 digest、环境和复现证据。后续提交改变相关代码时按影响范围复验。验证分工见 [11](11-coding-validation-ownership.md)。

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
| [I1b](reports/I1b-coding-handoff.md) · `dbb5cbc` / G2-E | 核对固定 Runtime 实例、实际凭据与受信任的实例解析。验证启动恢复、定时补扫、停机，跨 owner 与错误 Session/Workspace 拒绝，原生问题读写与持久消息。并发提交同一 owner 的不同任务事件，跨连接断开和恢复时确认事件顺序与完整性。 |
| [U1](reports/U1-coding-handoff.md) / Host | 真 PostgreSQL 并发 start/enable 与 Host disable/uninstall，检查同一 Settings 锁、零旁路写入、失败回滚和卸载后禁止领域启用。验证 Fleet 无 MCP 发现、延迟加载、只读会话隔离、单次问题回答和只传问题 ID 与答案。 |
| [U2](reports/U2-coding-handoff.md) · `22335b8` / Q2、G3 | 验证七列、创建、过滤、分页、拖放和菜单操作。跨客户端竞争同一版本时，确认失败操作回滚且刷新至服务端状态。 |
| [U3](reports/U3-coding-handoff.md) · `c20034d` / Q2、G3 | 验证六个详情页签、Task/Session 深链、Session 只读和问题 ID 加答案的回传。延迟会话响应超过轮询间隔，确认同一会话串行加载。验证切换任务或会话时取消旧请求，超时后可以恢复。断开后续传事件，刷新及关闭页面后验证后台推进。 |
| [I1c](reports/I1c-coding-handoff.md) · `7496ba4` / Q2、G3 | 构建并从 Fleet 延迟加载插件 bundle。核对入口、样式隔离、宿主 React/SessionView、认证请求及直接打开深链。 |
| [A0](reports/A0-coding-handoff.md) / G4 | 在固定 AFS 镜像上，覆盖操作丢 ACK、Controller 重启、同 Pod 侧车轮换、未知旧 Pod、永久围栏、旧句柄及别名。恢复可写后重新读取旧快照，核对字节稳定。验证普通共享卷与托管卷的权限隔离及独立故障行为。 |
| [A1](reports/A1-coding-handoff.md) / G4 | 分别验证内置和自带环境的身份、证书、存储替换及跨环境拒绝。核对证据完整绑定、新鲜字节和 SHA-256、多段和空文件。四种 Runtime 都测独立 `/mnt/teamwork` 的只读、可写、缺席和拒绝路径，回归 `/mnt/afs`。 |
| [X](reports/X-coding-handoff.md)、Q3 / G4 | 用候选镜像核对专用挂载传播、可信 Runtime Bearer、Preview 写入退役、151 归档及回滚。覆盖静态工作区重建及 BYOI 镜像、Secret 配置。 |
| [M1](reports/M1-coding-handoff.md) / G5 | 自环、跨任务、并发 plan、冻结和投递重放；拒绝旧 Run 与旧摘要。 |
| [M2](reports/M2-coding-handoff.md) / G5 | 并行上限、同工作区排队、未知执行占位、依赖失败、返工后推进和汇总去重。 |
| [M3](reports/M3-coding-handoff.md)、[I2](reports/I2-coding-handoff.md) / G5 | 验证工作项详情、原生问答和返工反馈；覆盖协调员、成员和 owner 各自权限。对最终提交退回返工，核对原 Run 仍可查、当前提交清除、重放不重复写入、恢复挂载后新协调员带上原 Run 和返工原因。断开浏览器，验证成员继续执行和协调员合并唤醒。对未冻结成员计划的任务，在协调员结束前后分别追加输入，确认后台只领取一轮，成功后只消费已绑定的输入，暂停或待验收时不新增执行。正式验收前确认所有成员资源已释放、协调员交付物通过 fresh 校验及 owner 最终接受。 |

真实 PostgreSQL、Runtime、AFS、预发及发布门禁均无本候选的通过结论。
