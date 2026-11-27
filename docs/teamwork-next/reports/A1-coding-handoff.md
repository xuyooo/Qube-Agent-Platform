# A1 平台托管 AFS 适配

A1 接入 A0 `afs-evidence-v1`，为内置环境直接使用 mTLS，为自带环境使用已经认证的 `afsctl` 环境隧道，再由对应 runner 使用 mTLS 访问本地 AFS。托管身份固定在已有 `teamwork_v3_commands`，首次发送前关联 owner、任务、资源、工作区、路径、环境和持久 provider ID。工作区跨环境移动或存储数据库换代后，旧操作与证据仍绑定原 provider。

- `control-plane/src/services/teamwork-afs` 装配操作、证据和快照读取。操作完成需匹配托管对象和固定 Runtime 实例的实际挂载。观察前后核对对象修订号。证据查询只读，产物每次读取不可变快照内的新鲜字节并重算单文件及清单 SHA-256。
- `env-runner-k8s/src/afs-evidence-control.ts` 与 `internal/env-tunnel/managed-afs.ts` 约束环境隧道只调用固定托管方法和端点。两份 `afs.proto` 镜像了 A0 协议。快照分块用于满足隧道单帧限制。
- Teamwork 资源生成 `/mnt/teamwork/tw-<hash>`。Runtime 通过独立的 `GET /teamwork-mounts/:mount_name/probe` 检查该固定根。Claude Code 与 Codex、Goose、DSH 共享适配器的探测沿用原有校验和凭据规则。普通 `/mnt/afs` 的探测路由仍对应原根。
- `createTeamworkAssembly` 接收托管 AFS transport。证书、工作区挂载传播、Runtime Bearer、预览替换由 X 装配。A1 复用既有命令记录表；本包无需 PostgreSQL 迁移。

A0/A1 只提交编码，镜像、编译及真实环境验证统一见 [Claude 验收清单](../12-claude-acceptance.md)。
