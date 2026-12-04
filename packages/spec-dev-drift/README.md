# spec-dev-drift

DeepSeek Harness (`0.2.2-rc.3`) 通用 Spec / Dev / Drift 协作与审批插件（开发版 `0.1.0-dev.0`）。

## 运行时约束

- 目标宿主：`@deepseek-ai/dsh@0.2.2-rc.3`（Node `>=24.9.0`，需内置 `node:sqlite`）。
- 零外部运行时依赖，仅使用 Node 内置模块。
- 使用 TypeScript 可擦除语法（`erasableSyntaxOnly`），Node 24 直接运行 `.ts` 测试文件，`tsc -p tsconfig.build.json` 产出 `dist/`。

## M0 诊断开关

默认加载不注册测试诊断命令。仅当环境变量 `SDD_M0_DIAGNOSTICS=1` 时注册 `/sdd-m0-store`，用于 M0-2/M0-3 在真实宿主进程中验证 SQLite 落盘、互斥决定与崩溃恢复。
