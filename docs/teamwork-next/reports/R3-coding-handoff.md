# R3 · DSH 托管执行交接

- 基线 `53121a1`。范围为 DSH agent、DSH adapter 和本报告。
- 编码状态 `complete`。统一验证 `pending_claude`，环境验收 `pending_environment`。

DSH 共用 ACP 托管执行、实例鉴权、fence、lookup 和 mount probe。托管 bridge 每个执行独立启动，Composition 使用该次执行的 Session 凭据，避免其他会话同时准备配置时串用凭据。只向固定平台 MCP 发送 Session token；普通 DSH 入口维持其原有调用方式。

取消在启动前截断，启动后等待本次 prompt 的 inbox 受理证据再发送。仅 targeted cancel 送达不改变终态。托管 turn 必须拥有真实 `turn/end`、空闲观察和进程组结束证据；崩溃或任一证据缺失时保留 unknown。

Claude 验收项汇总在统一清单。重点验证 DSH 受理前后中断、不同会话凭据隔离、已有 Session 日志恢复、后台工作未结束、runtime 异常退出、清理失去响应、实例更换后的 lookup 与 mount probe。此次编码只核对 Git，未运行测试、构建或环境验收。
