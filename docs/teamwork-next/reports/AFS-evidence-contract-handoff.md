# AFS evidence contract handoff — 3.2.3-draft

日期：2026-10-29（Asia/Shanghai）。单一公共契约修复包，复用 F0 task `01a17161-a3a4-7f73-bcb3-a3666d3a4dc0`。

- coding_status：**complete（本契约包）**；状态 in_review；acceptance_status：pending_review / pending_environment。
- T3 仍 **incomplete**，本包没有实现 ResourceManager 七方法。公共编码接口阻断已修复，待 INT 核对集成后恢复原 T3，不推进 T4。
- **A0/A1 是尚缺的产品代码，不只是缺验收环境**；本包不代表真实 AFS 可用或发布门禁通过。
- worktree：`C:/Users/cn-yongxu02/.codex/worktrees/3d29/agent-platform`；branch：`codex/teamwork-f0`。
- 原 head：`ea0ba8ccbf72404f2a4f59231112a94fd85a0bba`，干净且为基线祖先，经 ff-only 对齐。
- integration base：`4c1dfc3d6d85ba28ad4eddf4866c722a5f324928`，含 T2 complete `cdaec4b55335d2f7f4ed7a02eaef1b3ee95841b5`。
- T3 evidence head：`cfb93547071925742af05727940f6e3eacc431e6`；先核对 diff 仅 resources 复现/两个配置/历史报告，共 4 文件，再正常 merge 保留历史。
- evidence merge head：`bf2f6cf7c17cd1ea876cd8ff034e293612da8141`。
- code / contract / plan head：`c18401bc3f36ed1d6f06782acc225164cdabccd2`。
- 最终交付 head 是本报告的文档后继提交，在最终回复/一次性上报给出完整 SHA，避免自引用。
- 未修改 integration ref、原 checkout、T1/T2/D1、真实 Core/runtime/AFS、05/08 或历史报告；没有 reset、子 Agent、并发 task、push/PR/main/部署。

## 真实能力调查

实际读取 CP 的 proto/afs.proto、src/services/afs.ts、env-runner-k8s/src/afs-control.ts、R0 runtime-mount-probe 调查以及 T1/T2/T3 交接与调用源码。两份 afs.proto SHA-256 相同：BDBA3EAC32F8B4245F45929FA3BF3DB09690530C0989251CCE1A98ADC1FACFBA。

现有 Mount/Unmount 没有 op_id/世代，RevokeDir 只有撤销计数；没有持久失效回执、只读证据查询、不可变 snapshot 或文件内容证明。本地传输 createInsecure，remote 分发同一旧协议；不能把这些包装为可信的永久失效接口。R0 mountinfo 只证明当前内核模式，不证明旧请求失效、外部 ID、别名/句柄不可写或 digest。外部 AFS 服务源代码不在本仓，未声称已实现新能力。

因此 09 规范与 03/04 明确新增 A0（外部 AFS 产品扩展）及 A1（平台适配器），顺序 Q2→A0→A1→X 候选/Q3。A0 外部源码仓库、精确路径、权限目前未知，需 INT 取得并登记后派发；该段未具备就 blocked，不能用 fake 或 QA 补代码替代。领域开发可继续用契约/fake。

## 文件与契约变更

本修复 code commit 共 17 文件：

- contracts/operations.ts：增加可信 owner_id、持久 op_attempt、规范化路径；旧操作失效/产物验证输入输出 schema；公开纯 manifest 序列化函数。
- server/ports.ts：AfsPort.verifyOperation、verifyArtifacts 两个只读入口；probe 补可信 owner/task 作用域。
- test/fakes/afs.ts：持久 provider 证据模型、绑定检查、权限检查、重启/ACK 控制、不可变 snapshot fixture 与 fresh 文件哈希。
- test/contracts/afs.contract.ts：可由 A1 真适配器复用的两套共享证据/产物契约。
- test/contracts/afs.test.ts、test/foundation/afs-evidence.test.ts：故障、安全边界及 schema 回归。
- test/contracts/support.test.ts：旧直接消费者补必填绑定，保留原迟到窗口。
- server/resources/contract-gap.test.ts：保留只读/absent/新 seal 均不能阻止旧写的危险窗口，加入重启后新只读接口可区分 live/invalidated 的断言。
- scripts/check-consumers.mjs：CP/scheduler 编译 fixture 消费两个新方法。
- docs/teamwork-next 的 README、02、03、04、06、07、runtime-mount-probe，以及新增 09。

