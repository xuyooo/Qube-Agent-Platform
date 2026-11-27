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
2. `151_teamwork_cutover.sql` 由 Control Plane 的既有启动迁移执行器在事务内运行。三张 Preview 表的内容复制到受限的 `teamwork_preview_archive` schema；新任务表不导入历史状态。普通会话、消息和共享目录的数据单独保留。
3. 切换后从现有插件管理接口上传镜像中的 `/app/teamwork/teamwork.js`。元数据来自同目录 `plugin.json`，声明 `lazy: true`、`protocol_major: 1` 和 `fleet_app`。验收静态工作区和自带环境。
4. 如需回滚，先停止新任务及写入并保留 Teamwork SQLite 卷和新领域 PostgreSQL 数据。使用切换前快照恢复旧版本数据库，再启动已记录的旧镜像。根据切换后写入清单恢复或保留数据；不要将旧镜像指向已经执行 151 的数据库。

运行环境验收见 [统一验收清单](12-claude-acceptance.md)。
