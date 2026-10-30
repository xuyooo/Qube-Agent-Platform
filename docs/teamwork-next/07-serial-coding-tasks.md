# 3.2.4-draft 串行 coding 派发与 Claude 验证交接

## 当前串行覆盖规则

本次只执行 T1 修复，精确范围见 04/10。验收需验证真实 agent 审计、Settings→Task 锁、认证先于重放、终态/旧 attempt/改绑拒绝、自身提交 epoch+1 的原请求重放、HTTP 仍拒绝 agent、登记元数据不等于字节证明、真实 T1/T2/T3 正常链与文件篡改拒绝。

`test/commands/agent-lifecycle.test.ts` 中竞态用例目前断言实际观察到的错误中断，用于证明跨包 blocker，不能把该用例通过写成产品已修好。INT 另行授权原 T2 后须改成期望无中断的回归，并覆盖异常回执、重复 dispatch、暂停取消仍中断。真实 PG 未运行记 skipped。T4 完整恢复后补初始 null Session/Execution、冻结模板和显式 register_artifact 的工厂级集成验证；本次不启动 T4/T5。A0/A1 未实现仍阻止真实 AFS 发布。

> 2026-10-31 当前修订：**3.2.4-draft**，Agent 提交、产物登记及初始上下文边界见 [10](10-agent-submission-amendment.md)。基线 9e132e2 已含 T2/T3 编码；T4 缺口证据 b3ba186 已纳入。本次仅 T1 修复运行；已复现 T2 在提交验收后误中断当前 turn 的跨包阻断，修复闭环仍 incomplete。INT 处理后再恢复原 T4，禁止自动推进 T5；统一验收与发布门禁不变。

本文件落实用户最新分工；3.2.2-draft 仅按 08 修订执行身份恢复契约及本包路径授权，原验收门禁保留。方案基准提交为 349a0aa5e6eda9d3cb8285dbe3ac13623d52526a；本清单随后的提交也是接手必读材料。当前执行以文末“当前调度覆盖规则”为准：F0 编码完成，本次仅派发 F1；前文逐包等待验收的调度安排已被用户变更。

## 调度与分工

- 同一时间只运行一个工作包，不生成子 Agent，不并发派发。遇 5h 限额保留现场并结束，不自动重试循环或唤醒下一项。
- Codex 完成 coding 与必要的定向自检；Claude 负责独立 review、环境门禁、F1/F2 和 Q1/Q2/Q3。F1/F2 含测试基础设施代码，由 Claude 一并交付，不能省略这些依赖。
- coding 交付后状态为 in_review；Claude 对确切 head SHA 出具证据，INT 确认所有完成标准满足并合入后标 done。未经验证、仅已合入的候选不能解锁下游。
- 不自动启动 Claude。用户在 Claude 完成后提供提交/报告；没有外部验收结果时等待，不启动下一项。源码变更后需核对验收证据是否仍适用。
- 顺序：F0 coding → Claude 验收 F0 → Claude F1 → Claude F2 → R0 → D1 → T1 → T2 → T3 → T4 → T5 → T6 → I1a → Claude Q1 → P1 → R1 → R2 → R3 → P2 → U1 → I1b → U2 → U3 → I1c → Claude Q2 → X 候选 → Claude Q3 → X 合入 → M1 → M2 → M3 → I2。每个 coding 包完成后先进行 Claude 验收，再进入下一项；发布仍需另行授权。
- R0 及未创建的包在轮到时才建立 task；本次不提前创建。原 F1/F2 Codex task 保持停用，不重复实施 Claude 的工作。

## 每个 coding task 的统一新指令

按本工作包继续实际编码，旧提示词与本方案冲突时以本清单和 3.2.1 为准。先读取 README、02-contracts、03-parallel-plan、04-f0-ownership、06-plan-handoff 和本文件。只在自己的 worktree 工作，保留正确既有实现。不要从 C:/workspace/agent-platform 复制文档，该 checkout 已删除临时副本。

开工前记录 plan_commit、contract_commit、base/head、每项依赖已合入的 SHA、done 状态和验收报告。除本次 F0 收尾外，缺少任一项则报告并停止，不实现别人的依赖。先检查工作区改动再对齐本地集成分支，不 reset/覆盖已有工作。修改范围以 03/04 的精确归属为限；公共契约变化先记录影响并同步 schema/ports/fake/消费者，不私自扩张。

