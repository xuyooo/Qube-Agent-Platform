# AFS 旧操作证据与产物验证修订 — 3.2.3-draft

2026-10-29。决策基线 4c1dfc3d6d85ba28ad4eddf4866c722a5f324928，T3 阻断证据 cfb93547071925742af05727940f6e3eacc431e6。
仅修复契约、F1 fake、直接消费者和开发分工；T3 仍 incomplete，T2 已编码完成并集成。历史报告及 08 不改写。

## 1. 真实能力调查：明确尚缺产品实现

| 已读取源码 | 事实及限制 |
|---|---|
| control-plane/proto/afs.proto 与 env-runner-k8s/proto/afs.proto | Mount 仅 id/access_key/mountpoint/controller_addr/readonly，Unmount 仅 mountpoint；无 op_id、世代、持久操作查询、永久 tombstone、snapshot 或 digest RPC |
| 同上 ControllerService.RevokeDir | 返回 sessions_revoked/errors 计数；没有永久阻止旧挂载、权限恢复安全或重启可核验的回执语义 |
| control-plane/src/services/afs.ts | createDir/revokeDir/mountAtWorkspace/unmountAtWorkspace 调用旧 RPC，本地 createInsecure；remote 经 afsctl。没有证据读取与内容校验，不能包装成“已验证” |
| env-runner-k8s/src/afs-control.ts | ensureDefaultFs/createDir/revokeDir/mount/unmount 分发；同样没有证据/不可变内容通道 |
| runtime-mount-probe.md §1/5/6 | R0 仅冻结受认证 mountinfo 观察；不证明旧请求失效、外部目录身份、其它写别名/句柄或内容摘要 |
| self-host/manifests/afs.yaml、self-host/install.sh（R0 已调查） | AFS controller/FUSE 来自外部镜像。本仓无其服务实现，不能假定可直接补数据库或内部锁 |

结论：必须交付 **A0 外部 AFS 产品扩展 + A1 平台适配器**。不是只等环境，也不是新增 fake 后即可部署。外部源码仓库/精确路径未知；INT 需获取并登记后才可派发 A0，不能猜造路径。03/04 已列其交付和 A1 本仓精确路径、依赖及串行位置。领域 T3～Q2 可先用冻结契约/fake 开发，X/Q3 发布候选必须具备 A0/A1。

## 2. 可信操作身份与持久恢复

AfsOperation 增加必填 owner_id、op_attempt，绑定 owner/task/resource/workspace/external/path/op_id/operation/op_attempt 全部字段。owner 来自认证工厂/job，所有其余字段从已按 owner 授权的 Task/Resource 和内部持久操作记录提取；不直接接收客户端自报字段或 references 作为真值。路径为严格绝对 POSIX ASCII 分段，无点段、重复分隔、百分号、反斜杠、尾斜杠；运行时仍需安全路径解析，schema 不能证明不存在 symlink。

使用现有 Resource.op_attempt，不发明 operation_seq。初始 0；每个**新** op_id 在锁 Task 后用 Resource 旧 version/op_id CAS 提交 attempt+1，范围 1..2147483647，耗尽阻塞。相同操作重入使用原 op_id/attempt/载荷，不能重新编号；租约过期、成功、restore、seal 都不能把计数归零。uncertain 未解除前不签发同一物理目标的新 mutation。create 的特殊接手/孤儿回收仍按原规则，不能把其例外推广至 mount。

T3 在既有 CommandRecord（scope `teamwork:resource:<resource-id>`、request `operation:<op-id>`）持久冻结完整 AfsOperation，包括 Resource 本身不存的 path；用户命令 scope 分离。创建 intent 和 Resource CAS 同事务，I/O 在事务外；恢复读同一记录，不根据当前配置重建旧载荷。create 的 external_id=null 是当时冻结输入，后来分配的 ID 另保存结果，不能改写旧证据绑定。该记录保留到所有相关旧调用不可再生效；不能仅按租约或时间清理。

