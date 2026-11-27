# A0 外部 AFS 源码定位与实现依赖

A0 源码已在本地提交，真实环境验收待执行。托管操作状态、永久失效回执、不可变快照和受认证读取的要求见 [AFS 证据契约](../09-afs-evidence-amendment.md)。

## 已确认的基线

- 部署配置指向 `ghcr.io/xuyooo/afs`。读取其 Linux amd64 镜像清单并与上游交叉比对，两边的 Linux amd64 镜像清单 digest 均为 `sha256:76f8f55688e8ba2f3993f03ffd7d286970759e16c4dccac4c21fa9549bc8510b`。上游对应标签为 `v0.1.0` 和 `3505e9ca6bff`。本地 A0 工作分支从固定源码提交 `3505e9ca6bffb9b32f03549eef273bc6b830698a` 建立。[AFS 源码](https://github.com/neutree-ai/afs/tree/3505e9ca6bffb9b32f03549eef273bc6b830698a)
- `proto/afs.proto` 定义旧挂载和令牌接口。`afs-fuse/src/service.rs` 在挂载时验证令牌，创建 Local 或 NFS backend 后直接启动 FUSE 会话。`afs-fuse/src/filesystem.rs` 的写操作经 `afs-storage/src/local.rs` 或 `afs-storage/src/nfs.rs` 访问文件。`afs-controller/src/service.rs` 的撤权只能通知会话下线。已打开的 FUSE 句柄和已经开始的写入没有受控制器持久管理的最终写入边界。
- 现有 `self-host` 和 `env-runner-k8s` 配置提供共享存储及控制器 SQLite 持久卷。当前配置和已固定源码均未提供托管操作所需的强制写入隔离及不可变快照。

## 实现

- 本地 AFS 分支 `codex/teamwork-afs-a0` 提交 `a7f85a2f2d61015acda8128efeb88249937788b1`。`proto/afs.proto` 增加独立的托管 Controller/FUSE 服务。`afs-controller/src/managed` 使用 Controller 独占的持久 SQLite 存储，将操作指纹、最终写入权限、围栏、封存和快照纳入事务；证据与持久 provider ID、原始操作绑定。
- `afs-fuse/src/managed` 通过 mTLS 和独立挂载票据访问存储。托管路径为 `/mnt/teamwork/tw-<32 位小写十六进制>`，使用独立挂载卷。普通有效共享路径仍在 `/mnt/afs`，由原 Local/NFS 处理。封存后保留不可变文件字节，每次读取最多 512 KiB。托管单文件上限为 64 MiB。
- 同一 Pod 的 FUSE 重启通过仅侧车可见的独占进程锁退休旧执行器。新 Pod 无法证明旧 Pod 已退出时保留不确定状态。管理围栏只在旧操作无法再应用时签发回执。只读查询不会生成围栏。

## 部署与验收依赖

X 启用托管功能需要固定新 AFS 镜像 digest、独占持久卷、只供侧车使用的执行器状态卷、独立挂载传播卷和环境身份对应的证书。普通 `/mnt/afs` 使用工作区组权限并由既有文件服务暴露。新 `/mnt/teamwork` 的卷根需先设为 FUSE 所有、工作区用户只读目录元数据，不能把私有数据库或凭据挂进工作区。证书、镜像构建和真实故障注入见 [Claude 验收清单](../12-claude-acceptance.md)。
