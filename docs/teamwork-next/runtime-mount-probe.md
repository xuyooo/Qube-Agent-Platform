# R0 runtime mount observation contract

日期：2026-10-27。调查基线：`46aa8a1e37426d7a10b308a98d54411fa549834e`。
本文件冻结 R1/R2/R3 实现的只读 HTTP 契约；R0 仅交付类型与 schema 自测，当前仓库**尚无此端点**。
公共入口：`@qap/types/mount-probe`（源码消费者也可相对导入 `internal/types/mount-probe.js`）。
不改变 ResourceManager、AfsPort、F1 fake 或 F2 runner，不含 Task/Run 类型。

## 1. 源码调查与选择

以下路径相对仓库根，符号可直接搜索，证据均来自上述基线。

| 源码 / 符号 | 已有能力与限制 |
|---|---|
| `control-plane/proto/afs.proto`、`env-runner-k8s/proto/afs.proto`：`FuseService.ListMounts`、`MountInfo` | 已声明空请求及 `mounts[{id,mountpoint,permission}]`；没有实例、观察时间、内核挂载标志、操作序号或失效证明。`permission` 未说明是授权、请求值还是实际内核状态。不能由字段名推断只读已生效 |
| `control-plane/src/services/afs.ts`：`getFuseClient`、`mountAtWorkspace`、`unmountAtWorkspace` | 本地 gRPC 使用 `createInsecure`，目标 `tos-${workspaceId}.${NAMESPACE}.svc:9101`，固定 `/mnt/afs/${name}`；未封装 ListMounts。remote 分支使用 `afsctl` tunnel |
| `env-runner-k8s/src/afs-control.ts`：`dispatch` | 支持 ensureDefaultFs/createDir/revokeDir/mount/unmount，没有观察操作；不能假设 remote 环境可直连 CP 集群的 FUSE |
| `control-plane/src/routes/workspace/afs.ts`：`GET /v1/workspaces/:id/afs-mounts` | `requireWorkspaceParam` 后从 DB 读取启动期应挂载配置，含 access_key；是期望状态，不是实际观察 |
| `control-plane/src/routes/workspaces/afs-shares.ts`：创建名称 schema、`mountAtWorkspace` 调用 | 名称约束为 1～48 位小写字母/数字/连字符，首位字母或数字；成员权限写入 DB 不能证明传播已完成 |
| `internal/k8s-provider/workspace-spec.ts`：agent volumeMounts / afs-fuse | agent 的 `/mnt/afs` 是 HostToContainer，FUSE sidecar 是 Bidirectional；两个容器的挂载可见性不能直接等同 |
| `self-host/install.sh`：AFS_IMAGE；`self-host/manifests/afs.yaml` | AFS 来自独立镜像，仓库没有该 FUSE 服务 ListMounts 的实现；未读取外部镜像，未证明其 permission 语义 |
| `memory-fuse/internal/mountmgr/mountmgr.go`：`Manager.List`、`Mount` | 这是 `/mnt/memory` 的另一套服务。List 返回内存 readOnly 标记，不能替代 AFS 的 `/mnt/afs` 观察 |
| `agents/{claude-code,codex,goose,dsh}/src/index.ts`：AFS_MOUNT_BASE / startAfsDufs | 都用 `/mnt/afs` 启动文件服务；文件服务可列目录/访问文件不等于挂载模式证明 |

**决定：现有 AFS 状态接口的语义不足以复用为权威观察。** 保留其调查结论，不增加另一条猜测式 fallback。R1/R2/R3 实现下面的 runtime 只读端点，以 runtime 自己的 `/proc/self/mountinfo` 为当前内核挂载观察源。不调用 Mount/Unmount，不发试写，不执行 shell，不读用户指定文件。