上述非文档路径均相对 plugins/teamwork。model.ts/index.ts 无须变更，index 已转导出 operations；无新依赖、锁文件或数据库迁移。本报告额外新增，T3 历史报告只随证据 merge 原样保留。

### 旧操作证据

verifyOperation 接受完整可信 owner/task/resource/workspace/external/path/op_id/op_attempt/operation，授权在读取前、外部等待后重查；只查持久绑定的 provider 回执，不发新 mutation。invalidated 必须覆盖该旧操作所有迟到应用、跨重启且撤权恢复后仍生效；unknown 覆盖缺记录/超时/不支持/身份错配并要求保持占位。新调用 rejected/definitely_not_applied 不是旧在途操作全部失效，人工 references/admin/lease/ro/absent 不能替代回执。

Fake invalidateOperation/certifyArtifacts/setFile/restart 仍是测试控制，未加入生产接口。restart 共享 provider Store 模拟进程失去本地状态；不等价于真实数据库/存储持久化验证。T3 状态占位尚无生产实现，测试只证明 port 不把未知证据误报成功，不能宣称七方法恢复已验收。

### 产物与 review

沿用 Artifact.checksum 和 Submission.digest 的 sha256:<64小写hex>。验证输入必须包含持久完整 artifact 集合和 seal 身份，校验 task/run/resource/root/review 关联、唯一 ID/path、安全根内路径。公开 manifest 为固定 JSON 元组、UTF-8、无尾换行，artifact 按 ASCII path 排序；每个文件 fresh 重算 checksum/size 再计算 manifest。

核对 T1 submit_review 的实际顺序后，digest 只含提交时已知的稳定资源身份与 run/submitted_at/summary/criteria/artifact 元数据，**不含随后才生成的 seal op_id/attempt**；seal 世代由输入与 snapshot 回执单独绑定，避免循环依赖，不改 T1/T2。所有精确序列化规则见 09；纯函数不是校验器。

必须有受认证的不可变 snapshot 证据，不能把当前 ro 或 probe.digest 回显当通过。路径/父目录 symlink、别名/句柄、嵌套挂载、文件替换、读取窗口变化/ABA 无法排除时 unknown。verify 后仍由 T1/T3 检查持久版本与 review/snapshot 绑定，snapshot 永不可写保证覆盖校验后的窗口。

### 持久化与后续 owner

T3 复用 Resource.op_attempt，每个新 op_id 单调 +1，原操作重入不变、不重置，范围 1..2147483647，耗尽阻塞；uncertain 未解除不发新 mutation。现有 CommandRecord 记录内部完整操作载荷（包含 Resource 未存的 path）及 review/snapshot 绑定，与用户命令 scope 分离；不需要不存在的 operation_seq 列或新迁移。实际事务/CAS/锁序实现仍归 T3。

A0 必须在真正最后应用边界持久、原子地 fence 所有队列/worker/重试，并提供跨重启不可复用的 tombstone 查询；权限恢复不能删除 fence。还需 immutable snapshot 与按 snapshot 读取字节，覆盖全部写别名/旧句柄。单记 controller 回执、仅升级配置或部署旧镜像不满足。