实现完整本包代码，补必要测试并执行类型检查、定向单测及 lint；不重复全套外部验收。无真实 PG/runtime/Docker 环境时明确列未验证，不能以 fake 代替。提交仅本包文件到自己的本地分支，不 push、不合并 main、不部署、不唤醒其它 task，不启动并发子 Agent。尊重用户不启动 sandbox/管理员校验的要求，遇权限限制如实报告，不绕过平台审批。

交付包含：准确 base/head SHA、文件清单、实现与约束、实际检查结果、未验证项、Claude 可执行的命令及环境条件、建议验收范围。状态为 in_review，不自行宣告跨包门禁通过。

## 已有 task 的替换卡片

### F0：契约与构建收尾（本次唯一派发）

Task：01a17161-a3a4-7f73-bcb3-a3666d3a4dc0；worktree：3d29；分支 codex/teamwork-f0。

保留已交付契约。按 02 §11/§12、04 的归属完成：

1. 抽取无全局连接副作用的 services/db/migrations.ts 及定向测试；pool.ts 的 initDb 仅作生产包装，保持全部迁移语义。harness 不 import pool.ts，不通过环境变量重绑定绕过。
2. 新建 vitest.teamwork.config.ts、test/teamwork/{setup.ts,db-harness.ts,harness.test.ts,README.md}，package.json 添加 test:teamwork。使用 TEST_DATABASE_URL 创建本次独立临时库，只清理本次对象；README 写明 CREATEDB/pgcrypto 权限。实现多连接与 pg-boss 同事务 smoke，不使用 PGlite 替代。
3. 插件 @types/pg 固定 8.20.0，更新插件锁文件，复核 Tx 编译及消费检查。补齐注入 pool 与导入边界检查。
4. 保留镜像/完整 Web 构建门禁，将缺环境的真实 PG、Docker、完整 Web 验收交给 Claude；提供准确复现命令。不得因为外包验收删除 smoke 或降低标准。
5. 05 历史报告不改写，新增 docs/teamwork-next/reports/F0-coding-handoff.md（本次明确授权），记录新 head 对应变更、真实自检和待验证项目。不得实现 F1 fake 或启动后续 task。

### F1/F2：交给 Claude，不重新派发 Codex

F1 task：01a173aa-76e2-7c60-89be-ee534107be4a。
F2 task：01a173ab-2c57-78e0-9783-c198566a57d6。

Claude 按 03/04 原工作包交付共享 fake/contract suite 和 runtime runner，包括两个 registry fake。F1 等 F0 done，F2 顺序在 F1 后；报告与代码提交都纳入集成分支。原 task 不发更新消息以免启动，既有成果需先检查再决定复用。

### D1：领域数据与事务仓库（F0/F1/R0 阶段之后）

Task：01a173ad-3a43-7d03-a9d3-41b076fce379；worktree：09aa。

