# R1 · Claude Runtime 托管执行交接

- 基线 `367ac22`。范围为 Claude Runtime 代码和本报告。
- 编码状态 `complete`。统一验证 `pending_claude`，环境验收 `pending_environment`。

## 实现

- 接入托管 `POST /chat`、capabilities、lookup、fence、interrupt 和 R0 mount probe。入站 Bearer 绑定单工作区，启动时从子进程环境移除。实例不匹配在任何执行或挂载观察前返回 412。
- 执行登记在 SDK 启动前完成。按 dispatch key 返回同一执行，记录 fence 和请求冲突，HTTP/SSE 断开与普通会话路由无法取代托管轮次。运行实例内保留执行、fence 和会话所有权记录。
- 中断针对登记项的 SDK Query。送达后等待 SDK 空闲、后台任务结束、消息流关闭和对应 CLI 正常退出。缺失确认时保持 unknown，原 Session 仍占用。原生问答按 execution、instance、Session 和 question 绑定，供 P2 接线。
- Linux probe 使用固定路径、mountinfo 和启动/活跃子进程命名空间证据。读写模式仅代表本次内核观察。

## 后续装配

- P2 需提供带 `MANAGED_RUNTIME_TOKEN` 的受信 transport，并为登记的 Session 下发独立 `X-Session-Token`。Runtime 仅向固定平台 MCP 转发后者。P2 负责为原生问答增加受认证的实例定向 transport，以及普通 Core 执行入口的跨进程隔离。
- 独立的托管运行实例在改建后更换实例 ID。旧实例的工作是否停止仍由 Core 恢复策略及权威证据确定。MCP scope、凭据供应、AFS 独立资源证据和投产接线仍由后续工作包负责。

## Claude 统一验收入口

集中清单记录 R1 的运行环境、凭据、故障注入和验收断言。此次编码阶段仅核对 Git 变更，未执行测试、类型检查、构建或运行环境验收。