原生 CommandRecord request/response JSON 足以保存操作与 snapshot/review 记录，本包不需要 D1 migration 或修改 T1/T2；T3 必须实施这部分持久逻辑，不允许进程 Map 替代。Resource 的后续状态仅用旧 version/op_id/attempt CAS 收敛。相同物理对象的多个 Resource/别名必须由 adapter 及 provider 的可信绑定核验，不能单靠 resource_id 隔离。

## 3. 只读失效验证

`AfsPort.verifyOperation(AfsOperation)` 返回：

- invalidated：回传完整绑定、source=`afs-evidence-v1`、receipt_id、covers_all_late_applications=true、checked_at。
- unknown：missing_evidence/unavailable/unsupported/binding_mismatch/not_invalidated 等原因。缺记录、过期来源、超时、不可达、身份错配均不作失效证明。
- 越权：统一 404，在证据读取前检查；输入中的 owner_id 不是授权凭据。等待外部读取后重新检查权限及请求关联。

此接口不调用 execute、不生成 fence、不 revoke、不 seal、不重发旧请求。receipt 必须从经认证、持久化的权威来源读取，并匹配全部绑定；返回结构通过 schema 不等于来源可信。references、actor=admin、人工“已重启”、当前 ro/absent、lease 到期、新请求 rejected 均不够。

单次 `rejected/definitely_not_applied` 仅证明**这次调用**没有应用；不能推出同 op_id 的其它旧在途请求已永久失效。暂时撤权/恢复权限可能让旧请求重新成功，不能作为 invalidated。永久失效也不回滚已发生副作用；T3 仍须 fresh 观察及按需产物验证，不能直接转 ready。

### A0 必须实现的证据来源与生命周期

外部 controller/FUSE 为托管操作提供版本化协议 `afs-evidence-v1`，完整绑定与不可复用 op_id/世代贯穿 controller、队列、FUSE 直到最终应用边界。持久登记请求指纹；同 key 改载荷拒绝。新增显式管理 mutation（操作 fence）持久写 tombstone，并与所有实际应用的最后临界区原子竞争；返回回执前必须确认所有旧 worker/重试/队列副本都不可能再应用。无法确认就 unknown/未完成，不能以 controller 已记一行假装 FUSE 已停止。

对同一物理目标的登记/取消/应用必须串行或具备等价的 fencing token 机制，跨重启仍验证；权限恢复不能清 tombstone，op_id 不复用。回执包含权威 provider 身份、完整绑定及持久 receipt_id；服务端读取接口只查证据。tombstone 的保留不依赖 TTL，只有证明所有旧请求和凭据永久不可达后才允许回收；回收后旧 ID 仍不得重新有效。无法满足时不得宣告 invalidated。

**当前 AfsPort 没有新增管理 fence mutation**：T3 不能以验证名义自动制造证明。A0 的受控管理入口/管理员操作先使旧请求永久失效，T3 的验证接口再读取回执；人工提交引用只是提示，实际恢复按冻结身份查权威来源。全自动恢复若未来需要新 mutation port，另走契约修订，不隐式藏入 verify。

A1 必须用受认证且校验 provider 身份的传输读取证据，内置与 BYOI 均支持；不能沿用 createInsecure 作为可信证据通道，不能 HTTP 重定向或从客户端 URL 取证。新 managed 操作不得回退无世代的旧 Mount；普通既有 AFS 产品路径不在本包改造范围。

## 4. 产物校验协议

`AfsPort.verifyArtifacts({operation,submission,artifacts})`：operation 为完整 seal 身份，external_id 非空；artifacts 必须来自已授权持久记录，集合严格等于 Submission.artifact_ids，无重复 ID/path，所有 task_id/run_id 必须匹配。所有文件路径在绑定 resource 根之下，run 输出按 T3 原布局隔离。Review 身份使用现有 task_id + submission.run_id + submitted_at + submission 全部语义字段 + digest；无需新 review_id 列。

沿用 Artifact.checksum=`sha256:<64小写hex>`。Submission.digest 在此可信验证边界必须同格式；旧通用 SubmissionSchema 仍是传输结构，但非该格式或缺证据绝不能 verify ready。没有把 probe.digest 当回显挑战或内容证明。

