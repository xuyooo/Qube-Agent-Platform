# U1 · Fleet 宿主交付与契约缺口

- 基线 `bcdbafc`。Fleet 插件发现与按需加载已编码。本包整体 `coding_status=blocked_contract`，统一验证待 Claude。
- 已实现路径：服务端发布受支持协议的 Fleet manifest；宿主用版本支持的 manifest 发现应用并按需加载，IIFE 使用现有 registerPlugin 声明组件。注册时发出现有 registry 通知，实例可从 spinner 切换到实际组件。应用在宿主用 `plugin:<pluginId>:<appId>` 标识，避免与已有工具栏应用冲突。
- 仓库的本地开发 manifest 仍需要提供与服务器相同的 Fleet 元数据，才会触发同一路径。正式端到端装配属于 I1c/X。

## 两个需要冻结的跨包接口

1. **插件启停与卸载。** 冻结的 `PluginGuard.check(input)` 在返回时已经结束 Settings 事务。T6 当前刻意返回 `atomic_change_required`。Host 若在检查之后单独改变安装表，会与领域 enable/start 竞争。需要通用原子变更接口，在同一事务内锁定 Settings、核对实际安装状态、按领域判断准入并写入 Host 安装表。范围涉及 F0 共享契约、T6 guard 和 U1 Host；需覆盖 enable/upsert/disable/uninstall 以及卸载后领域 enable。
2. **只读会话视图与原生问答。** 冻结 `HostSessionViewProps` 仅给 workspace/session 和 `onRespond`，但回调的 `RespondRequest` 要求 Kanban 的 `run_id` 和 `expected_version`。Host 无从产生这两个值。可将公共回调收窄为问题 ID 和 SDK 收集的答案，由插件在调用领域 API 前补充 run/版本；托管问题读取应走经过授权且绑定执行的源。避免让 Host 读取 Kanban 私有数据或调用 P2 已隔离的普通 Session 控制入口。

上述接口尚未变更，未连通生产 Host guard 或会话交互。I1b 仍待 U1 完整交付。本轮未执行测试、类型检查、构建或生产验收。