采用 Linux 已有 mountinfo 约定：它分别提供挂载点、每挂载选项、文件系统类型及 superblock 选项；不能只扫描一个 `ro` 字符串。参考 [Linux kernel proc 文档 §3.5](https://docs.kernel.org/6.14/filesystems/proc.html#proc-pid-mountinfo-information-about-mounts)。这是观察数据格式依据，不是当前四 runtime 或 AFS 的运行验收证据。

## 2. 四 runtime 映射与实例

| runtime | HTTP 实际装配 | 当前身份/认证来源 | 实现归属 |
|---|---|---|---|
| claude-code | `agents/claude-code/src/server.ts`：独立 Hono app | config.ts 的 WORKSPACE_ID；cpAuthHeaders 仅用于出站 CP；现有中间件仅 logger/cors | R1 在本包实现 probe，与 managed execution 共用入站认证/实例 |
| codex | `agents/codex/src/server.ts` → `internal/acp-adapter/acp-server.ts:createAcpAgentApp` | config.workspaceId 来自 WORKSPACE_ID；config.ts 出站 cpAuthHeaders | R2 在 ACP 公共 server 实现并由 Codex 注入可信配置 |
| goose | `agents/goose/src/server.ts` → 同一 ACP server | 同上，独立 Goose 进程与 workspace 配置 | R2，必须单独运行 Goose 验收 |
| dsh | `agents/dsh/src/server.ts` → **同一 ACP server**；`internal/dsh-adapter` 提供执行 bridge | 同上；不是独立 dsh-server.ts | R3 消费 R2 的公共 HTTP 实现，在 DSH 包接线并验证，不复制公共 probe |

当前 `/info`、`/health` 不提供冻结的 runtime_instance_id；ACP 的 randomUUID 用于 Session，不能代替 runtime 实例。R1/R2/R3 启动 HTTP runtime 时生成不可复用的随机实例 ID（推荐已有 Node `randomUUID`），同一 server 的 managed capabilities/dispatch/lookup/probe 使用同一个值。重启 HTTP 进程必须换值；不能由请求、workspace ID、稳定 DNS、Pod 名称推导。bridge 重建不等于 HTTP runtime 重建；如执行身份保证因此失效，按 managed execution 契约处理，不伪装旧实例已停止。

Core 从受认证的 managed capabilities 取得实例，再绑定到该次观察请求；probe 不提供无条件“发现实例”旁路。返回身份必须与请求、可信 workspace 路由一致。进程实例并非 FUSE sidecar 实例；FUSE 重启、延迟传播仍需观察，实例未变不能证明挂载未变。

## 3. 认证、授权与路径约束

现有 `internal/types/workspace-token.ts:captureWorkspaceToken` 及四个 config.ts 证明 WORKSPACE_TOKEN 是 runtime→CP 的凭据，启动时从子进程环境移除。它**不是**已有 CP→runtime Bearer 校验器；本契约不复用该 token 或 session token。R1/R2 的 managed HTTP 本就需要新增入站认证，probe 共用它，不另建认证框架。

冻结最小入站配置：服务启动时从受信部署注入 `MANAGED_RUNTIME_TOKEN`（至少 32 随机字节的秘密，编码后传递），唯一绑定本 runtime 的 WORKSPACE_ID，由 Core 按可信 workspace placement 选择相同凭据。这是**待实现的新配置**，不是已部署能力。不得所有 workspace 共用一个 token；缺 token 或 workspace 绑定时 managed/probe 入口关闭返回 503，不能开放匿名访问。认证使用 `Authorization: Bearer <token>`，常量时间比较，拒绝缺失、重复、格式错误或不匹配；不能记录 token。启动先捕获并移出后代环境，不写模型配置/提示词/文件；这仅减少泄漏，不声称能隔离同 UID 的恶意进程。生产必须在可信网络边界及经过验证的传输保护下使用，凭据供应/轮换由后续装配验收，R0 不修改部署文件。

Core 先根据已认证主体和持久 workspace/resource 绑定做 owner 授权，再发请求。runtime 只接受受信 Core 服务凭据，比较请求 workspace_id 与自身启动绑定，**不接受客户端自报 owner_id/caller/owner_ref 来授权**。不在 query、URL 或响应中传 access_key。跨 workspace 返回统一 404；不泄漏对方实例、目录或挂载内容。

处理顺序：检查配置 → 认证 → 严格校验 path/query → workspace 授权 → expected instance 比较 → 观察。实例不符在任何路径读取/观察之前返回 412。认证失败不能做文件读取；本端点永远没有挂载副作用。

只接受 `mount_name`，复用当前 CP share 名称的字母集合与长度，并拒绝尾部换行。HTTP 层只解码一次，拒绝重复 query 键、额外参数、GET body、斜杠/反斜杠、点、百分号、NUL、绝对路径；不进行 trim 或容错归一化。固定目标为 `/mnt/afs/<mount_name>`。不能接受 path、PID、proc 文件位置、namespace、外部 URL 或符号链接目标作为输入。

server 只读固定 proc 文件及固定根下的路径元信息。必须验证 `/mnt`、`/mnt/afs` 和目标路径无符号链接或重定向，不跟随 symlink 到根外；路径检查期间变化、不能排除替换/遮蔽，返回 not_authoritative。不得读取挂载中的内容、列全部 share 或执行可写探针。名称语法检查不能代替实际路径安全检查。

## 4. HTTP wire

`GET /mounts/:mount_name/probe?workspace_id=<id>&expected_runtime_instance_id=<id>`，无 body。
200 使用 MountProbeOutcomeSchema；错误使用 MountProbeErrorSchema，HTTP 状态必须等于 body.status。所有响应设置 `Cache-Control: no-store`，不重定向。调用方不得使用缓存结果，也不得把超时/断连解析为 absent。

```http
GET /mounts/review-1/probe?workspace_id=workspace-1&expected_runtime_instance_id=instance-1
Authorization: Bearer <trusted-runtime-secret>
```

200，内核挂载标志观察（filesystem_type 必须取真实值，下面的 fuse 仅示例）：

```json
{
  "workspace_id": "workspace-1",
  "runtime_instance_id": "instance-1",
  "mount_name": "review-1",
  "outcome": "observed",
  "authoritative": true,
  "source": "linux_mountinfo",
  "observed_at": "2026-10-27T04:00:00Z",
  "observation": { "mode": "read_only", "kernel_mount_id": 42, "filesystem_type": "fuse" }
}
```

read_write 使用同一形状，仅 mode 改为 read_write。没有精确挂载条目时 observation 为 `{"mode":"absent"}`，不允许 kernel_mount_id 或 filesystem_type。**absent 仅指这个路径没有独立挂载；底层普通目录可能仍可写**，不是权限撤销/产物不可达证明。

200，无法给出可信模式：

```json
{
  "workspace_id": "workspace-1",
  "runtime_instance_id": "instance-1",
  "mount_name": "review-1",
  "outcome": "not_authoritative",
  "authoritative": false,
  "checked_at": "2026-10-27T04:00:00Z",
  "reason": "namespace_unverified"
}
```

该分支没有 observation/observed_at，reason 固定为：unsupported_platform、namespace_unverified、mountinfo_unavailable、mountinfo_invalid、ambiguous_mount、unsafe_path、nested_mount。其全部语义是模式 unknown，不是 absent。内部异常无法形成该分支时返回 503，不把异常隐藏为成功观察。

| HTTP | code | 含义 |
|---|---|---|
| 400 | invalid_request | 不合法名称、缺少/重复/额外参数、GET body |
| 401 | unauthenticated | 缺失/错误的 Bearer 凭据；不返回身份 |
| 404 | not_found | workspace 不在该凭据与本实例绑定范围；不表示 mount absent |
| 412 | runtime_instance_mismatch | 认证及 workspace 检查通过，但实例不符；不返回观察 |
| 503 | probe_unavailable | 入站配置不完整或处理失败，不能形成可信响应 |

错误示例：`{"code":"runtime_instance_mismatch","status":412,"message":"Runtime instance does not match"}`。所有错误只含 code/status/message，不含路径、秘密、堆栈、当前实例或部分观察。未知路由的通用 404 若不匹配 schema，客户端仍按不可用处理，不能解释成挂载不存在。

## 5. 观察算法与证据边界（R1/R2/R3 必须实现）

1. 只在 Linux 且 HTTP server 与实际执行子进程共享已验证挂载命名空间时可返回 observed。检查固定 `/proc/self/ns/mnt` 与服务控制的执行进程命名空间；进程标识只从 server 管理的句柄获得。尚无子进程时必须有经过验证的启动继承约束；不能确认则 namespace_unverified。不能用 HTTP 健康、同 Pod 或同 workspace 推导相同 namespace。
2. 按内核格式读取 `/proc/self/mountinfo`，处理分隔符 ` - `、可变 optional fields 和路径转义，按**完整解码路径**匹配，不使用 substring 或前缀命中。检查固定根与目标路径安全性。重复/堆叠/遮蔽目标、非完整/无效快照、相关路径或 namespace 变化分别返回 ambiguous_mount / mountinfo_invalid / unsafe_path / namespace_unverified；不要猜哪个条目可用。
3. 对目标下的任何子挂载保守返回 nested_mount（包括只读子挂载），避免把根只读推广到子挂载。父挂载遮蔽或目标路径存在歧义同样拒绝。无精确目标条目才可报告 absent；普通文件访问失败不能推断 absent。
4. 精确唯一挂载的 per-mount 或 superblock 选项为 ro 时报告 read_only；两者明确 rw 时报告 read_write；缺少或冲突选项返回 mountinfo_invalid。记录真实 kernel_mount_id、filesystem_type，但不泄漏 mount source。read_write 仅表示内核未设置只读，不保证 AFS 后端授权允许写入。read_only 仅针对所观察挂载；不证明没有其它可写别名或打开句柄。
5. 路径检查、namespace 检查前后读取相关 mountinfo，若相关挂载集合变化则 ambiguous_mount。检查不能消除未来变化或 ABA；本协议明确不提供锁/事务/租约。observed_at 是 server 成功完成本次快照检查时的 UTC 时间，不是客户端时钟、上次 mutation 时间或“有效至”。kernel_mount_id 可能复用，不能作为跨重启世代或 AFS dir ID。
6. authoritative=true **仅限本次实例/namespace/路径的当前内核模式事实**。不能证明 FUSE daemon 存活、AFS 外部对象身份、访问 key 撤销传播、digest、旧 op_id 已失效或未来操作不能应用。禁止加入 operation_invalidated/fenced 等未经证明的字段。

## 6. T3 消费冻结 AfsPort

3.2.3-draft 增加独立证据方法，probe 自身的 wire 不变。现有 `plugins/teamwork/server/ports.ts:AfsPort.probe` 接收可信 owner_id/task_id/resource_id/external_id/workspace_id/path；生产适配器负责从可信存储解析 workspace、当前 runtime 实例、凭据和挂载名，不能把原始 path 直接转发。只有严格等于 `/mnt/afs/<合法名称>` 的挂载根可查询。产物子路径由独立 digest/产物验证处理，不能把子路径当新挂载名。

消费流程：验证 HTTP 状态及 Zod schema，再比较返回 workspace_id/runtime_instance_id/mount_name 与此次请求。schema 本身不能完成请求关联或服务认证；身份不符即失败，不能更新资源到安全状态。没有隐式重试或自动刷新实例后接受旧观察；新的观察需要重新核对持久绑定及资源操作状态。

当前 wire **没有 external_id**：mountinfo 不能证明某路径属于哪个 AFS dir，不能原样回显请求 ID 冒充观察证据。AfsObservation.external_id 可空，digest 必须 null（probe 不读文件）。T3 仅在独立可信绑定及操作确认已经证明目录对应关系、没有未决 mutation 时，才能把当前模式关联到该资源；不确定时映射 mode=unknown，不能用预期配置替代证明。调用方应保留原始 wire 证据及失败原因用于审计，不伪造 observed_at。

not_authoritative/不可达/响应异常/实例不符都不能转为 read_only 或 absent；适配器可抛结构化失败，或在记录本地检查时间并明确无远端观察的前提下返回 mode=unknown、external_id=null、digest=null。**这些结果以及正常的 read_only/absent 均不能解除 mutate_mount uncertain**。解除仍需服务端拒绝旧操作的独立证据或经授权人工提供明确证据；“租约已过期”“FUSE 已重启”“现在看上去只读”不够。

本协议提供当前模式，ResourceManager 继续负责执行停止、资源绑定、旧操作失效、seal/review/accept 复核与独立 digest；不把一个 probe 当完整安全闸门。若未来确需把操作失效证明加入通用契约，必须先提出最小修订并同步 ports、F1 fake、T3 及消费者，本包不扩张。

## 7. 真实环境待验收（不是 R0 schema 测试）

- R1/R2/R3 分别提供 Claude/Codex/Goose/DSH 的 Linux runtime、受认证 Core 调用方、独立 workspace/token、实例生命周期与可控制执行子进程；验证 namespace、认证先于读取、实例 412 先于读取、无 Mount/Unmount/试写副作用。
- 提供真实 AFS controller/fuse 镜像版本与 Pod 挂载传播配置；对 ro/rw/卸载、FUSE 掉线、重启、传播延迟分别记录 runtime mountinfo 和观察响应。检查内核 ro 与后端权限差异；不能强行把后端只读但内核 rw 报为 read_only。
- 验证 symlink、目录替换、名字编码、重复 query、堆叠/遮蔽、子挂载、非 Linux、读取错误与实例切换均保守失败；本包没有实现或测试 mountinfo parser。
- 验证超时旧 mount 迟到后仍能改变模式；read_only/absent、重启和租约过期均不能使 uncertain 自动解除。验收时保留操作时间线及证据。
- T3/集成者验证外部目录绑定、底层目录仍可写、别名/打开句柄、执行停止及 digest 流程；仅本端点不宣告完整产物不可变。
- 验证内置与 remote BYOI 路由均命中正确 runtime/namespace，凭据不跨 workspace，禁止重定向与缓存；后续真实装配提供凭据供应和传输保护。不能拿 F1 fake、F2 HTTP loopback 或本包 Zod 正反例当上述验收。

## 8. 3.2.3-draft 边界补充

09 冻结的 AfsPort.verifyOperation 和 verifyArtifacts 由 A0/A1 实现，非 R0/R1/R2/R3 mountinfo 职责。人工引用必须由真实来源核验；没有永久全迟到失效回执不得解除 uncertain。probe 的 nullable digest 仍必须 null，不能回显请求摘要。产物协议使用外部 AFS 不可变 snapshot 与 fresh bytes，覆盖其它可写别名/句柄，不能把内核 ro 或 absent 当不可变证明。A0/A1 产品代码及依赖见 03/04，不留给 QA 补写。

## Teamwork 托管目录补充

A1 增加 `GET /teamwork-mounts/:mount_name/probe`，目标是 `/mnt/teamwork/<mount_name>`。请求和结果沿用既有 schema，服务端将路由绑定到固定根，只接受 `tw-` 加 32 位小写十六进制。运行时对这个根执行同一套目录描述符、挂载变化和身份验证。普通 `/mounts/:mount_name/probe` 继续访问 `/mnt/afs`。
