# R0 coding handoff

日期：2026-10-27（Asia/Shanghai）。WP：R0。status=in_review；**coding_status=complete**；**acceptance_status=pending_review / pending_environment**。不宣告 G0/G1/G4 或真实 AFS/runtime 验收完成。

## 基线与提交

- worktree：`C:/Users/cn-yongxu02/.codex/worktrees/7f3e/agent-platform`。
- branch：`codex/teamwork-r0`，从干净 detached HEAD 创建，仅操作本工作树。
- base_sha：`46aa8a1e37426d7a10b308a98d54411fa549834e`；开工和交付前只读核对本地 `codex/teamwork-integration` 同值，本包没有移动它。
- plan_commit：`9fe91f8f1bd7c4c40fb5aae16afcdd0e7e2f17bf`（07 文末调度覆盖规则）。依赖编码完成可供消费，环境验收不在本轮冒充通过。
- 消费 F0 code `f182941fb95b57a9bc7f2fb4ec409c26ecbf568a` / 交付 `6d9f406`，F1 code `a2f7006d5fb5e6f1397ba9435e00974e832c1ce8` / 交付 `25d441c`，F2 code `ae9e5e583fd1cf3189ffd65760f052e5efe96aaa` / 交付 base `46aa8a1`，均已包含在 base。
- R0 code_head / 新 probe contract_commit：`768c8b67e78819aef5be3430c81d0d9f81b88925`。
- 本报告由纯文档后继提交交付；最终完整 head 在交付回复中给出，也可用 `git rev-parse codex/teamwork-r0` 查询。避免在提交内容中虚构自身 SHA。

## 交付与源码结论

精确修改六个允许文件：

| 文件 | 内容 |
|---|---|
| `docs/teamwork-next/runtime-mount-probe.md` | 源码证据表、选择理由、四 runtime 映射、认证/路径约束、HTTP 示例及错误、实例与观察语义、T3 适配、真实验收清单 |
| `internal/types/mount-probe.ts` | Zod 4 strict wire schema 与推导类型；固定 route/root；JSON Schema 导出，不包含业务领域类型 |
| `plugins/teamwork/test/foundation/mount-probe.test.ts` | 正反例、名称/路径注入、身份必需字段、无效证据/操作失效声明拒绝、错误码绑定和导出检查 |
| `internal/types/package.json` | 仅增加 `./mount-probe` 子路径导出，没有依赖变化 |
| `docs/teamwork-next/04-f0-ownership.md` | 只更新 R0 一行，记录 INT 明确补充的精确路径 |
| 本报告 | coding/acceptance 分离及交接 |

关键证据：`control-plane/proto/afs.proto:FuseService.ListMounts` 只有 id/mountpoint/permission，缺少可证实的内核模式/实例/时间语义；仓库未包含独立 AFS 镜像实现。CP services/afs.ts 和 runner afs-control.ts 未提供 probe。workspace/afs.ts 的 afs-mounts 来自 DB，是启动期预期状态。`internal/k8s-provider/workspace-spec.ts` 的双容器挂载传播说明 sidecar 与 agent 可见性不能直接等同。`memory-fuse` 属于另一挂载根，不能复用来证明 AFS 状态。

因此冻结新增 `GET /mounts/:mount_name/probe`，采用 runtime 自己的 Linux mountinfo 观察当前精确挂载点。现有接口未被错误标为权威，也未添加猜测 fallback。请求只带受限名称、workspace_id、expected_runtime_instance_id；不接受 path/owner/external_id/access_key。返回 observed（当前内核 read_only/read_write/absent）或 not_authoritative（无模式），错误单独绑定 400/401/404/412/503。

四 runtime 当前没有入站 managed 认证/实例来源。WORKSPACE_TOKEN 仅为出站 CP 凭据，不能假定能验证入站请求。本契约明确新增 MANAGED_RUNTIME_TOKEN 的可信 workspace 绑定，复用后续 managed HTTP 验证器及进程实例 ID；凭据装配尚待后续实现/验收。DSH 实际复用 `createAcpAgentApp`，R2 实现共享 HTTP，R3 在 DSH 接线与验证，不复制所谓 dsh-server。

