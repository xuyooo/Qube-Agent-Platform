# 3.2.1 方案修订与接手规则

版本：3.2.1-draft；日期：2026-10-26。本文与 README、02-contracts、03-parallel-plan 一起作为后续模型接手依据；修订方案不代表已完成产品实现。

## 1. 本次决定

先修改受版本管理的方案，再通知当前执行者对齐。仅向 task 追加提示词不能替代文档修订。后续派发必须引用已提交的 plan_commit 与 F0 contract_commit；本轮尚未提交时不得虚构 SHA。INT 将本目录修订提交并带入集成分支及各 task 后，再记录 SHA。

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

工作包共 30 个。原 I1 不再派发；R0 是新交付物，不能让 R1/R2 各自发明 probe schema。正确已有代码保留，按差异补齐，禁止为了版本更新整包重写。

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

1. 阅读本目录 3.2 文档与 F0 精确路径清单；核对 task 工作区是否确实包含同一 plan_commit，不能只相信旧提示词。
2. 记录 base_sha、plan_commit、contract_commit、已合入依赖 SHA、允许路径和当前文件锁。依赖未合入则等待；不私自实现别人的模块。
3. 若 F0 旧清单与 3.2 冲突，先同步清单和类型/fake/消费者，再开展受影响工作。04/05 是 F0 的具体交付记录，不能静默覆盖 3.2 的依赖和门禁。
4. 保留正确已有成果，列出需补齐的差异。公共契约修改走同一修订交付；不能以临时 fallback 或复制 fake 绕过。
5. 交付分别记录代码完成、合入、真实环境验收、发布；明确 fake/PG/runtime/AFS 证据。未经验证的项目继续列待验收。

本次只修订方案并同步 F0；不批准 push、合并 main、部署或唤醒其他 task。

## 4. 3.2 合并来源与尚未完成的集成步骤

本次以主 checkout 的最新进展及 3.1 决策为基础，吸收 F0 已提交 a3a7ae1de824d2585eb70ccac73f88054803d627 的 02 §10、[04 归属](04-f0-ownership.md)、[05 报告](05-f0-report.md)，再统一测试路径与补充规则。05 是历史验证证据，不因方案升级改写为 3.2 已通过。

当前权威已提交的 F0 交付为 a3a7ae1，契约候选为 509b340；3.2 文档在主 checkout 整理，尚未形成新的 plan_commit，不能用这份未提交草案开工。下一步由 INT 将统一文档提交为可引用的计划版本，并由 F0 在自身分支补齐测试入口、类型依赖和验收。各 task 使用提交同步，不长期维持两份独立手工修改的方案。

集成分支选择本地 codex/teamwork-integration，无需 push。INT 从已记录的 F0 base 3a0540eb35614ed4e2951a524052753a4dff15fc 建立，不切换其他 task 的 checkout；若同名分支已存在先核对，不 reset/覆盖。将统一计划及已验收 F0 提交纳入该分支，记录集成 head、plan_commit、contract_commit 后才允许 F1 开工。缺少 Docker/完整 Web/新增 PG harness 验收时继续保持 F0 in_review；建分支本身不等于通过门禁。本次评估不执行建分支、提交、合并或唤醒 task。

3.2 接受评审 1/4/6，修正测试执行入口、guard 实现文件和回归归属；第 2/3 项中的“05 不存在/19 项未提交”已过时，但文档合流和集成分支仍未完成。第 5 项统一类型版本，未认定现有代码已经编译失败。第 7 项采用领域优先串行顺序，尽早验证 G2-D，代价是 runtime 风险暴露较晚；G1/G2-E/G4 发布门禁保持不变。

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

本节替代 §4 的“本次不执行提交/建分支”限制。集成分支可先纳入 F0 候选及统一文档供审查，但 F0 仍 in_review；候选进入分支不等于验收通过，F1 必须继续等待全部门禁。plan_commit 取 F0 分支上本次统一方案的提交 SHA（由交付记录给出，避免自引用提交 SHA）；后续 task 必须读取该提交或其后继。05 保留原始 3.1 测试记录，新增 harness 等尚待 F0 实施。

## 6. 本次合流结果

统一方案 plan_commit：6180dea45d6c244d2907b9f038dd087176286d4c，提交于 codex/teamwork-f0；本地 codex/teamwork-integration 已从记录的 base 快进纳入该候选。主 checkout 保持 codex/webhook-array-filter，7 份未跟踪文档逐文件与已提交内容比对一致后已删除。权威文档从 F0/集成分支读取，不再从原 checkout 复制。此前章节的“未提交/集成分支未建立”是合流前记录，以本节为准。

本次只提交方案；migrations.ts 抽取、harness、类型版本对齐及新增验收尚待 F0 实施。F0 继续 in_review，后续 task 未唤醒；未 push、合并 main 或部署。原 05 报告保留不改。
