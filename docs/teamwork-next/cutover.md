# Teamwork 切换

本地 X 候选复用 Teamwork 装配，在 Control Plane 启动 MCP scope、插件守卫、API 和 pg-boss 消费。应用镜像包含独立的 Teamwork 前端包及工作流模板。发布时使用现有插件管理接口上传该包，保留启停和卸载的管理语义。前端从 Fleet 插件清单发现入口。

## 运行条件

- 托管执行发布采用单活 Control Plane，以共享现有进程内 turn gate。固定 A0 的实际镜像摘要，并部署包含专用挂载探测的 Runtime、Control Plane 和自带环境 runner 镜像。
- Teamwork 当前接入静态工作区。现有静态工作区加入 Teamwork 前按原运维流程重建，使工作区 Secret 获得对应 Runtime 凭据，并应用独立的挂载卷、侧车配置和 Service 端口。普通挂载继续走原 AFS。
- 每个环境生成独立的 32 字节 base64url 密钥。Control Plane 的 `TEAMWORK_RUNTIME_KEYS_FILE` 指向 JSON，键为可信环境 ID。对应 runner 的 `TEAMWORK_RUNTIME_KEY_FILE` 只包含本环境的密钥。工作区 Secret 只含从该密钥派生的本工作区 Runtime Bearer。
- 独立 Controller 使用支持 POSIX 锁的独占持久盘。托管 SQLite 路径为 `/var/lib/teamwork/store/controller.db`。使用 A0 的 Controller 配置，普通监听地址填 `127.0.0.1:9100`，普通数据库填 `/tmp/legacy-controller.db`，托管监听填 `0.0.0.0:9102`。Controller Secret 包含 `controller.toml`、服务端证书、私钥、客户端 CA 和授权调用方 DER 叶证书。
- FUSE Secret 提供 `fuse.toml` 配置片段及侧车证书。片段包含 `[managed]`、`listen="0.0.0.0:9103"`、TLS 文件、`controller_url`、`controller_ca`、`control_client_der`、`executor_dir="/run/afs-teamwork"`。证书文件路径从 `/etc/afs-teamwork` 读取。`workspace_id` 由 Pod 模板追加。TLS 验证使用 Controller Service 和工作区 Service 的真实 DNS。
- Control Plane 和自带环境 runner 调用各自环境的 AFS 时使用该环境授权的 mTLS 客户端证书。相应的 `AFS_MANAGED_TLS_CA`、`AFS_MANAGED_TLS_CERT` 和 `AFS_MANAGED_TLS_KEY` 指向 Secret 文件。自带环境通过已认证的环境隧道调用 runner。

自托管环境使用 `TEAMWORK_AFS_IMAGE`、`TEAMWORK_AFS_STORAGE_CLASS` 和可选 `TEAMWORK_AFS_STORAGE_SIZE` 渲染独立 Controller。先配置 `teamwork-afs-controller` Secret。Control Plane 配置从可选 `teamwork-cp-settings` ConfigMap 读取，Secret `teamwork-cp-credentials` 挂载到 `/etc/teamwork`。内置 runner 使用 `teamwork-runner-settings` 及 `teamwork-runner-credentials`。runner settings 含 `TEAMWORK_AFS_IMAGE`、`TEAMWORK_AFS_FUSE_SECRET` 和 `TEAMWORK_RUNTIME_KEY_FILE`。自带环境 Helm 通过 `teamwork.image`、`teamwork.storageClass`、`teamwork.controllerSecret`、`teamwork.fuseSecret` 和 `teamwork.runnerSecret` 启用相同的装配。

## 迁移和回滚

1. 停止 Preview 写入，保存 PostgreSQL 备份，记录 Preview 任务关联的 AFS 共享资源。备份和切换验证交由发布值班执行。
2. 常规启动只创建托管执行和看板表。不会自动归档或删除 Preview 表。新版不提供旧 API。切换前确认备份、密钥、证书、Runtime 和 AFS 就绪。未启用 Teamwork 时新接口返回 503，普通服务正常运行。
3. 上传镜像中的 /app/teamwork/teamwork.js，使用同目录 plugin.json 元数据。确认插件已启用、Worker 就绪、可用工作区可选，并完成一次任务和下载验收。
4. 仅在确认退出 Preview 且已备份后，运维人员可使用仓库 control-plane/scripts/archive-teamwork-preview.sql 在目标库手工归档。脚本校验启用状态并在同一个事务中归档三张旧表。归档不会把历史任务导入新看板。归档前避免删除旧任务引用的工作区。
5. 回滚前停止新任务及写入，保留托管卷与新领域数据。若已归档，先恢复切换前快照，并处理切换后的新增写入，再启动旧镜像。

运行环境验收见 [统一验收清单](12-claude-acceptance.md)。
