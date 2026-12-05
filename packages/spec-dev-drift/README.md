# spec-dev-drift (CodeRuler)

DeepSeek Harness（DSH）的 **CodeRuler · Spec / Dev / Drift** 治理、原生前端控制中心、Word 修订式提案审阅、可溯源规范档案库与角色 Token 统计插件（`0.2.11`）。

## 核心能力

- **底部自动派发开关**：会话输入栏左侧新增 `CodeRuler 自动派发` 开关；启用后主 Agent 根据任务性质通过 `sdd_dispatch` 自动委派给 **Spec / Dev / Drift** 子代理。该会话产生待审阅提案时，开关变黄并显示「待审阅」。
- **侧边栏「CodeRuler」控制中心**（位于「自动化任务」下方）：
  - 通过顶部下拉菜单切换角色配置、Token 分析、提案审阅和规范档案。内容区支持独立滚动。
  - **角色与模型配置**：分别配置 `Spec`、`Dev`、`Drift` 的**默认角色模型（一级）**与 **Spec/Dev 下级子代理模型（二级 Helper）**（支持 Codex / Gemini OAuth 等实时 DSH 目录模型及 `reasoningEffort`），以及最大并行 Dev 数、下级派生开关和 `auditOn` 触发条件。
  - **Token 消耗分析**：展示 Lead / Spec / Dev / Drift 角色细分占比（含一级主模型 vs 二级子代理拆分）、模型路由消耗分布、总览、**按项目分析**与**按会话分析**，支持时间范围筛选与清空记录。
- **项目会话内「审阅」视图（Word 修订模式）**：
  - 在会话顶部与「对话 / 轨迹 / 编队」并列展示 **审阅** 页签，按文件与修订块展示红色删除线/绿色下划线 Diff。
  - 支持单栏差异与左右对照。Markdown 文件可独立切换源码和渲染预览。审阅时临时收起应用侧栏，审阅和档案页均可折叠会话输入框。
  - 支持单条/多条或全部 **`✓ 接受此条` / `✗ 暂不接受`** 勾选，执行 **全部批准并应用** 或 **分条批准已选**（仅应用选中 hunk，剩余未批准修订自动基于新磁盘基线重组为下一版等待续审）。
  - 支持精确到修订块与具体代码行的 **Word 审阅批注**（增删改），并一键 **退回并要求 Spec 重新修改**（保存批注记录并将结构化修订指令发回当前会话）。
- **项目会话内「档案」视图（全量可溯源非代码台账）**：
  - 集中管理并溯源 **软件规范**、**开发规范**、**判例法文档**、**治理文档** 与结构化 **判例 / 案例库**。
  - 查看正文、交互式条款大纲、每次提案/人工批准的完整版本溯源时间线；支持对单个文档、单条章节条款或单个判例 **直接提问** 或 **要求 Spec 修订**，以及 **在线编辑并提交「审阅」** 或直接记录溯源生效。
- **独立只读审计隔离**：`Drift` 强制运行于 `sdd-drift-readonly` 只读预设与 `spec-dev-drift/drift-guard`，禁止修改文件或派生下级代理；所有持久化状态使用 Node 内置 `node:sqlite`，**零外部运行时依赖**。

## 兼容环境

- **DeepSeek Harness**：`>=0.2.2-rc.3 <1.0.0`（Web、macOS Apple Silicon / Intel Desktop 与 Windows Desktop 通用单一 `.tgz` 插件包）
- **Node.js**：`>=24.9.0`（需内置 `node:sqlite`）

## 安装方式

请使用实际放置插件包的绝对路径替换下方 `<插件包绝对路径>`：

### 1. 图形界面安装（Desktop 与 Web 通用推荐）

1. 打开 DeepSeek Harness 侧边栏 **插件 → 添加插件**。
2. 在包来源输入框填入 `<插件包绝对路径>/spec-dev-drift-0.2.11.tgz`。
3. 检查通过后完成安装，点击 **立即启用**。

### 2. Web CLI 安装

```sh
dsh plugin --profile web add <插件包绝对路径>/spec-dev-drift-0.2.11.tgz
```

### 3. Desktop CLI 安装

> 注意：执行前请先启动过一次桌面端以初始化其 profile，并**完全退出**桌面端应用，再使用桌面端自带的 `dsh` 命令执行安装；完成后重新打开桌面端即可。

```sh
dsh plugin --profile desktop add <插件包绝对路径>/spec-dev-drift-0.2.11.tgz
```

## 与 Codex / Gemini 订阅登录主模型联用

- **原生兼容所有 DSH 主模型提供方**：本插件不硬编码任何厂商名或修改凭据链路，可与 `openai-codex` OAuth 以及第三方 Codex / Gemini 订阅 OAuth 提供方插件无缝联用。
- **双层模型默认继承**：`spec`、`dev`、`drift` 的一级角色模型及 `spec`、`dev` 的二级下级子代理模型默认均为 `inherit`，可在「CodeRuler → 角色与模型配置」或 `/sdd settings` 中按需独立指定。

## 常用 `/sdd` 命令速览

- `/sdd mode [on|off|status]` — 查看或切换自动角色派发
- `/sdd stats [all|7d|24h]` — 查看各角色 Token 消耗统计
- `/sdd settings <list|set|clear|set-sub|clear-sub> ...` — 管理一级角色与二级下级子代理模型
- `/sdd status` — 查看当前工作区的提案、案例与角色模型设置
- `/sdd config` — 查看当前项目配置
- `/sdd route <bugfix|spec|audit>` — 预演任务路由结论
- `/sdd cases [OBSERVING|EXEMPT|GRADUATED | clause <clauseRef>]` — 查询案例与判例
- `/sdd recover` — 恢复未完成的应用事务
- `/sdd review <approve|return|reject> <proposalId>@<revision> <digestOr8Hex> [说明]` — 主机可信确认审批
- `/sdd help` — 显示完整命令帮助

## M0 诊断开关

默认安装与加载**不会**注册任何测试诊断命令。仅当环境变量显式设置 `SDD_M0_DIAGNOSTICS=1` 时才会挂载 `/sdd-m0-store`，供开发者在隔离环境中验证持久化、审批互斥与崩溃恢复。