A1 精确文件与 NEW/MODIFY 清单已在 03/04：CP services/teamwork-afs/{index,evidence,artifacts,transport}.ts 及测试、两个 afs.proto、runner afs-control.ts 与新 afs-evidence-control.ts、既有 teamwork-assembly/real-app 及 test/teamwork/afs/**。实现内置/BYOI 受认证路由、完整证据关联、fresh 校验与真实装配；不能沿用旧无世代 Mount fallback。QA 只验证产品实现，X 再接生产。

## 实际检查

在 plugins/teamwork 使用既有依赖，Vitest 4.1.12。以下数字区分执行批次，不把新增测试推算成未实际运行的全套结果。

| 命令/范围 | 实际结果 |
|---|---|
| npm test（完整插件套件） | 16 文件通过、1 跳过；**190 passed / 21 skipped**。含 T1 commands/respond、F1、R0/schema。21 为缺 TEST_DATABASE_URL 的 T1 PG |
| npm test -- test/contracts/afs.test.ts test/contracts/support.test.ts test/foundation/afs-evidence.test.ts（最终补齐可复用 artifact suite 后） | **3 文件 / 41 passed** |
| npm exec -- vitest run --config server/resources/vitest.config.mts | **1 文件 / 4 passed**，T3 修复回归，不是 ResourceManager 七方法验收 |
| npm exec -- vitest run --config server/run-lifecycle/vitest.config.mts | **2 文件 / 32 passed；1 文件 / 30 skipped**，T2 回归，30 为真 PG |
| npm run typecheck | 通过，最终 schema 修改后再次通过 |
| npm exec -- tsc --noEmit -p server/resources/tsconfig.json | 通过 |
| npm exec -- tsc --noEmit -p server/run-lifecycle/tsconfig.json | 通过 |
| 定向 Biome --write | 9 个改动代码文件通过，应用格式 |
| npm run check:imports | 公共 48 文件，DB 边界 29 节点、8 正反例通过 |
| npm run check:consumers | CP/Web/scheduler 类型及 bundle 通过 |
| npm run build | 通过；最后收紧 verified seal schema 后再次通过 |
| control-plane npm run build | esbuild 通过 |
| git diff --cached --check | 代码提交前通过 |

无真实 PG/AFS/runtime 执行，未用 PGlite 代替；T3 状态恢复/产物实际文件安全、A0 持久化与原子边界、A1 网络认证/BYOI、Docker/完整 Web/G4 均未验证。首次命令曾因自动审批用量限制未执行，用户继续后原审批流程恢复，没有绕过审批。两次本地编辑脚本语法问题未产生文件写入，修正后检查通过，无残留失败。

## Claude/INT 接手

1. 先 review 本 head 的 contract 与 09，特别是单次拒绝与永久 fence 的区分、摘要/后置 seal 身份分离、只读验证不产生 mutation、unknown 占位。
2. INT 确认本 task idle 后集成并恢复原 T3 七方法；T3 完整功能/PG 套件仍待实现，不据此派发 T4。
3. 可在插件目录复跑上表定向/局部测试与 typecheck/check:imports/check:consumers/build。将 afsEvidenceContract/afsArtifactContract 用于未来 A1 真实 adapter，而非只保留 fake 自测。
4. T3 的 PG 测试复用 F0 专用随机库 harness；最终提供 TEST_DATABASE_URL、真实 AFS controller/FUSE 固定版本、可信凭据、可控旧 worker 和 snapshot backend，验证 restart/ACK loss/撤权恢复/迟到写/别名/句柄/路径替换/内容变化/跨租户错配。
5. A0 外部源码与实现、A1 产品实现是明确的后续开发依赖，必须先交付再谈真实验收；不得把它们标成仅 pending_environment，不能绕过 G4。

已直接 read_thread 核验主对话人类消息 `01a18631-237b-7062-a68a-dfb146145029` 的跨会话上报授权。报告提交后停止代码工作，向 `01a080fb-420b-71d3-b624-e1bae53951ed`（local）上报一次并立即 final；不唤醒 T3/T4。
