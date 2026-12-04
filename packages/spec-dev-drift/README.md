# spec-dev-drift

DeepSeek Harness（DSH）的 **Spec / Dev / Drift** 三角色协作、规范提案审批与独立只读审计插件（`0.1.0`）。

## 核心能力

- **三角色分工与内置技能**：注册 `sdd-spec`、`sdd-dev`、`sdd-drift` 技能与共享治理规程，并在独立只读预设 `sdd-drift-readonly` 中强制挂载工具守卫（`spec-dev-drift/drift-guard`）。
- **草稿提案与可信人工审批**：通过 `sdd_propose`、`sdd_request_review` 等非授权工具起草规范差异与观察案例；正式裁决与工作区落盘仅通过人类触发的 `/sdd review` 与主机可信确认适配器完成。
- **持久化状态与崩溃恢复**：内置 SQLite（`node:sqlite`）存储提案、修订、裁决、应用事务与案例判例，零外部运行时依赖。

## 兼容环境

- **DeepSeek Harness**：`>=0.2.2-rc.3 <1.0.0`（Web 与 Desktop 桌面端通用单一 `.tgz` 插件包）
- **Node.js**：`>=24.9.0`（需内置 `node:sqlite`）

## 安装方式

请使用实际放置插件包的绝对路径替换下方 `<插件包绝对路径>`：

### 1. 图形界面安装（Desktop 与 Web 通用推荐）

1. 打开 DeepSeek Harness 侧边栏 **插件 → 添加插件**。
2. 在包来源输入框填入 `<插件包绝对路径>/spec-dev-drift-0.1.0.tgz`。
3. 检查通过后完成安装，点击 **立即启用**。

### 2. Web CLI 安装

```sh
dsh plugin --profile web add <插件包绝对路径>/spec-dev-drift-0.1.0.tgz
```

### 3. Desktop CLI 安装

> 注意：执行前请先启动过一次桌面端以初始化其 profile，并**完全退出**桌面端应用，再使用桌面端自带的 `dsh` 命令执行安装；完成后重新打开桌面端即可。

```sh
dsh plugin --profile desktop add <插件包绝对路径>/spec-dev-drift-0.1.0.tgz
```

## 与 Codex / Gemini 订阅登录主模型联用

- **原生兼容所有 DSH 主模型提供方**：本插件源码、技能与组合包补丁不硬编码任何模型或厂商名称，不修改 `llm`、`credentials`、`authorization` 或 `agent-default-model`，可与内置的 `openai-codex` OAuth 订阅登录（`llm-pi-ai`）以及第三方 Codex / Gemini 订阅 OAuth 提供方插件（通过 `ctx.llm` 与 `ctx.authorization` 注册）直接联用。
- **默认继承主模型**：`spec`、`dev`、`drift` 三个角色默认采用 `inherit` 策略，子代理直接复用当前主会话正在使用的 Codex 或 Gemini 模型与凭据，无需额外配置。
- **跨模型工具 Schema 严格兼容**：插件导出的全部 6 个工具均采用单字符串 `type` 与完整属性声明，无 `type: [...]` 数组类型或无属性空对象，兼容 OpenAI Codex、Google Gemini 严格式函数声明与 DSH PTC 模式。
- **可选按角色独立覆盖**：若希望特定角色改用其他已配置的路线，可通过 `/sdd settings` 单独设置或恢复继承：
  - 查看当前配置：`/sdd settings list`
  - 为某角色指定模型：`/sdd settings set <profile|project> <spec|dev|drift> <provider> <model> [effort]`
  - 恢复继承主模型：`/sdd settings set <profile|project> <spec|dev|drift> inherit`
- **说明**：`subagent-codex` 等外部 CLI 子智能体适配器属于子代理运行器，而非主会话 LLM 提供方；如需以 Codex / Gemini 订阅作为**主模型**与本插件联用，请在 DSH 模型提供方中配置对应的 Codex / Gemini OAuth 路线。

## 常用 `/sdd` 命令速览

- `/sdd status` — 查看当前工作区的提案、案例与角色模型设置
- `/sdd config` — 查看当前项目配置
- `/sdd route <bugfix|spec|audit>` — 预演任务路由结论
- `/sdd cases [OBSERVING|EXEMPT|GRADUATED | clause <clauseRef>]` — 查询案例与判例
- `/sdd recover` — 恢复未完成的应用事务
- `/sdd settings <list|set|clear> ...` — 管理 profile / project 级角色模型覆盖
- `/sdd review export <proposalId>[@<revision>] [relativeOutPath]` — 导出只读 HTML 审阅视图
- `/sdd review <approve|return|reject> <proposalId>@<revision> <digestOr8Hex> [说明]` — 主机可信确认审批
- `/sdd help` — 显示完整命令帮助

## M0 诊断开关

默认安装与加载**不会**注册任何测试诊断命令。仅当环境变量显式设置 `SDD_M0_DIAGNOSTICS=1` 时才会挂载 `/sdd-m0-store`，供开发者在隔离环境中验证持久化、审批互斥与崩溃恢复。
