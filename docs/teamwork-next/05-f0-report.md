# F0 交付记录（3.1）

日期：2026-10-26，Asia/Shanghai。状态：in_review；代码与本地契约检查已完成，**3.1 镜像及完整 Web 构建门禁未完成，不能记为 F0 全部验收通过**。

| 字段 | 值 |
|---|---|
| worktree | C:/Users/cn-yongxu02/.codex/worktrees/3d29/agent-platform |
| branch | codex/teamwork-f0 |
| base_sha | 3a0540eb35614ed4e2951a524052753a4dff15fc（开工时本地 origin/main，未 fetch） |
| plan_version | 3.1-draft |
| plan_commit | 原目录方案未提交，INT 尚未提供；不虚构 SHA |
| contract_commit（候选） | 509b340edd7c6ed3fd98cc075c22b288967a4acb |
| 先前实现提交 | 7433d6291db0c759944f0673b78cc588733b8eeb；由 3.1 增补提交继承 |
| 本地方案快照 | 509b340 包含复制的 3.1 文档；不表示原目录或集成分支已提交 |
| head_sha | 报告是随后纯文档提交；最终精确 head 见交付回复及 git rev-parse HEAD |
| 发布/环境验收 | 未发布、未部署、未连接生产 |

## 已交付与 3.1 差异

保留此前 ManagedExecution/ManagedSession、完整领域/API/工具 schema、WorkItem、TeamworkClient、Tx/WithTx、协作者 ports 和空入口。新增通用 PluginGuard/PluginGuardRegistry、McpScopeRegistry/Registration 及认证上下文 schema；Core 无 Task/Run 导入。F1 的 FakeAfs、Clock、Queue、Runtime HTTP、全部协作者及两个 registry 均有明确接口，不实现 fake。

Plugin 测试发现 test/**/*.test.ts，CP 纳入 test/managed-runtime/**/*.test.ts。F1/F2 无需自行修改发现配置。Tx 提取 PoolClient.query 和 SendOptions.db，编译样例将 query/executeSql 绑定同一 client，不用 unknown/any 隐藏连接，不使用 pool.query。

3.1 补上两份 Dockerfile 的源码 COPY、插件逐包安装、最终镜像 smoke；scheduler 新增生产 zod，锁文件仅新增该依赖（12 行新增/1 行修改），保留原格式。CP 生产依赖本来已有 zod。CP/scheduler/Web tsconfig 与 Vite 加入真实源码路径，消费检查现在使用这些实际配置，不再注入测试专用 paths。

根保持非 workspace，根 package-lock.json 存在但不管理子包；无依赖变化的包不刷新锁文件。Web 插件没有安装第二份 React，Host 继续提供 React/SDK；I1c 的最终 IIFE 接线仍需验证单例和外置依赖。

SQL 预留 149_managed_executions.sql、150_teamwork_domain.sql、151_teamwork_cutover.sql、152_teamwork_members.sql，均位于 control-plane/migrations，未创建空 SQL。04 清单更新 NEW/MODIFY/DELETE、R0 和 I1a/I1b/I1c 归属及依赖；新版 03 为依赖唯一来源。

## 实际验证

| 检查 | 结果 |
|---|---|
| plugins/teamwork：npm run typecheck | 通过，含真实 pg/pg-boss 事务参数编译样例和新 registry 类型 |
| plugins/teamwork：npm test | 2 个文件，12 项通过，0 失败 |
| plugins/teamwork：npm run check:imports | 通过，25 个源码文件 |
| plugins/teamwork：npm run build | 通过，生成 JS/声明文件 |
| plugins/teamwork：npm run check:consumers | CP/Web/scheduler 均通过契约 fixture 类型检查及 esbuild bundle；Web 无 pg/pg-boss |
| 本地 build-smoke.mjs + node 输出 | 通过，外部 zod 加载成功；分别在插件依赖环境和 internal/types 既有 zod 4.3.6 下运行 |
| Biome | 原包 lint 17 文件通过；3.1 新增/修改 5 个契约、脚本和测试文件定向检查通过；其余配置改动保持原格式 |
| Docker 可用性 | Get-Command docker 返回不存在；明确输出 DOCKER_UNAVAILABLE: executable not found |
| CP/scheduler 镜像构建及最终镜像 smoke | **未执行/待验收**；Dockerfile 已加入检查，但不能把本地 node smoke 当成镜像通过 |
| Web npm run build（完整 tsc -b + vite） | **未执行/待验收**；仅契约消费 bundle 通过，不代表产品完整构建 |

消费 fixture 使用本包 TypeScript 6，继承各消费者实际配置；Web 全量 TypeScript 5.6 构建仍待执行。没有运行真实 PG、Runtime、AFS 或 500 种子属性测试，没有实现 F1/Core/Runtime/业务模块，不将 schema 测试当成运行时安全测试。

原目录已安装 pg 8.20.0、@types/pg 8.20.0、pg-boss 12.18.1；本包 pg-boss 固定 12.18.1。pg-boss 实际公开数据库类型名为 Db，本实现提取公开 SendOptions.db。库参数/返回行的宽类型保留，但连接接口不是 opaque unknown/any。

首次 schema 测试因枚举 pageSchema 工厂失败，导入扫描因误扫 node_modules 失败，均已修复重跑全绿；一次格式命令引用不存在文件，最终实际文件检查通过。新增文档 EOF 空行告警在报告提交中修正。中断期间审批服务额度不足的调用未执行，恢复后按正常审批机制续做；未绕过审批、未启动管理员进程或沙箱初始化。未执行全仓 Knip；根依赖/本 worktree Husky 安装钩子未安装，未关闭或绕过钩子。

## 剩余验收与开工判定

具备环境的执行者须从仓库根运行 `docker build -f control-plane/Dockerfile -t qap-teamwork-f0-cp .` 和 `docker build -f scheduler/Dockerfile -t qap-teamwork-f0-scheduler .`；最终阶段必须出现加载 smoke 成功。可再用 `docker run --rm <image> node dist/teamwork-contract-smoke.js` 独立确认，禁止连接生产或启动默认服务。Web 完整构建需先按锁文件安装本地 Web、internal/types 和插件依赖，再运行 Web 的 npm run build。此处仅提供待执行命令，未声称已运行。

**严格按 3.1：F0 尚不能标 done，F1/F2/P1/D1/U1 不应自动开工。** INT 可先审查候选契约，但必须补齐上述构建门禁并确认依赖提交已合入；R1/R2 还必须满足新版 R0。没有自动唤醒任何 task；当前并发上限 1。

最终只有本地提交，没有 push、PR、main 合并、发布或部署，原 checkout 未修改。即使 F0 最终验收通过，G0 仍需 F1/F2，G2 仍需 G2-D 与 G2-E。
