# R2 · Codex 与 Goose 托管执行交接

- 基线 `4c433b7`。范围为共享 ACP adapter、Codex、Goose 及本报告。
- 编码状态 `complete`。统一验证 `pending_claude`，环境验收 `pending_environment`。

## 实现

- 两种 Runtime 启用同一套受认证 HTTP、冻结执行 wire 和挂载探测，并各自绑定启动时的工作区和实例。
- 执行与 fence 登记独立于普通 bridge 的 LRU。托管会话独占其 bridge，普通 Chat、reconnect 和 session-only interrupt 不能复用或改变其轮次。
- 逻辑 Session 与原生 ACP 会话持久绑定。Codex 保存原生 ID，Goose 继续使用独立 data dir 及其 codec。已有绑定仅加载，加载失败不会创建新会话。
- 中断发送到执行登记中的原 bridge 和原生会话。只有收到该 prompt 的终态及对应 Linux 进程组结束证据才发布终态。进程异常退出、无法确认关闭或通信失败保留 unknown。权限请求沿用 Runtime 自身审批能力，ACP 目前不提供 Claude 的原生问题接口。

## 接线与统一验收

- P2 需选择可信工作区实例，传输专用 Bearer 和确切的 Session token。Runtime 只向平台 MCP 附加该 Session token。R3 可共用 ACP 托管 HTTP 和 mount probe，需保留 DSH 独立启动和停止证据。
- Claude 应分别在真实 Codex 与 Goose 环境验收。重点覆盖 Worker 异常退出、迟到取消与下一轮交错、重建、只读挂载、Goose data dir 与 native ID 重合、重复 dispatch/fence、普通会话回归。
- 本轮仅核对 Git 变更，未执行测试、类型检查、构建或环境验收。
