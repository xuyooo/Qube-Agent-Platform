# T6 生命周期编码交接

日期：2026-11-19（Asia/Shanghai）。task `01a1f165-1098-7880-808b-63d713fc3644`。

- coding_status: **blocked_cross_package / partial_delivery**。六个产品文件已交付；不能将关闭/卸载的拒绝保护标为完整生命周期实现。
- validation_status: **pending_claude**。
- acceptance_status: **pending_review / pending_environment**。
- worktree：`C:/Users/cn-yongxu02/.codex/worktrees/e5a8/agent-platform`。
- branch：`codex/teamwork-t6`；干净 detached base：`0c6e6160863df6a9fbf99160caa401402cd841fc`。
- 产品代码 SHA：`65fa8891b32379482daf9eec4090d17247fe90f4`。本报告单独提交，最终 HEAD 由完成消息提供，避免自引用。
- 工作流：3.2.5-draft；plan `63ec026e712c63cf601ebc9b5829c48d4b3c3869`；产品契约沿用 3.2.4。

已读取 02/03/04/07/11、T1/T2/T3/T5 交接（含 T1 Agent 修订、T2 未 prepare claim 修复及 T5 最新追加），核对真实 contracts/ports、D1、T1/T2/T3/T4/T5 调用和 Host 插件路由/持久化。只修改本包获准的五个 server 文件、plugin.json 和本报告；没有 SQL、表、公共契约、测试资产或生产注册变更。

## 已交付的工厂与消费方式

| 工厂 | 输入与输出 | I1a/U1 前置 |
|---|---|---|
| `createLifecycleGuard`（lifecycle.ts） | `{repos,isAdministrator}` → 冻结 `LifecycleGuard` 四方法 | 所有调用使用同一 D1 Settings；Host 提供可信管理员授权函数 |
| `createPluginCommands`（plugin-commands.ts） | `{repos,isAdministrator,clock,queue,lifecycle}` → `execute(principal,PluginCommand)` 和 `handle(Request,Principal)` | `routes.pluginCommand = commands.handle`；复用同一个真实 lifecycle 与管理员函数 |
| `createCapabilities`（capabilities.ts） | `{repos,runtimeStatus}` → `(Principal) => Promise<Capabilities>` | 直接接 `routes.capabilities`；runtimeStatus 来自实际 worker/adapter 注册与健康状态，不硬编码 ready |
| `createProtocolChecker`（protocol.ts） | `{repos,readProtocolMajor}` → `(Request,Principal) => Promise<void>` | 直接接 `routes.checkProtocol`；Host/U2 统一版本载体，缺失/非法返回 null |
| `createPluginGuard`（plugin-guard.ts） | `{repos,lifecycle}` → 冻结 `PluginGuard` | I1a 负责注册，U1 必须实现下述原子写入边界；当前明确不授权 Host disable/uninstall |

`Principal` 必须是 T1 `routes.authenticate` 的服务端认证结果。`isAdministrator(actor)` 必须核对可信 Host 身份及其实际 admin 授权，不能实现成只检查传入的 `actor.kind`，也不能从 body、query 或工具 JSON 构造 actor。该函数会在重放前调用，并在生命周期事务内再次调用；应绑定 Host 的已认证授权上下文，不启动新的事务、不获取 Task 锁或执行外部副作用。通用 guard 的 principal 同样只允许 Host 认证中间件提供。owner 范围继续由 T1 authorize/ownedTask 负责，不改普通聊天或普通 Session。

`plugin.json` 严格使用现有 PluginManifest 字段：id=teamwork、version=0.1.0、protocol_major=1、fleet_app 和 session_view/business_events。`web/index.js` 是声明的插件相对入口，当前并不存在可用 UI bundle；I1c 仍须实现并打包入口，U1 仍须把冻结 manifest 映射到真实 Host 加载模型。没有宣称当前旧 Host 已消费这个新 manifest。

## 实际行为