观察不提供 external_id/digest/旧操作失效证明。T3 必须另外确认资源绑定、执行停止及旧 mutation 失效；schema 合法不代表身份关联正确。unknown/not_authoritative/失联/实例变化，以及正常 read_only/absent，全部不能单独解除 uncertain。absent 不代表底层目录不可写。完整约束与可直接消费的请求/响应示例见主契约 §3～6。

无需修改冻结 ResourceManager/AfsPort；AfsObservation 已允许 external_id=null、mode=unknown、digest=null。新的 wire 权威范围比业务安全判断更窄，不扩大现有 port 的保证。以后如需 operation invalidation 契约，须另提最小修订与 F1/T3/消费者影响，本包没有私自加入。

## 实际自检

Windows PowerShell；Node v24.11.1；npm 11.6.2；锁定安装的插件 Vitest v4.1.12。只在本工作树的 `plugins/teamwork` 和 `internal/types` 执行 `npm ci --ignore-scripts --no-audit --no-fund`；无依赖或 lockfile 升级，没有管理员初始化。

| 命令 / 目录 | 实际结果 |
|---|---|
| `npm test -- test/foundation/mount-probe.test.ts` / plugins/teamwork | 1 文件、42 项通过，0 失败；3.88 秒；仅 wire/schema 测试 |
| `npm run typecheck` / plugins/teamwork | 通过，包含新增测试及其导入的公共类型 |
| `npm run check:imports` / plugins/teamwork | 通过：26 公共源文件；数据库注入边界 5 依赖节点、8 正反检查 |
| `node --input-type=module -e 'import { MountProbeRequestSchema, mountProbeJsonSchemas } from "@qap/types/mount-probe"; MountProbeRequestSchema.parse({ mount_name: "review-1", workspace_id: "workspace-1", expected_runtime_instance_id: "instance-1" }); console.log(Object.keys(mountProbeJsonSchemas()))'` / internal/types | Node 实际公共包 self-import、请求解析及 JSON Schema 导出通过 |
| `node plugins/teamwork/node_modules/@biomejs/biome/bin/biome check --config-path=plugins/teamwork/biome.json internal/types/mount-probe.ts internal/types/package.json plugins/teamwork/test/foundation/mount-probe.test.ts` / 根目录 | 最终 3 文件通过，无修正 |
| `git diff --cached --check` / 根目录 | code 提交前通过；交付报告提交前再次检查 |

最初 lint 从根目录未显式选配置，采用默认格式；随后用既有插件配置重格式化并检查通过，package.json 最终仅新增导出。未改 lint 配置。当前工作树没有根 node_modules 或生成的 `.husky/_`，没有修改或禁用 hooks，不声称执行全仓 knip。未重复与本包无关的全仓回归或镜像构建。

## 后续消费与独立验收

- R1：独立 Claude Hono server 实现契约，实例/认证与 managed 执行路由共用；验证读前授权和 412、真实 namespace 及 mountinfo parser。
- R2：ACP server 实现公共端点，Codex/Goose 分别注入可信配置并独立验收；R3 在 DSH 包复用接线。只读不等于可匿名访问。
- T3：按主契约 §6 使用可信资源绑定转换冻结 AfsPort 输入，校验 HTTP/body/请求身份，保持 uncertain；不把 kernel_mount_id 当 AFS 目录 ID，不用当前只读证明旧操作失效。
- Claude：在统一集成 head 上 review 类型/文档一致性及消费者，提供四 Linux runtime、Core 服务身份、每 workspace 凭据、真实 AFS controller/fuse 镜像与挂载传播环境，执行主契约 §7。分别保留 ro/rw/absent、认证/412、路径/子挂载/遮蔽、namespace 不符、FUSE 重启/掉线、迟到 mutation、BYOI 路由和失联证据。
- mountinfo parser、真实认证、实例生命周期、AFS 模式传播、目录身份、digest、产物不可变性与 uncertain 恢复均**未运行验收**。本包没有实现端点，没有把 schema 测试当真实 runtime/AFS 通过。凭据供应和生产传输配置同样待后续装配。

没有已知阻断下游编码的 R0 schema 错误。完成本地提交后停止；未 push、建 PR、合并 main、部署、移动集成分支、启动子 Agent 或向其它 task 发消息；不自动启动 D1。
