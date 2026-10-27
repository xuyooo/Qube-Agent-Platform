# F2 coding handoff

日期：2026-10-27。WP：F2。status=in_review；coding_status=complete；acceptance_status=pending_review / pending_environment。未宣告 G0/G1 或其它发布门禁通过。

## 基线与范围

- worktree：`C:/Users/cn-yongxu02/.codex/worktrees/6c84/agent-platform`。
- branch：`codex/teamwork-f2`。
- base_sha：`25d441cb4f02cce737f0868ebb27327e4080157a`，开工时从干净 detached 工作树创建本分支，未 reset 或复制原 checkout 文件。
- plan_commit：`9fe91f8f1bd7c4c40fb5aae16afcdd0e7e2f17bf`（07 文末串行编码覆盖规则）。
- managed HTTP contract_commit：`7433d6291db0c759944f0673b78cc588733b8eeb`；F0 后续代码 `f182941`、交付 `6d9f406` 均包含于 base。
- F1 code：`a2f7006d5fb5e6f1397ba9435e00974e832c1ce8`；F1 handoff：base `25d441c`。F0/F1 coding complete，独立评审和真实环境仍 pending，按最新规则供编码消费。
- F2 code_head：`ae9e5e583fd1cf3189ffd65760f052e5efe96aaa`。本报告由后续文档提交交付，最终 head 见交付消息或 `git rev-parse codex/teamwork-f2`。
- 只新增 `control-plane/test/managed-runtime/**` 和本报告；不改公共配置、schema、fake、生产 Runtime/Core 或集成分支。
- 没有 push、PR、main 合并、部署、子 Agent、其它 task 消息或启动。

## 文件与实现

| 路径（仓库相对） | 内容 |
|---|---|
| control-plane/test/managed-runtime/http-runtime.ts | implements ManagedRuntimePort；复用冻结路由及输入/输出/error schema；认证、超时、禁止重定向、key 编码、HTTP/body 状态及执行身份校验；无隐式重试 |
| control-plane/test/managed-runtime/http-runtime.test.ts | 直接复用 F1 runtimeContract；loopback HTTP 故障测试、负向 wire 校验、500 组带 seed/trace 的乱序测试 |
| control-plane/test/managed-runtime/runtime-fixture.ts | 为 F1 固定 fixture 身份加每例唯一前缀；保留返回身份；配置真实测试 principal；只清理自己受理/不明的执行，unknown/404/实例漂移不能当停止 |
| control-plane/test/managed-runtime/runtime-fixture.test.ts | 对外部 runner 同一装配复用 F1 suite，验证并行 fixture 隔离、目标清理及 ACK 丢失后未知清理失败 |
| control-plane/test/managed-runtime/runtime.live.ts | 显式外部环境入口；验证四 runtime kind、协议与所有安全能力；必需配置缺失直接失败 |
| control-plane/test/managed-runtime/vitest.live.config.ts | 仅显式调用才运行的外部测试配置；默认单测不会接触外部 runtime |
| control-plane/test/managed-runtime/live-runner.test.ts | 子进程执行完整 live 配置，目标是 F1 loopback HTTP；检查 8 项通过及所有测试执行已定向停止 |
| control-plane/test/managed-runtime/ownership-evidence.ts | P2 用的 O 证据断言：拒绝普通新 turn、保留原 turn 原生响应、无隐藏 AgentCall/新增 runtime 受理；没有实现假 Core 准入 |
| control-plane/test/managed-runtime/ownership-evidence.test.ts | 断言工具正向与反例自测，不能代表真实入口隔离 |
| control-plane/test/managed-runtime/tsconfig.json | F2 定向类型检查（含 live runner、导入的 frozen schema/port/fake） |
| control-plane/test/managed-runtime/README.md | API 用例矩阵、配置、四 runtime 源码映射启动命令、真实环境条件、P2/Claude 验收清单 |

## API / 故障覆盖

- 同 key 并发 10 次：统一执行身份、相同 seq，FakeRuntime acceptedCount=1；更改输入返回 409。
- dispatch/lookup/fence/interrupt 错实例均 412，fake 无受理/fence 副作用；所有请求带认证，鉴权 404 不转成 lookup 缺失。
- lookup 404 必须是 frozen `not_found, authoritative:false`；HTTP 200 携带 not_found 拒绝。schema-valid 但执行身份错配的响应拒绝。
- fence 早于受理、受理后 fence、registry 淘汰/not_authoritative、实例重启/412。
- ACK 丢失的 503 和客户端丢响应均不自动重试；已受理事实可 lookup。HTTP timeout 后 release fake 屏障仍可受理，不能视为未发送。
- delivered 不等于 stopped；迟到中断作用于旧执行，不影响同 Session 下一轮；错误 execution ID 不可中断。
- 旧/重复 seq 不回退、终态吸收更大 seq；500 个固定种子乱序轨迹，失败信息含 seed 与 trace。该项是 fake ordering 证据，不是 Core/领域完整属性门禁。
- 外部装配清理只定向作用于自己创建的身份；丢失事实或无法确认停止时报告人工检查，不做 session-wide kill/replay。

