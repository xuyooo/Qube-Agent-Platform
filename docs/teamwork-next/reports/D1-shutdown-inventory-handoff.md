# D1 全局关闭清单交接

2026-11-20（Asia/Shanghai）。工作包 D1，任务 `01a173ad-3a43-7d03-a9d3-41b076fce379`。

| 项目 | 值 |
| --- | --- |
| 分支 | `codex/teamwork-d1` |
| 工作区 | `C:/Users/cn-yongxu02/.codex/worktrees/09aa/agent-platform` |
| 基线 | `eab8f9b27eebf0c13ac514cb5ec695a16c55b2b9` |
| 产品提交 | `b8f5ca7177feda237bc23dfaa5d22334fe1e942b` |
| 最终提交 | 包含本报告的直接后继，完整 SHA 见完成回报 |
| 工作流与契约 | 3.2.5-draft，产品契约 3.2.4 |
| coding_status | `complete` |
| validation_status | `pending_claude` |
| acceptance_status | `pending_review / pending_environment` |

`plugins/teamwork/server/db/index.ts` 的 `unsettledTasks` 现在从所有 owner 的任务中枚举关闭阻断项。旧筛选漏掉了终态任务下的活动 Run 和历史资源，导致 T6 无法依据空清单作出判断。新增两个关联 `EXISTS`，各任务最多占一行。`page` 仍使用同一谓词计数和取页，沿用传入的 Tx、按 ID 排序、offset 游标及 `{id, owner_id}` 返回。公共接口和数据库结构沿用现状。

| 记录 | 纳入关闭清单的条件 |
| --- | --- |
| Task | `ready`、`in_progress`、`blocked`、`in_review`，以及带 `cancel` 意图的 `backlog`。保留原有选择条件。 |
| Run | 任意任务状态下，只要有 `queued`、`starting`、`running`、`waiting_input` 或 `unknown`，有 `pending_resolution`，或 `succeeded`、`failed`、`interrupted` 的 `outcome_applied_at` 为空。枚举全部 Run 历史。 |
| Resource | 任意任务状态下，只要有一行不满足下列三个安全分支之一。枚举全部历史，包括 `replaced_by` 非空的行。`pending`、`creating`、`ready`、`mutating`、`releasing`、`uncertain`、`resolved`、`failed`、`orphan` 均阻断。 |

资源的三个安全分支都要求没有未清除的 `lease_until` 或 `error`。安全条件需要明确为真，缺字段导致的 SQL `NULL` 仍判为阻断。

| 可安全保留或忽略的资源 | 查询使用的持久事实 |
| --- | --- |
| 已确认撤销 | `released`、当前操作 `revoke`、有外部 ID、当前观察为 `absent` 且有观察时间。同资源同 `op_id` 的 `confirmed:` 已接受记录也须显示 `confirmed` 和匹配外部 ID 的 `absent`。当前观察与原撤销记录可以来自不同时间。 |
| 从未发送的本地释放 | `released`、无外部 ID、观察为 `unknown` 或 `absent`。无操作的初始行须同时无操作 ID 且计数为零。有历史操作的行须为 `create`、计数为正，同操作有已接受的 `not-sent:` 记录且无 `sent:` 标记。T3 本地释放仅更新状态、租约及错误，允许观察时间保留空值。 |
| 已验收的只读交付物 | 任务 `done`，资源 `sealed`、当前操作 `seal`、有外部 ID、当前观察为 `read_only` 且有观察时间。同资源同操作的已接受 `snapshot:` 记录须包含 `afs-evidence-v1`、非空快照 ID，绑定该外部 ID 和任务的 `result_run_id`。T3 在实际验证后持久化此记录，T1 accept 校验并锁定该资源后提交 `done`。正常产物继续保留。 |

该矩阵依靠实际 T3 事务写入的操作证据。租约过期、资源汇总、`replaced_by`、孤儿标记或无绑定确认的终结标签都无法单独证明安全。历史阻断项会留在清单里，若缺少对应收尾路径，需要另由资源 owner 处理。

T5 `createSweepWorker` 与 T6 enable/drain 的唤醒循环会按返回的 owner 重读任务，跳过 `done`、`cancelled` 和无取消意图的 backlog。已经存在的 reconcile job 仍可走既有 Run 收尾逻辑。T2 的派发入口保留任务状态和生命周期准入，所以额外的全局清单候选不会授予新的派发资格。T6 可以在现有 Settings 锁内消费清单，任意命中继续拒绝关闭。空清单后的放行与 Host 管理写入原子性分别由 T6 和 U1 后续接线负责。现有分页使用 READ COMMITTED 下的独立计数和取页，清单查询本身不提供跨业务写入的互斥。

Claude 针对最终候选检查真实 PostgreSQL 上三种安全分支的正反样本，尤其是 T3 从未发送路径空观察时间、仅确认 `unmount`、撤销后观察漂移、封存记录绑定到旧 Run 或旧外部 ID、所有历史孤儿与晚到操作、各任务状态的活动 Run 和未应用结果，以及分页和 T5 无唤醒行为。共享内存 fake 仍保留旧筛选，需同步验证资产及契约用例。按本轮分工，未添加或执行验证，也未为验证安装依赖。

交付范围为一个查询条件及本报告。INT 核对本地提交后可恢复 T6 编码，正式验收仍交 Claude。
