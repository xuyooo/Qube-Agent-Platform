# F0 coding handoff — 3.2.1

日期：2026-10-26，Asia/Shanghai。状态：**in_review**。仅 coding 与定向自检完成，真实环境门禁交 Claude 独立验证；未标 done，不能解锁 F1。

## 提交与范围

- Worktree：`C:/Users/cn-yongxu02/.codex/worktrees/3d29/agent-platform`
- Branch：`codex/teamwork-f0`
- 本次 coding base：`ae2e3a8c7afdb932d3d6a40b74bcdafeebe3104b`
- plan_commit：`349a0aa5e6eda9d3cb8285dbe3ac13623d52526a`；执行清单后继 `ae2e3a8c7afdb932d3d6a40b74bcdafeebe3104b`
- 继承 contract_commit：`509b340edd7c6ed3fd98cc075c22b288967a4acb`（未修改领域 ports/schema）
- 本次代码 commit：`f182941fb95b57a9bc7f2fb4ec409c26ecbf568a`
- 最终交付 head 为本报告的纯文档后继提交，见回复中的完整 SHA；审查代码可直接定位上面的代码 commit。
- 本次 F0 收尾是 07 明确授权的例外，无上游 WP；没有把任何未验收依赖视为 done。
- 开工及提交前只读核对集成分支为 `ae2e3a8c7afdb932d3d6a40b74bcdafeebe3104b`，本次没有修改它。05 历史报告未改写。

修改文件：`control-plane/package.json`、`control-plane/src/services/db/pool.ts`、`plugins/teamwork/package.json`、`plugins/teamwork/package-lock.json`。

新增文件：`control-plane/src/services/db/{migrations.ts,migrations.test.ts}`、`control-plane/vitest.teamwork.config.ts`、`control-plane/test/teamwork/{setup.ts,db-harness.ts,harness.test.ts,README.md}`、`plugins/teamwork/scripts/check-database-boundaries.mjs`，以及本报告。

## 实现证据

- `runMigrations(client, absoluteDir, options)` 无全局连接、环境或 cwd 读取。生产 `initDb` 获取并最终释放一个 client，传入原目录及凭据加密 key；文件排序、ledger、逐文件 BEGIN/COMMIT、事务局部 set_config、RESET search_path、ROLLBACK 与错误传播保留。没有改 SQL 文件。
- `test:teamwork` 独立发现本地真实 PG 测试，不进入默认单测或部署 E2E，不设置 passWithNoTests。缺少 TEST_DATABASE_URL 明确失败。
- harness 只使用显式测试 URL（完整 host/user/password/database，port 默认为 5432，sslmode 默认为 disable，可由 URL 指定 TLS）；不读取生产 DATABASE_URL，不重绑定环境变量。已核对 node-postgres 实现并固定连接默认值，避免 PGHOST/PGUSER/PGPASSWORD/PGPORT/PGSSLMODE/PGOPTIONS 意外改变连接。
- 每个测试文件创建随机临时库，记录 OID/owner；应用 pool 与 pg-boss 均连接该库。执行实际 migrations，正常或失败清理只尝试本次库，身份变化拒绝删除，不强制中断外部连接、不按前缀批量删除。被强杀仍可能遗留库，README 明确手工核对方法。
- 四个真实 smoke 覆盖：临时库/双 backend PID/重复迁移/pgcrypto；故障 SQL DDL+ledger 回滚；通过 pg_blocking_pids 确认真实锁等待后释放的唯一 claim；pg-boss 通过 writer client 的 SendOptions.db 入队，reader 验证回滚不可见、提交可见且可领取。
- `@types/pg` 精确固定 8.20.0，仅插件锁文件该依赖变化，未升级 CP/scheduler。
- 新边界检查递归解析 harness 与领域 db 的本地导入，拒绝直接/传递导入 CP 全局 pool、非字面量动态加载、领域库运行时 pg/new Pool/环境读取；迁移执行器限定依赖，拒绝 cwd。setup 只允许 TEST_DATABASE_URL。包含 8 个正反例检查。这是常规 TypeScript 静态边界，不声称抵御任意混淆代码。

## 已执行的定向自检

执行环境 Node 24.11.1；CP 使用锁定 Vitest 4.1.5、pg-boss 12.18.1。真实 PostgreSQL 版本尚无，未虚构。