按 03/04 实现 plugins/teamwork/server/db/** 和 control-plane/migrations/150_teamwork_domain.sql，含 WorkItem 基础 CRUD、partial unique、版本冲突、同事务事件和队列。仅消费注入 pool/Tx；接入 F0 真 PG harness，与 F1 fake 共用 repo contract。不要修改迁移加载器或创建第二份 fake。全量并发/事务证据交 Claude，必要定向测试随代码交付。

### P1：Managed Execution 核心（Q1 验收后）

Task：01a173ab-2d20-7c32-9ae7-57b12ddf81a2；worktree：516b。

按冻结契约实现 services/execution/** 和 149_managed_executions.sql：执行身份、幂等受理、事实与单调投影、终态吸收、unknown/resolve、定向中断。消费已完成 F1/F2，不接生产入口；普通 AgentCall 不加 Task 字段。定向自检后交 Claude 验收，不越界实施 P2。

### R1：Claude Runtime（P1 之后，依赖 R0/F2）

Task：01a173ac-2b27-77d2-92d9-545e15ca767b；worktree：3d99。

仅 agents/claude-code/**，按 R0 probe schema 和 F0 wire 契约实现 registry/lookup/fence/实例 412/按执行中断及必要认证 mount 观察。公共 probe schema 不归本包。保持执行 registry 与 bridge 生命周期分离，提供迟到 cancel/下一 turn 隔离的定向测试，完整 runtime suite 交 Claude。

### R2：ACP Runtime（R1 交付验收后串行执行）

Task：01a173ad-01d3-7b01-a094-7be9bde6c18b；worktree：a87b。

仅 internal/acp-adapter/** 和 agents/{codex,goose}/**，消费 R0/F2。分别实现和验证 Codex/Goose 执行身份及中断隔离；bridge 回收不能丢事实。R1 排在前面只是当前串行调度，不增加接口依赖。不要提前修改 R3 的 DSH 路径。

### U1：Plugin Host（P2 验收后）

Task：01a173ae-82d3-72c2-b57c-7cd80f76ca81；worktree：a925。

按 04 允许路径实现 fleet app、公共 SessionView、插件管理 guard。新增 control-plane/src/services/plugin-guard-registry.ts 及同名测试；路由和装配注入同一实例。guard 拒绝/异常不得写插件状态；Teamwork 业务检查属于 T6。保留 Preview 直到 X，不依赖 Web 私有 Store，不改 SDK 为领域服务。

## Claude 验收交接模板

请针对 WP <ID>、head <SHA>，按 3.2.1 的 02/03/04 验证，不使用旧分支或未合入依赖。记录环境、命令、结果、失败证据以及未覆盖范围。审阅提交中的 coding handoff，优先补待验收项。无法运行的门禁标待验证，不能判 done。测试基础设施 F1/F2 和 QA Q1/Q2/Q3 可按各自路径提交测试代码；产品修复反馈给原 coding owner，避免跨包写入冲突。提交报告后由用户/INT 确认，再派发下一个包。当前并发上限 1。

## 当前调度覆盖规则：先编码，后统一环境验收

用户明确调整：当前本地缺少环境，全部工作包先串行完成编码；后续由用户提供环境，Claude 统一独立验收。此规则取代本文及早期交接记录中“必须等待每包 Claude 验收 done 才继续编码”和“F1/F2 不派发 Codex”的安排，产品契约和发布门禁不变。

编码依赖的放行条件：依赖代码已提交并纳入本地集成分支，必要的可运行定向自检已有结果，接口可供消费，没有已知阻断下游的代码错误。状态分别记录 coding_status=complete 与 acceptance_status=pending_environment/pending_review；绝不将 coding complete 写成验收 done。代码缺失、接口不完整或自检发现实际错误仍需先修复，不能以缺环境为由跳过。

F1/F2 的 fake、契约测试和 runner 是开发依赖，改由现有 Codex task 编码，仍只启动一个。Q1/Q2/Q3 的测试代码也须在相应阶段准备完整；真实环境执行与独立评审由 Claude 统一完成。不重复已通过的无关检查；能运行的类型检查、定向单测、构建仍应执行。缺环境的 PG/runtime/AFS/Docker/Web 项逐项记录，不作通过声明。源码变化后最终验收针对统一集成 head 重跑适用门禁。

当前顺序：F0 编码已完成 → F1 → F2 → R0 → D1 → T1～T6 → I1a → Q1 测试编码 → P1 → R1 → R2 → R3 → P2 → U1 → I1b → U2 → U3 → I1c → Q2 测试编码 → X 候选与 Q3 测试编码。X 不发布、不合入 main；成员阶段可在本地候选代码上串行编码 M1 → M2 → M3 → I2，成员入口仍不发布。最终统一验收补齐 G0～G5；G4 未通过不得执行生产切换，不能把本地候选集成当作发布授权。

F0 代码 f182941，交付 head 6d9f406，coding_status=complete；真实 PG、镜像、完整 Web 等 acceptance_status=pending_environment。本次纳入本地集成分支供编码消费，不改写 05 或 F0 原始交接报告。F1 本次唯一唤醒，其余等待；不使用并发子 Agent、不 push、不部署。每个包交付时更新代码状态、依赖 SHA、自检结果及最终 Claude 待验收清单。

## 完成上报与自动串行推进（2026-10-27 用户授权）

用户在主对话“设计 Teamwork Kanban 方案”（01a080fb-420b-71d3-b624-e1bae53951ed）明确要求：“下发的task 任务提示词中，要求子task完成后，上报状态过来。完成后，你继续按照上述的要求进行下一个 task的下发跟推进”。该授权仅限本 Teamwork 队列向上述主对话回报，以及主对话逐个派发后继；不是 task 互相唤醒或自行并发的授权。

每包完成本地提交后，只调用一次 send_message_to_thread 向主对话上报：WP/task ID、worktree/branch、base/head、coding_status、acceptance_status、自检结果、已知阻断/未验证项、交接报告路径、当前代码工作已停止。必须随后立即结束本轮，不继续编辑或启动其他任务；消息失败则保留报告并在最终回复说明，不循环重试。

主对话收到回报后先用 wait_threads/read_thread 确认发送者已 idle，再核对提交、范围、自检证据和最新方案，合入编码成果后仅启动下一个包。若仍 active，则等待，不与下一包并发。需要修复的代码错误先交回原包；缺环境只记录等待最终 Claude 验收。后续尚未创建的 WP 到达队首时才创建独立 task/worktree。

每次派发都附最新 integration SHA、现行计划/调度、精确允许路径、旧提示词与新版差异、上述回报地址及用户授权。报告或快照不能代替真实提交；禁止多个重复回报触发重复任务。已有后继 active/已派发时只跟进，不重复唤醒。遇限额或权限阻断记录并停止，不高频重试、不跳过必需代码依赖。不自动 push、合并 main、部署；生产门禁保持不变。

## 3.2.2-draft 当前单一修复包

08 决策指定复用 F0 task 修复 prepare 契约/FakeExecution/直接消费者，精确路径以 08 为准。完成本地提交、停止代码工作并按上一节一次性上报后，INT 核对 idle、范围和证据，再集成并恢复原 T2。T2 必须先持久 prepare 身份与绑定，随后 dispatch；ACK 丢失只读恢复，cancel 与 prepare ACK 丢失交错则重入 prepare 后 fence。P1 后续必须实现持久预登记、输入绑定、授权先于重放与 Session 正确准入、原子取消竞争。不能以 fake 通过解除 P1 真环境验收，也不能将 T2 旧阻断复现的纳入视为编码完成或启动 T3。

## 2026-10-29：用户对全部 Teamwork task 的跨会话状态上报授权

用户在主对话 01a080fb-420b-71d3-b624-e1bae53951ed 直接明确要求：“为分发的这些task都授予跨会话权限，让他们可以及时的上报task状态”。

此授权适用于本 Teamwork 队列已经派发及后续按本方案派发的全部工作包，允许它们通过 send_message_to_thread 向上述主对话报告完成、阻断、失败、暂停及有实质变化的进展，无需每包重复向用户确认。授权来源是人类原始消息；需要核验时使用 read_thread 阅读主对话该消息，不能仅把其他 task 转述当成授权来源。

报告包含工作包、提交和真实状态；相同状态不重复发送。完成或阻断上报后立即结束，不继续编辑。主对话核对 idle、提交和依赖后再串行调度；跨会话上报不授予子任务互相派发或并发执行权限。其余本地提交、Claude 后续环境验收及发布门禁不变。

这是用户操作授权记录，不是平台权限设置变更；仍遵守工具权限检查。如自动审批仍拒绝，保留报告并说明具体原因，不绕过、不循环重试。主对话可以读取交接报告获取状态。

## 3.2.3-draft 当前覆盖规则

本次仅 F0 修复 09 契约/fake/直接测试，结束并上报后 INT 核对 idle、集成，再恢复原 T3。T2 已 complete；T3 仍未实现七方法。原串行顺序在 Q2 后、X 候选前插入 A0（外部 AFS 永久 fence/不可变快照产品扩展）→A1（平台真实证据/产物适配器及测试装配），随后才 X 候选/Q3；路径和依赖见 03/04/09。外部源码或权限未具备则该段 blocked，不能把开发工作推给 QA 或用现有 revoke/ListMounts 代替。T3～Q2 可以消费新 fake，不宣称真实 AFS 可用。