## 实际执行与结果

Windows PowerShell；Node 环境沿本机 v24.11.1；CP 锁定 Vitest v4.1.5。三处均使用已有 lockfile 安装，没有升级依赖或修改 package/lockfile：

```text
control-plane: npm ci --ignore-scripts --no-audit --no-fund
plugins/teamwork: npm ci --ignore-scripts --no-audit --no-fund
internal/types: npm ci --ignore-scripts --no-audit --no-fund
```

以下在 `control-plane` 运行：

| 实际命令 | 最终结果 |
|---|---|
| node node_modules/typescript/bin/tsc -p test/managed-runtime/tsconfig.json | 通过，exit 0 |
| npm test -- test/managed-runtime | 4 文件、41 项通过；含 500 组轨迹；最终运行 23.35 秒 |
| 子进程 npx 对应的 Node/Vitest 显式 live config 调用 | 上述 self-test 实际执行 `node node_modules/vitest/vitest.mjs run -c test/managed-runtime/vitest.live.config.ts`，8 项通过，目标仅 F1 FakeRuntime |
| node node_modules/@biomejs/biome/bin/biome check test/managed-runtime | 10 个 TS/JSON 文件通过，无剩余修正 |
| git diff --cached --check（根目录提交前） | 通过 |

首轮相对导入层级错误导致类型/套件加载失败，已修正；后续模板字符串 lint 错误已修正。中途自动审批服务因额度不足阻断一次只读命令，按指令停止，用户要求继续后恢复；没有绕过审批。最终本范围没有已知失败检查。没有运行无关全仓回归、真实 PG、真实模型或环境门禁。

## Claude / 后续工作包的复现与验收

完整操作见 `control-plane/test/managed-runtime/README.md`。外部入口使用：

```powershell
npx --no-install vitest run -c test/managed-runtime/vitest.live.config.ts
```

必须设置 `MANAGED_RUNTIME_KIND`（claude-code/codex/goose/dsh）、`MANAGED_RUNTIME_URL`、`MANAGED_RUNTIME_TOKEN`、`MANAGED_RUNTIME_WORKSPACE_ID`、`MANAGED_RUNTIME_OWNER_ID`、`MANAGED_RUNTIME_OWNER_REF`、`MANAGED_RUNTIME_ACTOR_ID`、`MANAGED_RUNTIME_SERVICE_ID`、`MANAGED_RUNTIME_PROMPT`。逐 runtime 独立运行，token 由秘密配置注入。

四 runtime 包的现有 build/start 分别在 `agents/claude-code`、`agents/codex`、`agents/goose`、`agents/dsh` 运行 `npm run build` / `npm start`。共同 server 参数 PORT/WORKSPACE_DIR/CP_URL/WORKSPACE_ID/WORKSPACE_TOKEN，具体 backend 命令与系统依赖在 README。现有生产 runtime 尚没有本轮托管路由实现，F2 未启动它们；R1/R2/R3 必须提供真实认证配置、实例身份生命周期、模型/CP 配置和隔离 workspace。入站 managed credential 不等于 server 调 CP 的 WORKSPACE_TOKEN。

真实运行前需提供可控制完成时机的模型/backend fixture：F1 公共套件在 concurrent/fence 观测期间比较稳定快照，不应让自由运行模型改变 seq 再把不确定结果归咎为已通过。fake 不证明真实进程句柄、协议 cancel、bridge LRU 后的 registry 保留或实例重启持久语义。

P2/G1 必须将 O 工具接到真实入口、采集实际 DB/Runtime 证据，验证普通 chat、system-workspaces 直连、MCP、自动投递、pending drain、scheduler/connector，以及 respond/reconnect、停止/删除/重启交错。普通 Chat/AgentCall 回归未运行，不能由本包工具自测替代。

最终统一集成 SHA 仍需 Claude 独立 review，以及真实四 runtime、Core dispatch/interrupt/resolve 属性场景、PG/队列、AFS/probe、Docker/完整 Web 和各后续门禁。F2 coding complete 不等于 acceptance done、G0/G1 通过或发布授权。交付后停止，等待串行调度，不启动 R0。
