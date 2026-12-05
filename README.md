# CodeRuler (Spec / Dev / Drift) · DeepSeek Harness 插件仓库

本仓库包含 DeepSeek Harness 通用治理插件 **CodeRuler (`spec-dev-drift` `0.2.12`)**，兼容 **DeepSeek Harness `>=0.2.2-rc.3 <1.0.0`**（Web、macOS Desktop 与 Windows Desktop）。

## 目录结构

- `packages/m0-probe/`：原样保留 `starter/` 起步包源码、manifest、patch 与离线单测，用于 M0-1 基准探针验证。
- `packages/spec-dev-drift/`：正式插件实现（TypeScript ESM + 原生 DSH 前端插件，零运行时外部依赖，内置 `node:sqlite` 持久化），详见 [插件说明](packages/spec-dev-drift/README.md)。
- `docs/`：开发计划评审、M0 宿主实测回执、[审阅界面需求](docs/review-requirements.md)和[审阅验收](docs/review-acceptance.md)。
- `tools/`：环境初始化（`env.sh` / `env.ps1`）、前端客户端打包（`build-client.mjs`）、发布打包（`pack-release.mjs`）、隐私清洁扫描（`hygiene-check.mjs`）及回执汇总工具。
- `handoff/`（已 gitignore）：上游设计交接资料与源码对照目录。
- `.tools/`（已 gitignore）：便携版 Node 24 工具链（含 `pnpm`）。
- `.lab/`（已 gitignore）：隔离的 DSH_HOME、本地 `pnpm-store`、测试工作区与临时产物。

## 环境前导

### macOS / Linux（zsh / bash）

在仓库根目录执行：

```sh
source tools/env.sh
```

该脚本会自动优先接入 `.tools/node/bin`（如已安装便携版 Node 24），设置 `pnpm_config_store_dir`，在 macOS 下启用 `COPYFILE_DISABLE=1` 避免打包混入 `._*` AppleDouble 元数据文件，并定义 `dsh` 快捷函数。

### Windows（PowerShell）

Windows PowerShell 默认执行策略禁止直接运行 `.ps1` 脚本（包括 `npm.ps1`、`npx.ps1` 与 `tools/env.ps1`），**请勿修改系统执行策略**，可在仓库根目录内联以下前导并通过 `npm.cmd` / `npx.cmd` 调用：

```powershell
$env:PATH="$PWD\.tools\node;$env:PATH"
$env:pnpm_config_store_dir="$PWD\.lab\pnpm-store"
function npm { & npm.cmd @args }
function npx { & npx.cmd @args }
function dsh { & npx.cmd --yes '@deepseek-ai/dsh@0.2.2-rc.3' @args }
```

> **注意**：运行 `dsh` 测试命令前务必设置隔离的 `DSH_HOME`（例如 `$PWD/.lab/web-home`），启动 Web 服务请加 `--no-open`（`dsh web --no-open`），切勿触碰用户日常 `~/.dsh` 或已安装的 Desktop profile。

## 常用命令

```sh
# 校验工具链
node -v
npm -v
dsh --version

# 正式插件检查、构建与发布打包（在 packages/spec-dev-drift 下；Windows PowerShell 用 npm.cmd）
cd packages/spec-dev-drift
npm run typecheck
npm test
npm run build
npm run pack:release

# 汇总 M0 回执矩阵
node tools/receipts-matrix.mjs
```
