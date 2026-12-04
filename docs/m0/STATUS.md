# M0 宿主实测与阻塞状态矩阵

本文件由 `tools/receipts-matrix.mjs` 根据 `docs/m0/receipts/*.json` 自动生成。

- passed: 3
- failed: 0
- blocked: 6
- not_run: 3

| 检查项 | Profile | DSH | Node / Electron | 状态 | 归档 SHA-256（前 12 位） | 观测摘要 / 阻点 | 回执 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| M0-1 | desktop | 0.2.2-rc.5 (observed only; target rc.3 unavailable) | node 24.21.0 / electron 44.7.0 | `blocked` | - | 本机已安装 DeepSeek Harness Desktop 0.2.2-rc.5（node 24.21.0 / electron 44.7.0），未安装 rc.3 Desktop。；阻点: 本机 Desktop 为 0.2.2-rc.5 且为用户日常 profile，无隔离 rc.3 Desktop 测试环境 | [JSON](receipts/M0-1.desktop.json) |
| M0-1 | web | 0.2.2-rc.3 | node 24.23.0 (npx launcher runtime) | `passed` | `eb569a411643` | 自动化 UI 操作（非人工）：1) 安装需 pnpm（已向便携 Node 安装 pnpm 12.26.0）；2) 命令入口无需配置模型，关闭引导弹窗即可在输入框触发 /sdd-m0-probe；3) 首次执行通过 POST /api/commands/execute 返回 {"probe":"sdd-m0","sqlite":"memory-roundtrip","status":"passed"}（欢迎页未直接弹窗显示，对话视图可见日志行 sdd-m0-probe · ...）；4) plugin remove 后从 / 补全消失，提交被当作普通 prompt 发往 /api/session/prompt 并因 MISSING_CREDENTIAL 失败；5) 重新 add 后恢复且仅出现一次，再次执行返回 passed；6) Web 目录选择器 POST /api/directoryPicker/pick 在自动化 webview 中返回 status 0，会话停在默认工作区。 | [JSON](receipts/M0-1.web.json) |
| M0-2 | desktop | 0.2.2-rc.5 (observed only; target rc.3 unavailable) | node 24.21.0 / electron 44.7.0 | `blocked` | - | 在 rc.5 Desktop 可执行文件上以 ELECTRON_RUN_AS_NODE=1 执行只读内存探针 probe-sqlite.cjs 返回 {"node":"24.21.0","electron":"44.7.0","sqlite":"3.53.4","rollback":true}；此项仅为 rc.5 运行时观测，不代表 rc.3 Desktop 插件进程持久化通过。；阻点: 本机 Desktop 为 0.2.2-rc.5 且为用户日常 profile，无隔离 rc.3 Desktop 测试环境 | [JSON](receipts/M0-2.desktop.json) |
| M0-2 | web | 0.2.2-rc.3 | node 24.23.0 (npx launcher runtime) | `passed` | `757a0884bcf6` | 自动化 UI 操作（非人工）+ 跨进程实测：1) 在隔离 DSH_HOME (.lab/web-home-2) 以 SDD_M0_DIAGNOSTICS=1 安装 spec-dev-drift@0.1.0-dev.0，/sdd-m0-store selftest 在真实宿主进程中打开文件型 SQLite（.lab/web-home-2/plugin-data/spec-dev-drift/v1/state.sqlite，journal_mode=wal，schemaVersion=1），完成提案创建、批准、同 opId 幂等重放（idempotentReplay=true）、同修订冲突拒绝（conflictRejected=true）、文件写入及关闭重开读回（reopenedState=applied）；2) 宿主运行持有数据库期间，另起 node tools/m0/contend.mjs 对同库新提案并发提交 approve 与 reject，winnerCount=1 且另一方返回 already_decided，随后宿主内 /sdd-m0-store status 读到 contendDecisionsCount=1。 | [JSON](receipts/M0-2.web.json) |
| M0-3 | desktop | 0.2.2-rc.5 (observed only; target rc.3 unavailable) | node 24.21.0 / electron 44.7.0 | `blocked` | - | 受限于无隔离 rc.3 Desktop 测试环境，未在 Desktop 插件进程中执行恢复实测。；阻点: 本机 Desktop 为 0.2.2-rc.5 且为用户日常 profile，无隔离 rc.3 Desktop 测试环境 | [JSON](receipts/M0-3.desktop.json) |
| M0-3 | web | 0.2.2-rc.3 | node 24.23.0 (npx launcher runtime) | `passed` | `757a0884bcf6` | 自动化 UI 操作（非人工）：在真实 rc.3 Web 宿主进程内实测两次 SIGKILL 进程中断与重启恢复（仅报告进程重启恢复，不声称掉电耐久）：1) /sdd-m0-store crash-after-decision 在提交 apply_operations/applying 后以 SIGKILL 终止宿主（磁盘两文件保持基线），重启后执行 /sdd-m0-store recover 返回 recoveredCount=1、verifiedDoneCount=2、filesWrittenCount=2，两文件均达到目标内容；2) /sdd-m0-store crash-after-file 在写入第一文件后 SIGKILL 终止宿主（磁盘第一文件为目标值、第二文件仍为基线），重启后执行 recover 返回 verifiedDoneCount=2、filesWrittenCount=1（已写文件只核对一次，未重复写入），两文件均达到目标内容；第三种内容冲突保留已在离线测试 tests/concurrency-and-crash.test.ts 中通过。 | [JSON](receipts/M0-3.web.json) |
| M0-4 | desktop | 0.2.2-rc.5 (observed only; target rc.3 unavailable) | node 24.21.0 / electron 44.7.0 | `blocked` | - | 受限于无隔离 rc.3 Desktop 测试环境，未在 Desktop 中验证人工确认来源。；阻点: 本机 Desktop 为 0.2.2-rc.5 且为用户日常 profile，无隔离 rc.3 Desktop 测试环境 | [JSON](receipts/M0-4.desktop.json) |
| M0-4 | web | 0.2.2-rc.3 | - | `not_run` | - | 待下一轮计划：验证宿主可信人工确认来源及对模型伪造命令的拦截。 | [JSON](receipts/M0-4.web.json) |
| M0-5 | desktop | 0.2.2-rc.5 (observed only; target rc.3 unavailable) | node 24.21.0 / electron 44.7.0 | `blocked` | - | 受限于无隔离 rc.3 Desktop 测试环境，未在 Desktop 中验证独立只读子会话与模型路由。；阻点: 本机 Desktop 为 0.2.2-rc.5 且为用户日常 profile，无隔离 rc.3 Desktop 测试环境 | [JSON](receipts/M0-5.desktop.json) |
| M0-5 | web | 0.2.2-rc.3 | - | `not_run` | - | 待下一轮计划：验证独立只读 Drift 子会话及默认继承/角色模型覆盖。 | [JSON](receipts/M0-5.web.json) |
| M0-6 | desktop | 0.2.2-rc.5 (observed only; target rc.3 unavailable) | node 24.21.0 / electron 44.7.0 | `blocked` | - | 受限于无隔离 rc.3 Desktop 测试环境，未在 Desktop 中试接内置审批页。；阻点: 本机 Desktop 为 0.2.2-rc.5 且为用户日常 profile，无隔离 rc.3 Desktop 测试环境 | [JSON](receipts/M0-6.desktop.json) |
| M0-6 | web | 0.2.2-rc.3 | - | `not_run` | - | 待下一轮计划：评估内置审批页客户端扩展与人工回调，决定是否排入 v0.2。 | [JSON](receipts/M0-6.web.json) |