| 检查 | 实际结果 |
|---|---|
| CP：`npm test -- src/services/db/migrations.test.ts` | 1 文件、4 项通过、0 失败（注入 query 的单测，不是真实 PG） |
| CP 定向 TypeScript | 迁移、生产 pool 包装、harness/setup/smoke/config 全部通过；最终连接配置及释放路径修改后相关文件再次通过 |
| CP：`npm run build` | 通过，生产 esbuild 包含抽取的迁移模块；不等于运行生产服务 |
| CP 定向 Biome | 7 个新增/修改代码与配置文件通过；最终修改文件另行通过 |
| Plugin：`npm run typecheck` | 通过，含 PoolClient/pg-boss Tx 编译样例 |
| Plugin：`npm run check:consumers` | CP/Web/scheduler 3 项契约消费类型检查和 bundle 通过 |
| Plugin：`npm run check:imports` | 公共边界 25 文件通过；数据库注入边界 5 个依赖节点、8 个正反例通过 |
| Plugin：`npm run lint` | 20 文件通过 |
| CP：`npm run test:teamwork`（无连接配置） | **退出 1：1 failed suite，4 tests skipped**，错误明确要求 TEST_DATABASE_URL；只证明缺配置不记绿，不能当作四项 PG smoke 通过 |
| 提交前 `git diff --cached --check` | 通过 |

没有重复已通过且未受影响的整套契约测试，也没有启动子 Agent、其它 task、服务或管理员进程。未 push、合并 main、部署或修改原 checkout。

## Claude 独立验收清单

请针对最终交付 head（代码为 f182941 的后继），按 02 §11/12、03/04/07 验收。无法执行的项目保持未验证，不标 done。

1. Review 迁移语义与生产 initDb finally 释放；确认 harness 的导入闭包不触及全局 pool，URL 不从生产配置推导，失败清理不伤其它库。
2. 提供可销毁专用 PostgreSQL，版本至少 13 且与实际生产支持主版本一致；角色具备 CONNECT、CREATEDB、自建库清理和 CREATE EXTENSION pgcrypto 权限，服务器安装 pgcrypto。通过 shell/CI secret 注入完整 TEST_DATABASE_URL，日志不输出凭据。
3. 在 control-plane 按现有锁文件 `npm ci --ignore-scripts` 后运行 `npm run test:teamwork`。预期四项通过；记录 PostgreSQL 主版本、临时库名/OID、锁竞争与队列证据，以及 teardown 后该临时库不存在、输入管理库未被迁移的独立检查。另验证不可达/权限不足时非零退出与可安全诊断，不能使用 PGlite 替代。
4. 需要复现定向类型检查时，在 control-plane 执行：

```text
node node_modules/typescript/bin/tsc --ignoreConfig --noEmit --strict --skipLibCheck --target ESNext --module ESNext --moduleResolution bundler --types node src/services/db/migrations.ts src/services/db/migrations.test.ts src/services/db/pool.ts test/teamwork/setup.ts test/teamwork/db-harness.ts test/teamwork/harness.test.ts vitest.teamwork.config.ts
```

5. 复核插件：在 plugins/teamwork 执行 `npm ci --ignore-scripts`、`npm run typecheck`、`npm run check:imports`、`npm run check:consumers`。这些不能替代完整 Web 或镜像验收。
6. Docker 与完整 Web 门禁此前缺少环境，本轮未重复尝试。具备 Docker/镜像源/npm 网络后从仓库根执行：

```text
docker build -f control-plane/Dockerfile --target frontend-builder -t qap-teamwork-f0-web .
docker build -f control-plane/Dockerfile -t qap-teamwork-f0-cp .
docker build -f scheduler/Dockerfile -t qap-teamwork-f0-scheduler .
docker run --rm qap-teamwork-f0-cp node dist/teamwork-contract-smoke.js
docker run --rm qap-teamwork-f0-scheduler node dist/teamwork-contract-smoke.js
```

frontend-builder 会实际执行完整 Web `npm run build` 并使用既有 Host/SDK 单例布局；后两条仅执行 schema 加载 smoke，不启动服务或连接生产。记录构建日志、最终镜像外部依赖解析结果与 React/SDK 单例；不要用契约 fixture/esbuild 或本地 smoke 代替。

真实 Runtime/AFS、F1/F2 行为、领域 D/M 属性测试不属于本次已验证范围。Claude 完成后由用户/INT 确认 F0 done 并纳入集成分支；本任务不自动推进 F1。
