# P2 · Core 托管执行隔离与 Runtime 接线

- 基线 `82eb1fa`。编码交付包含通用 Core 和真实 Runtime transport。验证 `pending_claude`，环境验收 `pending_environment`。
- 普通 turn 的 claim、adopt、续租、释放和状态更新均拒绝托管 Session。普通恢复只扫描普通会话。备用代理、用户中断/删除/待发消息、系统工作区聊天及 AgentCall 后续投递也受持久所有权约束。
- 原有 turn gate 支持恢复已占用份额，不排队、不建立第二容量池。P1 公共类型路径按实际目录修正。
- MCP scope 使用已认证 workspace、持久执行和独立执行凭据。当前执行与凭据不符时拒绝，迟到请求不会借 Session token 被归到下一轮。Managed scope 无法匹配或出现多匹配时拒绝进入普通工具。
- 固定实例的 Runtime HTTP 适配器拒绝重定向和实例不符，并限制响应时间。Claude 原生问答通过受认证的执行目标确认 pending，再按原 execution/Session/question 投递。其他三种 runtime 目前没有对应原生问答能力。
- 在尚未发布的 149 迁移中补充执行级 Session token 绑定及唯一索引。

## I1b 装配前置

P2 交付适配器而不在 CP 启动时启用 Teamwork。I1b 须使用同一 scope registry、turn gate 和真实 PostgreSQL 连接。需要供应可信的 workspace、实例地址、Runtime Bearer、对应授权和证据核验，并按 P1 约定在接收流量前恢复占用。后续还须为 `runtimeFor` 实际提供可信 placement 与实例凭据映射。当前仓库未设置自动发放/轮换该 Runtime Bearer 的部署路径。

## 验收交接

验证汇总见 [统一验收清单](../12-claude-acceptance.md)。本轮仅编辑产品代码、迁移和说明并核对 Git，未运行测试、类型检查、构建、数据库迁移或环境验证。
