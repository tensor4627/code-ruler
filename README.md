# Spec / Dev / Drift · DSH 通用开发插件仓库

本仓库基于交接包 `spec-dev-drift-plan-r2-handoff.zip`（设计第 2 稿）开发，宿主目标版本锁定为 **DeepSeek Harness 0.2.2-rc.3**（Web 与 Windows Desktop）。

## 目录结构

- `packages/m0-probe/`：原样保留 `starter/` 起步包源码、manifest、patch 与离线单测，用于 M0-1 基准探针验证。
- `packages/spec-dev-drift/`：正式插件实现（TypeScript ESM，零运行时外部依赖，内置 `node:sqlite` 持久化）。
- `docs/`：开发计划评审文档与 M0 宿主实测回执（`docs/m0/receipts/`、`docs/m0/STATUS.md`）。
- `tools/`：环境初始化脚本、回执汇总脚本与 M0 并发测试辅助工具。
- `handoff/`（已 gitignore）：交接包原样解压对照资料及上游 rc.3 源码快照。
- `.tools/`（已 gitignore）：便携版 Node 24 工具链（含 `pnpm`）。
- `.lab/`（已 gitignore）：隔离的 DSH_HOME（`web-home`、`web-home-2`）、`pnpm-store`、测试项目工作区、打包产物、运行日志与截图证据。

## 环境前导（PowerShell）

Windows PowerShell 默认执行策略禁止直接运行 `.ps1` 脚本（包括 `npm.ps1`、`npx.ps1` 与 `tools/env.ps1`），**请勿修改系统执行策略**，直接在命令行内联以下前导并通过 `npm.cmd` / `npx.cmd` 调用：

```powershell
$env:PATH="D:\data\dsh-plugins\code-ruler\.tools\node;$env:PATH"
$env:pnpm_config_store_dir="D:\data\dsh-plugins\code-ruler\.lab\pnpm-store"
function npm { & npm.cmd @args }
function npx { & npx.cmd @args }
function dsh { & npx.cmd --yes '@deepseek-ai/dsh@0.2.2-rc.3' @args }
```

> **注意**：运行 `dsh` 测试命令前务必设置隔离的 `$env:DSH_HOME`（例如 `.lab\web-home`），启动 Web 服务请加 `--no-open`（`dsh web --no-open`），切勿触碰用户日常 `~/.dsh` 或已安装的 Desktop profile。

## 常用命令

```powershell
# 校验工具链
node -v
npm.cmd -v
dsh --version

# 正式插件检查（在 packages/spec-dev-drift 下）
cd packages/spec-dev-drift
npm.cmd test
npm.cmd run typecheck
npm.cmd run build
npm.cmd run pack

# 汇总 M0 回执矩阵
node tools/receipts-matrix.mjs
```
