# A0 外部 AFS 源码定位与实现依赖

A0 尚未交付。托管操作状态、永久失效回执、不可变快照和受认证读取的要求见 [AFS 证据契约](../09-afs-evidence-amendment.md)。

## 已确认的基线

- 部署配置指向 `ghcr.io/xuyooo/afs`。读取其 Linux amd64 镜像清单并与上游交叉比对，两边的 Linux amd64 镜像清单 digest 均为 `sha256:76f8f55688e8ba2f3993f03ffd7d286970759e16c4dccac4c21fa9549bc8510b`。上游对应标签为 `v0.1.0` 和 `3505e9ca6bff`。本地 A0 工作分支从固定源码提交 `3505e9ca6bffb9b32f03549eef273bc6b830698a` 建立。[AFS 源码](https://github.com/neutree-ai/afs/tree/3505e9ca6bffb9b32f03549eef273bc6b830698a)
- `proto/afs.proto` 定义旧挂载和令牌接口。`afs-fuse/src/service.rs` 在挂载时验证令牌，创建 Local 或 NFS backend 后直接启动 FUSE 会话。`afs-fuse/src/filesystem.rs` 的写操作经 `afs-storage/src/local.rs` 或 `afs-storage/src/nfs.rs` 访问文件。`afs-controller/src/service.rs` 的撤权只能通知会话下线。已打开的 FUSE 句柄和已经开始的写入没有受控制器持久管理的最终写入边界。
- 现有 `self-host` 和 `env-runner-k8s` 配置提供共享存储及控制器 SQLite 持久卷。当前配置和已固定源码均未提供托管操作所需的强制写入隔离及不可变快照。

## 后续依赖

待确认托管存储方案。独立托管存储方案由受认证的服务独占底层数据，所有托管写入经过同一持久围栏，封存时锁定旧世代的写入并创建只读快照。内置与自带环境均需满足独占持久存储及服务认证条件。若使用已有后端，需明确其实际写入隔离和快照能力后再接入。

A1 依赖 A0 实际交付的协议和可信部署条件。完成 A1 后再装配 X。真实故障注入统一列入 [Claude 验收清单](../12-claude-acceptance.md)。
