# 开发计划评审与执行优化说明

本文档基于交接包 `spec-dev-drift-plan-r2` 的《开发计划第 2 稿》及本地执行环境实测结果编写，记录现场差异、执行顺序调整、零依赖构建策略、风险排序及工期评估。

## 1. 现场环境差异与应对

| 项目 | 第 2 稿基线假设 | 本机实测情况 | 处理策略 |
| --- | --- | --- | --- |
| Node / npm | 终端直接提供 Node >= 24.9 及 npm | 系统 PATH 无全局 `node` / `npm`；仅 `~/.dsh` 受管运行时内含 Node 24.21.0（无 npm） | 从官方下载并校验 SHA-256 的便携版 Node 24（`.tools/node/`），通过 `tools/env.ps1` 注入会话 PATH |
| Web 宿主（0.2.2-rc.3） | 通过 `npx --yes @deepseek-ai/dsh@0.2.2-rc.3` 获取 | npm registry 可直连且存在 `0.2.2-rc.3` | 使用隔离目录 `.lab/web-home` 作为 `DSH_HOME`，严禁写入用户 `~/.dsh` |
| Desktop 宿主（0.2.2-rc.3） | 独立测试账户或虚拟机装有 rc.3 Desktop | 本机安装的是 `0.2.2-rc.5`（`D:\apps\dsh`），且绑定用户日常 profile | 本轮不触碰日常 Desktop profile，将 rc.3 Desktop 的 `M0-1..M0-6` 统一登记为 `blocked`，待提供隔离 rc.3 Desktop 环境后补测；仅对 rc.5 自带 Electron 运行时做只读内存 SQLite 观测 |

## 2. 执行顺序优化：先建 M2 核心，再入宿主验 M0-2/M0-3

- **原顺序**：先写一次性 M0 持久化探针 → 实测 → 丢弃或重写 M2 核心。
- **优化顺序**：先在离线单测驱动下实现 M2 核心模块（稳定序列化与摘要、工作稿快照、Myers 统一 diff、基于 `node:sqlite` 的状态库与事务、决定与幂等、`applyApproved` 逐文件写入与恢复、案例与判例服务），再通过 `SDD_M0_DIAGNOSTICS=1` 开关在正式插件包内挂载 `/sdd-m0-store` 诊断命令，直接把真实生产存储与恢复代码放进 `0.2.2-rc.3` Web 宿主进程完成 `M0-2` 与 `M0-3` 实测。
- **收益**：避免编写一次性存储探针代码，宿主实测结果直接覆盖正式落盘引擎，预计节省 1–2 人日。

## 3. 单一归档贯穿到底

- 保留 `packages/m0-probe/` 原样对照 `starter/`，用于 `M0-1` 基准验证。
- 正式插件包从当前阶段起即命名为 `spec-dev-drift`（当前阶段设为 `private: true`、`0.1.0-dev.0`、`UNLICENSED`）。
- 诊断命令 `/sdd-m0-store` 仅在显式设置 `SDD_M0_DIAGNOSTICS=1` 时注册，默认不暴露；进入 M5 发行准备前从打包清单与源码中移除或剥离。

## 4. 零运行时依赖与 TypeScript 擦除语法策略

- **零外部运行时依赖**：仅使用 Node 内置模块（`node:sqlite`、`node:crypto`、`node:fs`、`node:path`、`node:url` 等），不随包分发原生二进制扩展（避免 Node 与 Electron ABI 差异风险）。
- **宿主契约本地化**：依据交接包 `references/dsh/contracts/*.d.ts` 在 `packages/spec-dev-drift/src/host/dsh-types.ts` 中维护结构化类型声明，开发与运行期均不依赖上游 DSH npm 包。
- **可擦除 TypeScript 语法**：`tsconfig` 启用 `erasableSyntaxOnly`、`verbatimModuleSyntax`、`allowImportingTsExtensions`（构建时启用 `rewriteRelativeImportExtensions`）。源码禁止使用 `enum`、参数属性与 `namespace`，使得 Node 24 可直接运行 `.ts` 测试文件，`tsc` 仅负责静态类型检查与输出 `dist/`。

## 5. 风险排序

1. **高风险 · M0-4 可信人工来源（待下一轮专题攻关）**：rc.3 `CommandInvocation` 形参自身不携带调用方身份证明。候选落地路径有两条：
   - 路径 A：命令仅通过 owner Peer 的客户端适配器触发，并叠加 `dsh-user-questions` 的 `approval` intent 阻塞确认卡（其 `ask()` 会拒绝 `origin === 'subagent'` 的会话）；
   - 路径 B：使用 Gateway `@Remote` 方法配合 `remoteAccess` 的 owner 判定。
   在尚未通过宿主源码核验并实测确认来源证明前，绝不放行自动审批，提案一律保留待审。
2. **中风险 · M0-5 独立只读子会话与模型覆盖**：需核验 rc.3 subagent spawn 传递独立只读 preset 时对写工具、shell、PTC、MCP 及间接委派工具的拦截范围，以及 `provider / model / reasoning_effort` 继承与覆盖边界。
3. **已收敛 · 持久化与崩溃恢复**：经离线验证 `node:sqlite` 可用；通过 `WAL` + `BEGIN IMMEDIATE` + 唯一 `op_id` + 逐文件 `apply_files` 日志 + 同目录临时文件原子替换实现并发互斥与进程重启恢复。

## 6. 机读证据与状态矩阵

所有宿主实测与阻塞状态统一以 JSON 回执存入 `docs/m0/receipts/<check>.<profile>.json`，由 `tools/receipts-matrix.mjs` 自动汇总为 `docs/m0/STATUS.md`，后续 M1–M5 直接复用该证据结构生成发布验收矩阵。

## 7. 工期重估

维持第 2 稿 **20–30 人日** 基线估算不变（其中 M2 核心与 M0-2/M0-3 合并执行可消化工具链适配开销；内置审批页仍单列 3–5 人日或视 M0-6 试接结论排入 v0.2）。Desktop `blocked` 项属外部测试环境依赖，待维护者提供独立 rc.3 Windows Desktop 环境后按单补测。