start 仅 active；draining 和 disabled 拒绝。canContinue 仅接受有效、已 start 且已冻结模板的 ready/in_progress/blocked/in_review Task；active/draining 允许已有任务继续，disabled 拒绝。普通 backlog、终态、未知 schema 不会借 continuation 变成 start。控制意图、Run epoch、unknown、资源可写及 attempt 安全条件仍由现有 T1/T2/T3/T5 负责，T6 不新建状态机，也不因 drain 中断在途执行。

所有生命周期读取通过实际 Settings 行。start/continue/change/uninstall 对该行加锁；调用者已有 Task 锁时，必须先在同一事务取得 Settings（当前 T1 start/resume/retry、T2 prepare/dispatch、T5 写入已遵循）。保持 Settings→Task、事务内串行 await，没有 Promise.all、私有 SQL 或进程内锁。

enable/drain 使用全局 `teamwork:plugin` 命令 scope，规范化 payload SHA-256、request_id 与 actor 绑定，授权先于重放；已完成响应按原值重放，不重复改版本或唤醒。新命令校验 expected_version，Settings CAS 递增 version；相同目标的新 request 也形成一次版本化命令。disabled 不能 drain，须显式 enable。确定的前置拒绝（如版本冲突、in_flight）持久为 rejected；503/基础设施故障回滚，允许同 request 重试。进入 Settings 修改之后的任意失败使 Settings、命令和队列全部回滚。

enable/drain 分页读取所有 owner 的 unsettledTasks，逐个锁 Task，排除普通 backlog/终态，以 Settings 新版本和 task ID 生成持久去重唤醒；不修改 Task 版本或制造新 start。并发 accept/cancel 可能改变 D1 offset 页面，T5 周期补扫仍是恢复前置，不承诺此唤醒批次为稳定快照。此处在一个事务遍历所有页面，规模增长时锁时长需要 Claude/后续性能评估，不声称是有界短事务。

冻结 Event 必须关联真实 task_id，且没有 plugin_changed 类型。生命周期审计保存于 CommandRecord 和 PluginSettings.actor/updated_at；不伪造 task ID、task_changed 或新事件类型。HTTP 管理响应为 `{request_id,status:'applied',...PluginSettings}`；不套用要求 task_id 的 Task CommandResponse。Capabilities 冻结结构不包含 Settings.version，管理 UI 获取当前 CAS 版本仍需 U1/契约 owner 明确读入口；不能把 task.version 当插件版本。

协议不匹配返回领域 426，包括 D1 对持久 protocol_major 字段的 schema 拒绝；其他非法 Settings 保持失败关闭。没有发明必须的 HTTP header 或把缺失版本当默认兼容。Capabilities 返回持久 lifecycle、Host 实际运行能力、members=false；不把 disabled 当 worker 已注销，也不把 workerReady 当派发授权。

## 确切跨包缺口 1：全局关闭清单不完整

`server/db/index.ts` 的 `unsettledTasks` 固定条件为：

```text
status NOT IN ('done','cancelled') AND (status <> 'backlog' OR control_intent = 'cancel')
```

这是目前唯一跨 owner 的持久枚举接口。`listTasks` 要求已知 owner，Run/Resource 查询要求已知 task。因而即使分页读完，也永远看不到 done/cancelled（以及普通 backlog）上的活动 Run、pending resolution/outcome、未收尾 Resource 或历史 orphan。T3 的 `resources` 查询能返回历史行，但 T3 常用 current 过滤和 T5 的资源汇总会排除 replaced/orphan；不能用 Task.resources 汇总证明所有资源已收尾。T5 的 pending 协调租约也是内部协调记录，不能把它当在途执行事实，或因超时就认为执行/资源安全。

done 与 cancelled 也不能共用“全部 released”条件：T1 accept/T3 verify 留下 sealed/read_only 的已验收产物；T5 cancel 则等待当前资源 released，且不负责证明所有历史 orphan 已回收。正常保留产物不是未收尾，不能为了卸载直接删除/释放它们。

