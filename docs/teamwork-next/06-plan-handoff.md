# 3.2.4-draft 方案修订与接手规则

> 当前有效版本：**3.2.5-draft（2026-10-31）**。GPT 仅编写产品代码与修复；Claude 负责测试设计、测试代码及全部验证执行。详见 [11 分工与任务审计](11-coding-validation-ownership.md) 和 [07 派发规则](07-serial-coding-tasks.md)。下方旧版本执行状态为历史背景；旧验证要求是 Claude 验收要求，不是 GPT 编码门槛。当前仅 T2 修复运行，随后恢复 T4；不以测试通过解锁编码，不降低发布门禁。

## 当前接手门槛

读取 [10](10-agent-submission-amendment.md) 和 [T1 修复交接](reports/T1-agent-submission-handoff.md)，以 9e132e2 + b3ba186 为修复前基线。T1 领域入口已实现但闭环被 T2 的误中断竞态阻塞；INT 审查本地提交并安排原 T2 修复后，重新统一 plan_commit 再恢复原 T4。禁止仅合入 schema 就宣布 T4 解阻。T4 必须实现显式产物登记工具、owner-scoped 初始渲染和认证会话上下文，复用 workflow_snapshot。05/08/09 与历史 handoff 不改写；T5/后继继续等待。

> 2026-10-31 当前修订：**3.2.4-draft**，Agent 提交、产物登记及初始上下文边界见 [10](10-agent-submission-amendment.md)。基线 9e132e2 已含 T2/T3 编码；T4 缺口证据 b3ba186 已纳入。本次仅 T1 修复运行；已复现 T2 在提交验收后误中断当前 turn 的跨包阻断，修复闭环仍 incomplete。INT 处理后再恢复原 T4，禁止自动推进 T5；统一验收与发布门禁不变。

版本：3.2.4-draft；日期：2026-10-31。本文与 README、02-contracts、03-parallel-plan、10 一起作为后续模型接手依据；修订方案不代表已完成产品实现。以页首当前状态覆盖下方历史修订的派发授权。

## 1. 本次决定

先修改受版本管理的方案，再通知当前执行者对齐。仅向 task 追加提示词不能替代文档修订。后续派发必须引用已提交的 plan_commit 与 F0 contract_commit；当前统一方案提交见 §6，后续修订同样必须提交并同步到集成分支，不得虚构 SHA。

| 评审点 | 当前决定（继承 3.1） |
|---|---|
| SQL 加载 | 统一 control-plane/migrations，沿用 F0 预留 149～152 精确文件；不改加载器 |
| Docker | F0 明确负责两份 Dockerfile、Web 配置、源码复制与最终镜像依赖验证 |
| 根 workspace | 保持逐包构建；根 lockfile 实际存在，但不能管理子包依赖 |
| scope-registry | 标记新建，F0 冻结接口，P2 实现，X 切换旧生产注册 |
| R1/R2/R3 | R0 独立冻结 probe；R1/R2 消费，R3 仍等 R2 合入，不再隐性等待 R1 整包 |
| T3 波次 | 明确依赖 D1/F1/R0 |
| I1/G2 | 拆 I1a 领域、I1b 真实执行、I1c 前端；G2-D/E 均为发布必需 |
| U1/T6 | F0 冻结 PluginGuardRegistry，F1 提供 fake；U1 管路由，T6 管 guard，装配注册 |

原工作包 30 个；3.2.3 追加 A0/A1 共 32 个（A0 为明确的外部产品依赖）。原 I1 不再派发；R0 是新交付物，不能让 R1/R2 各自发明 probe schema。正确已有代码保留，按差异补齐，禁止为了版本更新整包重写。

## 2. 已下发 task 映射

以下是对话 ID，不是产品 Teamwork task ID。状态是最近已知调度安排，不是实时运行查询。

| WP | task ID | 新版接手要求 |
|---|---|---|
| F0 | 01a17161-a3a4-7f73-bcb3-a3666d3a4dc0 | 当前唯一获准继续；更新精确归属与构建验证；同步 04-f0-ownership.md/实际交付报告 |
| F1 | 01a173aa-76e2-7c60-89be-ee534107be4a | 等待；恢复后补两个 registry fake |
| F2 | 01a173ab-2c57-78e0-9783-c198566a57d6 | 等待；runner 以新版冻结契约为准 |
| P1 | 01a173ab-2d20-7c32-9ae7-57b12ddf81a2 | 等待；SQL 固定 149 路径 |
| R1 | 01a173ac-2b27-77d2-92d9-545e15ca767b | 等待；先满足 R0，不再拥有公共 probe schema |
| R2 | 01a173ad-01d3-7b01-a094-7be9bde6c18b | 等待；依赖 R0/F2，不等 R1 整包 |
| D1 | 01a173ad-3a43-7d03-a9d3-41b076fce379 | 等待；SQL 固定 150 路径 |
| U1 | 01a173ae-82d3-72c2-b57c-7cd80f76ca81 | 等待；消费 F0 guard 契约，不实现 Teamwork 状态检查 |

