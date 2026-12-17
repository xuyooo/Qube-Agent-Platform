# D1 backlog cancel 补扫修复交接

日期：2026-11-18（Asia/Shanghai）。task：`01a173ad-3a43-7d03-a9d3-41b076fce379`。

- coding_status: **complete**
- validation_status: **pending_claude**
- acceptance_status: **pending_review / pending_environment**
- worktree：`C:/Users/cn-yongxu02/.codex/worktrees/09aa/agent-platform`
- branch：`codex/teamwork-d1`
- base：`7234489f502e390a508352aaa0949057d0235047`
- code_head：`02b844f42d6ad892f2ace0d5ca04a17bd97fd796`
- 最终交付 head 为包含本报告的文档后继提交，完整 SHA 在完成回报中给出。
- 工作流：3.2.5-draft，plan `63ec026e712c63cf601ebc9b5829c48d4b3c3869`；产品契约沿用 3.2.4。

恢复时本分支干净，原 HEAD 为 `7b2bfab19c693c34a814230c2b0102e7acf448c9`，确认其为指定 base 的祖先后 ff-only 对齐。没有 reset、修改其它 checkout 或 integration。

## 修复与消费语义

已阅读 07、11、T5-coding-handoff 第 2 节、真实 Repos.unsettledTasks、Task 模型和 T1 cancel。T1 允许 backlog 接受 cancel，先持久化 control_intent=cancel、增加 dispatch_epoch，Task 状态仍保留 backlog，等待编排确认停止并收尾。旧补扫条件排除全部 backlog，在命令 job 丢失或耗尽后无法恢复这类任务。

唯一产品改动是 `plugins/teamwork/server/db/index.ts` 的 unsettledTasks WHERE 条件：

```sql
status NOT IN ('done','cancelled')
AND (status <> 'backlog' OR control_intent = 'cancel')
```

非终态的原有非 backlog 状态继续返回；backlog 仅在 control_intent=cancel 时返回。无意图 backlog 以及其它意图的 backlog 不进入补扫，done/cancelled 无论意图如何均排除。分页、游标、事务、筛选总数和 task/owner 二元组返回仍由原 page 调用与映射提供。

该查询只提供持久恢复候选，不授权新执行、不直接终结 Task。T5 消费返回的真实 owner，重新读取任务并按控制意图执行取消收尾。没有新增查询接口、SQL 迁移、列或任务状态机。

## 验证交接与限制

按用户及 11 的分工，本轮没有新增测试、运行测试/测试发现/类型检查/lint/build/环境验证，也未安装验证依赖。只进行源码阅读和 Git 状态、祖先、差异、提交范围核对；这些不构成质量验收，历史测试结果不套用于此次提交。

共享验证资产 `plugins/teamwork/test/fakes/repos.ts` 的 unsettledTasks 仍使用旧筛选，排除全部 backlog。此次范围不允许修改 fake，已保留原文件；Claude 需同步其验证语义及相关契约资产。T5 使用旧 fake 得不到待取消 backlog，不应据此认为真实仓库修复缺失，也不能把旧 fake 的通过结果作为本修复证据。

Claude 后续应针对确切提交检查待取消 backlog 的 job 丢失/耗尽恢复、无意图 backlog 排除、终态排除、其它活跃状态保留，以及分页总数、游标和 owner 返回。真实 PG、独立评审均待进行。本修补没有已知产品实现阻断，INT 本地集成后可恢复 T5 编码，无需等待 Claude 验收。

允许变更仅为上述 WHERE 条件和本报告。未 push、合并 main、部署、修改 integration、启动子 Agent 或唤醒后继。完成提交后向主对话回报一次并停止。