当前 T6 对任一 unsettled 候选返回 in_flight（包括暂停、unknown 所在任务、in_review、backlog cancel）；空清单则返回 **503 unavailable：Shutdown inventory does not cover terminal task resources**。这是明确的未实现依赖保护，连空库也不会放行 disable/uninstall，不能描述为“已支持安全关闭”。没有只检查最近事件或按 lease 过期放行。

最小修复归 D1，必要语义由契约 owner 确认：让现有跨 owner 清单额外覆盖任意 Task 状态下的阻断 Run/Resource（可扩展 unsettledTasks 谓词而不新增表/公共方法），覆盖全部历史资源，不仅 current。正常 done 的确认 sealed/read_only 保留产物和 cancelled 的确认 released/absent 资源应被正确排除；未确认孤儿/迟到操作、unknown、pending resolution/outcome 等仍必须出现。安全性判断不能依赖租约或陈旧汇总。T5 对新增终态候选当前会跳过，不应因此误启动终态。若选择独立 shutdown inventory port，须先由公共契约 owner 冻结，T6 不私扩 ports。

该产品读取保证落实后，再由 T6 替换目前空清单的 unavailable 拒绝为实际安全结论并消费确切语义。仅删除这条拒绝、或在装配注入一个总返回 true 的 guard 都不构成修复。本次没有跨越 D1 权限修改查询。

## 确切跨包缺口 2：通用管理 preflight 不具备写入互斥

冻结 `PluginGuard.check(input)` 不接受 Tx 或 Host 写入回调；T6 自己的事务在 check 返回前已提交。当前 Host `setPluginEnabled`/`deletePlugin` 使用独立 `pool.query`。序列“guard 读安全→返回→Teamwork enable/start 提交→Host 禁用/删除”没有共同临界区。即使先把领域 Settings 写为 disabled，也可被新的 enable 在 Host 写入前改回 active，仍不安全。不能靠一次外部检查、锁注册表或把 guard 变成未经请求的 drain/disable 来修补。

本次 PluginGuard 没有副作用：调用相同领域 guard；任何异常结构化拒绝。目前清单缺口使其拒绝；即使以后领域检查允许，它仍返回 **atomic_change_required**，避免把已释放的锁包装成安全许可。

最小修复归 F0/U1/装配：提供通用的事务包裹能力，使领域最终重验、Settings disabled CAS 和 Host 安装/启用写入共享一个事务连接与 Settings 行锁；覆盖 Host 启用/重新安装及 Teamwork enable 的竞争，并明确卸载后的 enable 准入。注册表仍保持通用，不让 Core 导入 Teamwork 表。U1 必须让当前 pool-only 写入消费受控事务，或冻结等价的持久互斥协议；不能仅补 `await guard.check()`。具体公共签名留 owner 决定，T6 没有提前实现 U1，也没有宣称未知生产接线安全。

I1a 可消费本次工厂继续独立领域装配，但关闭/卸载不可作为已完成功能交付；INT 应明确安排上述产品缺口后续修复。无需等待 Claude 验证才进行这些修复。

## Claude 待验证与停止

本轮严格未新增验证资产、未运行测试/测试发现/typecheck/lint/build/数据库/runtime/AFS/Docker/Web 验证，未安装依赖、未启动子 Agent。只阅读源码、编辑产品和执行 Git 交付操作。没有编译或通过结论。

建议 Claude 针对最终 SHA 检查：真实 Settings 行锁的 start/drain/enable 竞争；已有任务在 drain 后的 resume/retry/rework/submit 收敛；backlog 不借 continuation 启动；管理员撤权先于重放；相同请求/异载荷/异 actor/版本冲突与 rejected 重放；Settings/队列/命令失败回滚；分页跨 owner 与恢复补扫；协议缺失/不兼容/持久 schema 拒绝；未知状态失败关闭；所有关闭清单为空仍 503；guard 异常或拒绝时 Host 不写。D1/U1 修复后还需针对 terminal Run、历史 orphan、done 保留产物、取消资源和 guard 返回后 enable/start 竞争补齐验证。