当前并发上限 1。不因更新文档自动唤醒其余 7 个 task，不创建 R0/I1 子任务；后续依 03 的串行优先序逐个派发。只有用户恢复并发后才启用波次并行。

## 3. 新模型开工检查

1. 阅读本目录 3.2.1 文档与 F0 精确路径清单；核对 task 工作区是否确实包含同一 plan_commit，不能只相信旧提示词。
2. 记录 base_sha、plan_commit、contract_commit、已合入依赖 SHA、依赖验收状态及证据、允许路径和当前文件锁。依赖未合入或状态不是 done 则等待；不私自实现别人的模块。
3. 若 F0 旧清单与 3.2.1 冲突，先同步清单和类型/fake/消费者，再开展受影响工作。04/05 是 F0 的具体交付记录，不能静默覆盖 3.2.1 的依赖和门禁。
4. 保留正确已有成果，列出需补齐的差异。公共契约修改走同一修订交付；不能以临时 fallback 或复制 fake 绕过。
5. 交付分别记录代码完成、合入、真实环境验收、发布；明确 fake/PG/runtime/AFS 证据。未经验证的项目继续列待验收。

本次只修订方案并同步 F0；不批准 push、合并 main、部署或唤醒其他 task。

## 4. 合流历史

3.2 草案曾在主 checkout 整理，吸收 F0 提交 a3a7ae1 的 02 §10、[04 归属](04-f0-ownership.md) 和 [05 历史报告](05-f0-report.md)；现已统一提交到 F0 并纳入本地集成分支，结果见 §6。

## 5. 3.2 / 3.2.1 修订决策与合流规则

| 评审点 | 当前决定 |
|---|---|
| 本地集成目录 | test/teamwork + 独立 Vitest 配置，真实 PG 由 TEST_DATABASE_URL 提供；部署 E2E 独立 |
| 迁移与连接隔离 | F0 抽取 migrations.ts 的 runMigrations；harness 禁止 import pool.ts；领域仓库仅用注入连接 |
| F0 验收 | 明确 test:teamwork harness smoke 通过；账号须有建库和 pgcrypto 扩展创建权限 |
| Guard 实例 | U1 新建 plugin-guard-registry.ts，路由与装配共享注入实例 |
| 类型和回归 | 插件 @types/pg 对齐 8.20.0；AgentCall 回归归 P2/G1 |
| 串行次序 | 领域链提前，真实 runtime 发布门禁不变 |
| 权威文档 | 统一文档只提交 codex/teamwork-f0，再纳入本地 codex/teamwork-integration，不提交 codex/webhook-array-filter |
| 副本清理 | 比对所有文件与 F0 已提交内容一致后，仅删除主 checkout 未跟踪的 docs/teamwork-next；若有额外内容或受跟踪文件则停止清理 |

集成分支可先纳入 F0 候选及统一文档供审查，但 F0 仍 in_review；候选进入分支不等于验收通过，F1 必须继续等待全部门禁。plan_commit 取 F0 分支上本次统一方案的提交 SHA（由交付记录给出，避免自引用提交 SHA）；后续 task 必须读取该提交或其后继。05 保留原始 3.1 测试记录，新增 harness 等尚待 F0 实施。

## 6. 本次合流结果

统一方案 plan_commit：6180dea45d6c244d2907b9f038dd087176286d4c，提交于 codex/teamwork-f0；本地 codex/teamwork-integration 已从记录的 base 快进纳入该候选。主 checkout 保持 codex/webhook-array-filter，7 份未跟踪文档逐文件与已提交内容比对一致后已删除。权威文档从 F0/集成分支读取，不再从原 checkout 复制。后续派发使用包含本轮文字清理的方案后继提交，并记录其 SHA。

本次只提交方案；migrations.ts 抽取、harness、类型版本对齐及新增验收尚待 F0 实施。F0 继续 in_review，后续 task 未唤醒；未 push、合并 main 或部署。原 05 报告保留不改。

## 3.2.2-draft 执行身份恢复修订

08 决策基线为 afba63b07cde99ce7ab6d2556185cf798302f634。本次修复提交及后继报告共同构成新 contract/plan 证据；具体 SHA 见 Execution-prepare-contract-handoff 报告与最终上报，不将历史 3.1/3.2.1 验收记录改写为新版本通过。仅 schema/fake 与直接消费者完成后可解除 T2 的接口阻断；T2 仍需恢复并实现六方法，P1 仍需实现持久 prepare、授权、Session claim 及原子 fence。最终真实门禁等待统一环境验收。

## 3.2.3-draft 接手要求

当前基线 4c1dfc3d6d85ba28ad4eddf4866c722a5f324928；T3 cfb93547071925742af05727940f6e3eacc431e6 仅为阻断证据，保留历史合入本修复分支。09 修订纳入后才恢复 T3 七方法；不把证据分支合入当作 T3 完成。后续派发引用新 contract/plan head，读取 09 的 op_attempt、持久操作/review 绑定、unknown 占位与 A0/A1 依赖。A0 外部仓库及发布权限需 INT 确认；缺实现是产品代码依赖，不是仅缺验收环境。

