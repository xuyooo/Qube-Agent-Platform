# U1 · 插件宿主与只读会话视图

- 基线 `bcdbafc`。Fleet 发现与加载先提交为 `9bad08a`。后续两项接口调整已获授权并实现。
- 编码状态 `complete`。统一验证 `pending_claude`，真实装配和环境验收待 I1b。

## Fleet 宿主

服务端 manifest 公开当前协议的 Fleet 应用声明，宿主按需加载并在组件注册时刷新。第三方 bundle 仍用现有 registerPlugin 接口，Fleet 项在宿主使用 `plugin:<pluginId>:<appId>` 标识。开发 manifest 可复用同样的声明，生产上传按服务器 manifest 路径工作。

## 原子插件管理

- `PluginGuard.mutate` 替代脱离事务的 preflight。Host 上传、启用、禁用和卸载经过同一个 registry。受保护操作进入领域 WithTx，在锁定 Settings 后将 Host 安装表写入路由传入的同一个事务连接。
- 禁用和卸载重新核对 T6 未结束的执行/资源。安装表变更成功后，同事务保存 disabled 生命周期。写入失败整体回滚。
- Host 安装或重新启用 bundle 不会替代显式领域 enable。领域 enable 和新任务 start 也在持有 Settings 锁时核对 Host 仍安装且启用，避免卸载后的并发重启。
- I1b 使用 Host 路由的共享 `pluginGuardRegistry`。注册完成后才挂接真实领域流量。

## 只读 SessionView

- 通过 Host 的 `ui.SessionView` 挂接公共 SDK Transcript 和原生问答控件。只加载传入 workspace/session 的消息，面板打开时刷新，关闭后停止刷新。不使用 Web 私有 Session store。
- 宿主将问题 ID 和答案通过 `onRespond` 返回，由插件补齐 Run、版本和幂等字段，并使用已认证的领域 API。对同一待答问题发出一次提交，失败反馈由控件显示。
- Runtime 私有 question 读取可取得当前问题或核对指定问题，仍绑定工作区、实例、执行和 Session。P2 适配器提供 `readPendingQuestion`，I1b 负责经授权的查询及消息/事件数据接线，Host 不使用普通 Session 回答的转发入口。

验证汇总见 [统一验收清单](../12-claude-acceptance.md)。本轮没有执行测试、类型、lint、构建、迁移或真实环境验收。已有 fake 和测试仅做必需的接口同步。