通过 read_thread 已直接核验人类原始消息 `01a18631-237b-7062-a68a-dfb146145029`：“为分发的这些task都授予跨会话权限，让他们可以及时的上报task状态”。提交报告、停止编辑后仅向主对话 `01a080fb-420b-71d3-b624-e1bae53951ed` 上报一次，随后立即结束。若平台拒绝不重试。没有 reset/stash、改主 checkout/integration、push、PR、main 合并、部署或派发 I1a。

## 2026-11-20 领域禁用交付

本节更新 11 月 19 日交接中的领域状态及空清单行为。工作树和分支同上。干净工作树从 `eab8f9b27eebf0c13ac514cb5ec695a16c55b2b9` 快进至本轮基线 `0f2e8a6f215a00e5617e97ef9d2471c65b3b5754`，其中 D1 清单产品提交为 `b8f5ca7177feda237bc23dfaa5d22334fe1e942b`。T6 本轮只改 `server/lifecycle.ts`，产品提交 `a2126e86a865ef0de60d42e132c7cd77297e134b`。最终 HEAD 包含本附节，由完成回复给出。

- `coding_status=complete`（T6 领域生命周期及 I1a 消费入口）。
- `host_integration_status=pending_implementation`（F0/U1 事务契约和接线）。
- `validation_status=pending_claude`，`acceptance_status=pending_review / pending_environment`。

`canChange(disable)` 与 `canUninstall` 在通过管理员授权、取得 Settings 行锁后，调用同一事务的 `repos.unsettledTasks(tx, { limit: 1 })`。任一候选、非零总数或后续游标均返回 `in_flight`。空清单返回领域允许，读取失败向上传递。D1 已按全局任务、Run 和资源历史及持久操作证据计算阻断项，覆盖终态下未应用的 Run 结果、历史孤儿、尚未撤销的资源，保留有快照证据的已验收只读产物。详见 [D1 关闭清单交接](D1-shutdown-inventory-handoff.md)。

`createPluginCommands.execute` 复用同一 Settings 行锁完成领域检查、`expected_version` 校验、`disabled` CAS 和持久幂等回执。活跃候选触发可重放的 `409 invalid_transition`，重新排空后需要新请求 ID。读取抛错或 CAS/记录写入失败使事务回滚。授权先于重放，已成功的重放返回原回执。T1 启动、恢复和重试，T2 准备和派发，以及 T3/T5 新工作准入遵循 Settings→Task 顺序。排空继续服务已启动任务，普通 backlog 不会借继续入口启动。普通 backlog 的取消仍是允许的控制操作，T5 可以在禁用时收尾，无资源任务无需外部动作。

I1a 可直接使用 `createLifecycleGuard`、`createPluginCommands.handle`、`createProtocolChecker` 和 `createCapabilities` 接入领域路由，沿用上文的 Host 认证、版本载体、worker 状态及队列前置。领域关闭须使用包含新清单的真实 D1 `Repos`，旧共享内存 fake 无法代表全局安全清单。注册 `createPluginGuard` 后，独立 `check` 在有阻断时继续返回拒绝，即使领域允许也返回 `atomic_change_required`。领域 `canUninstall` 只判断准入，实际卸载写入须由 F0/U1 冻结并实现共享事务，或等价的持久互斥协议，涵盖 Host enable/install/disable/uninstall、领域 enable 的竞争及卸载后 enable 准入。该产品依赖在 I1b 接入和切换前完成，I1a 领域装配可以先推进。

Claude 对本轮产品提交及后续装配提交检查真实 PostgreSQL 清单及 Settings 竞争。重点覆盖空库、普通 backlog、有确认凭据的已释放资源和已验收只读产物能否通过领域关闭。另一 owner 的活跃任务、终态的未应用 Run、未确认撤销和历史孤儿须阻断。核对 start 与 disable 的两个提交顺序、拒绝与成功重放、版本冲突、授权及清单读取失败回滚，以及领域允许时通用 Host guard 仍拒绝写入。共享 fake 语义同步和测试资产归 Claude。本轮仅执行 Git 交付核对，未运行或新增测试、类型检查、lint、构建或环境验证。