公共纯函数 `afsArtifactManifest` 定义唯一规范化文本：UTF-8、无 BOM、无尾换行的 JSON 固定元组，版本 teamwork-artifacts-v1；顺序为稳定资源绑定 owner/task/resource/workspace/external/path、run/submitted_at/summary/原序 criteria_evidence 元组、按 ASCII path 升序的 Artifact 元组（id/task/run/work_item/path/checksum/size/media_type/created_at）。不含 Submission.digest 自身，artifact_ids 的集合顺序无意义；其它文本不 trim、不 Unicode 归一化，criteria 顺序有意义。哈希为 SHA-256。序列化函数不读取 digest 自身，也不要求提交时尚未生成的 seal op_id/attempt；这两项由验证输入与持久 snapshot 回执另行精确绑定。这样 T1 可先保存 Submission，T3 后生成 seal 操作，不产生摘要与操作 ID 的循环依赖。纯函数不是校验器，验证入口先做严格 schema/集合校验再序列化。

可信 verifier **每次** fresh 读取不可变快照内文件原始字节，重算每个 checksum 与 size，匹配持久 Artifact，再计算整个 manifest digest。DB 中 checksum、旧成功结果或 probe 的 nullable digest 都不可替代读取。只验证列出的完整 manifest 集合，额外未列文件不属于本 Submission。

### 不可写、路径和竞态证据

A0 必须扩展 seal：稳定完成所有旧 writer/在途 mutation 后建立持久不可变 snapshot，绑定外部对象/操作世代/路径与请求身份，所有别名及已打开句柄不能再改该 snapshot；恢复可写只能创建新世代，旧 review 指向旧 snapshot。普通 chmod、单挂载 ro、Lease、服务健康不提供此保证。外部 provider 提供受认证 snapshot 元数据和读取该快照字节的能力；不存在的能力是 A0 编码任务，不由 fake 或 QA 假造。

A1 从已持久 seal/review 绑定查询 snapshot，不能用客户端 snapshot_id 或回显当证明。T3 复用内部 CommandRecord 保存 review/snapshot 绑定，人工引用无权修改。verified 返回完整 operation、run_id、submitted_at、digest、source、snapshot_id、checked_at。输入与结果逐项关联后方可消费；任何不可证实均 unknown。

文件打开必须基于可信 snapshot 根的受限目录句柄（等价于 beneath/no-symlink/no-magiclink 语义），拒绝任何 symlink、根/父路径替换、硬链接写别名未排除、嵌套挂载和根外跳转；只允许普通文件，校验读前/后 snapshot 身份、版本及文件身份/大小。无法保证 stable read、校验期间变化或 ABA，返回 unknown；不能仅比较 mtime。读取不执行用户命令或新 mutation。

T1 在 verify 后仍按现有协议重查 Task/Run/Resource 版本；T3 返回 ready 必须对应持久绑定的不可变 snapshot，并阻止 restore/release 在 review/accept 窗口改变其含义。靠两次观察无法消除未来写入，故 immutable snapshot 是必要保证。若存储后端不提供它，A0 必须实现；不能削弱为“看起来没改”。

## 5. 编码与验收归属

03/04 列 A0（外部 AFS 维护者）和 A1（平台 adapter）的精确本仓路径。串行顺序在 Q2 后、X 候选前插入 A0→A1；A1 依赖已实现 A0/T3/R1/R2/R3/I1b。外部源码路径未知必须先由 INT 登记，A0 不能跳过。A1 实现真实 mutation、证据读取及产物校验并负责真实测试装配；Q3 只验收，X 才接生产。

本次 fake 的 invalidateOperation/certifyArtifacts/setFile/restart 是测试控制，不是生产 port，模拟 A0 已具备的能力；provider Store 共享用于重启回归，不声称真实数据库持久化或 filesystem 安全已验证。未知证据必须保留 T3 uncertain/resolved 的占位；七方法实现及领域 CAS/PG 回归仍归原 T3。

最终需要真实 PG/AFS 故障注入：丢 ACK、重启、延迟旧 worker、撤权再恢复、别名/打开句柄、路径替换、snapshot 内容变化、跨租户/环境错误绑定；没有 A0/A1 代码及这些证据不能通过 G4 或发布。
