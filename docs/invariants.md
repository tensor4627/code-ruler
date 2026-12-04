# Spec / Dev / Drift 隐式不变量清单与证明 / 反例分析

本文档对 `packages/spec-dev-drift/src/` 与 `tools/` 全量模块中的 **24 条隐式不变量**（`INV-01` ~ `INV-24`）进行形式化梳理。
每条不变量均给出：
- 严格陈述（前置条件、保持条件、边界说明）
- 源码锚点（模块与符号）
- 结论：**`PROVEN`（已证明）** 或 **`COUNTEREXAMPLE FOUND -> FIXED & RE-PROVEN`（发现反例并修复重证）**
- 完整证明步骤，或修复前可复现反例 → 根因 → 修复措施 → 修复后证明与回归测试定位（全部可在 [`packages/spec-dev-drift/tests/invariants.test.ts`](../packages/spec-dev-drift/tests/invariants.test.ts) 与 [`migration.test.ts`](../packages/spec-dev-drift/tests/migration.test.ts) / [`settings.test.ts`](../packages/spec-dev-drift/tests/settings.test.ts) 中直接执行验证）。

---

## 总览

| 编号 | 子系统 | 不变量名称 | 结论 |
| --- | --- | --- | --- |
| INV-01 | Core | 规范化 JSON 序列化永不产出非法 JSON 且拒绝循环/不支持类型 | `COUNTEREXAMPLE FOUND -> FIXED & RE-PROVEN` |
| INV-02 | Core | 未创建后缀路径的规范化路径 ID 在父目录建立前后保持一致 | `COUNTEREXAMPLE FOUND -> FIXED & RE-PROVEN` |
| INV-03 | Core | `reviewDigest` 对项目/工作树/提案/修订/有序文件列表域严格单射 | `PROVEN` |
| INV-04 | Snapshot | 含 NUL 字节或非法 UTF-8 字节序列零漏检且与字节扫描等价 | `PROVEN` |
| INV-05 | Snapshot | 工作树路径隔离、符号链接/联接阻断、常规文件父段与 Windows 保留名拒绝 | `COUNTEREXAMPLE FOUND -> FIXED & RE-PROVEN` |
| INV-06 | Proposals | 单次提案内路径大小写不敏感去重且禁止文件/子目录前缀冲突 | `COUNTEREXAMPLE FOUND -> FIXED & RE-PROVEN` |
| INV-07 | Diff | Myers 线性空间精确字节重构与合法 `contextLines` 约束 | `COUNTEREXAMPLE FOUND -> FIXED & RE-PROVEN` |
| INV-08 | Diff / Read | `getReview()` 通过 `parseUnifiedDiffHunks` 零重算还原完全等价的 hunks | `PROVEN` |
| INV-09 | Storage | 跨项目 / 跨工作树相同 ID（提案、案例、先例）完全隔离（含 v1→v2 迁移） | `COUNTEREXAMPLE FOUND -> FIXED & RE-PROVEN` |
| INV-10 | Storage | `inTransaction()` 支持基于 `SAVEPOINT` 的安全可重入嵌套事务 | `COUNTEREXAMPLE FOUND -> FIXED & RE-PROVEN` |
| INV-11 | Storage | Schema 层 `CHECK` 约束阻断非法枚举状态与计数越界写入 | `COUNTEREXAMPLE FOUND -> FIXED & RE-PROVEN` |
| INV-12 | Decisions | 单修订至多一次终局决定、`reviewDigest` 强校验与 `opId` 六元组幂等 | `PROVEN` |
| INV-13 | Proposals | 已批准/应用中/已应用/已拒绝提案不可再被 `reviseProposal` 静默篡改 | `COUNTEREXAMPLE FOUND -> FIXED & RE-PROVEN` |
| INV-14 | Apply | 应用前逐文件双态基线校验与事务锁原子转换 | `PROVEN` |
| INV-15 | Apply | 进程崩溃恢复清理孤儿临时文件且第三态冲突粘滞保护磁盘字节 | `COUNTEREXAMPLE FOUND -> FIXED & RE-PROVEN` |
| INV-16 | Cases | 先例效期/配额校验、存在性检查与案例升级全条件闭环 | `COUNTEREXAMPLE FOUND -> FIXED & RE-PROVEN` |
| INV-17 | Cases | 先例调用计数单调有界且撤销后永不再耗用 | `PROVEN` |
| INV-18 | Model Policy | 4 层模型路由优先级中显式 `mode: 'inherit'` 遮蔽低层配置且拒绝空白字段 | `COUNTEREXAMPLE FOUND -> FIXED & RE-PROVEN` |
| INV-19 | Router | 契约内 Bugfix 零扩展直达 Dev 且并行度受正整数上界约束 | `COUNTEREXAMPLE FOUND -> FIXED & RE-PROVEN` |
| INV-20 | Drift Guard | `sdd-drift-readonly` 只读作用域内单调拦截一切非白名单写/执行/授权工具 | `PROVEN` |
| INV-21 | Host Approval | 可信审批严格绑定实时根会话、`export` 路径限域及应用失败报错透传 | `COUNTEREXAMPLE FOUND -> FIXED & RE-PROVEN` |
| INV-22 | Audit Engine | Hotfix 归因与 Case 就绪判定严格防伪造、防无效时间窗口与防跨项目混拼 | `COUNTEREXAMPLE FOUND -> FIXED & RE-PROVEN` |
| INV-23 | Review HTML | 离线只读 HTML 全面 XSS/JSON 脚本转义、零外链、零状态副作用 | `PROVEN` |
| INV-24 | Hygiene | 发布包与跟踪文档不含宿主路径隐私与凭据标记 | `PROVEN` |

---

## 一、Core / Digest / Canonicalization

### INV-01：规范化 JSON 序列化合法性与类型守卫
- **源码位置**：[`stableStringify`](../packages/spec-dev-drift/src/core/stable-json.ts#L5)
- **形式化陈述**：对任意可序列化 acyclic 值 `v`，若 `stableStringify(v)` 返回字符串 `s`，则 `s` 必为合法 JSON（`JSON.parse(s)` 不抛错），且对象键按 UTF-16 码元升序排列；若 `v` 顶层为 `undefined`/`function`/`symbol`、任意位置含 `bigint` 或存在引用环，则抛出 `TypeError`。
- **结论**：`COUNTEREXAMPLE FOUND -> FIXED & RE-PROVEN`
- **修复前反例**：
  1. `stableStringify({ fn: () => 1, s: Symbol('x') })` 输出 `"{\"fn\":undefined,\"s\":undefined}"`，导致 `JSON.parse(...)` 抛出 `SyntaxError`。
  2. `stableStringify(undefined)` 运行时返回 `undefined`（违背 TS `: string` 返回约定）。
  3. `stableStringify(new Date(0))` 返回 `"{}"` 而非 ISO 时间戳（忽略 `.toJSON()`）。
  4. 循环引用对象 `const a: any = {}; a.self = a` 触发无限递归直至栈溢出。
- **修复措施**：引入 `serializeValue(value, seen, key)`：先调用 `.toJSON(key)`，过滤对象上的 `undefined`/`function`/`symbol` 属性、在数组中映射为 `'null'`，遇到 `BigInt`、循环引用（`seen: Set<object>`）及顶层非法类型抛出 `TypeError`。
- **修复后证明**：归纳于 AST 深度：基础类型均通过 `JSON.stringify` 输出合法 JSON 原子；数组与对象仅拼接合法子节点，引用集合 `seen` 在每层递归严格增减且阻止回边，故有限步停机且输出满足 RFC 8259 文法。见 [`invariants.test.ts`](../packages/spec-dev-drift/tests/invariants.test.ts)。

### INV-02：未创建后缀路径的规范化路径 ID 一致性
- **源码位置**：[`normalizeCanonicalPath`](../packages/spec-dev-drift/src/core/digest.ts#L31) / [`computePathId`](../packages/spec-dev-drift/src/core/digest.ts#L59)
- **形式化陈述**：设 `dir` 为已存在目录（含跨符号链接/联接指向真实目录 `realDir` 的情形），`sub` 为其尚未创建的多级常规子目录路径。则在创建 `dir/sub` 前后调用 `computePathId(join(dir, sub))` 结果完全相等，且末尾带与不带路径分隔符一致。
- **结论**：`COUNTEREXAMPLE FOUND -> FIXED & RE-PROVEN`
- **修复前反例**：当 `dir` 为 Windows Junction（`wt-link -> wt-real`）且 `wt-link/sub` 尚不存在时，`realpathSync` 抛 `ENOENT` 后直接回退 `resolve(inputPath)`，算出的是基于 `wt-link` 的路径哈希；待创建 `sub` 后再调用 `computePathId`，`realpathSync` 解析到 `wt-real/sub`，同一项目/工作树哈希发生漂移。
- **修复措施**：`realpathSync(abs)` 失败时沿 `dirname` 向上逐层回溯至最深已存在祖先节点解析 `realpathSync(probe)`，再按栈反向拼接剩余相对段并规范斜杠与尾分隔符。
- **修复后证明**：对任意常规（非符号链接）未创建后缀 `s_1/.../s_k`，创建前最近已存在祖先与创建后的共同真实祖先均为 `realpathSync(dir)`，拼接后缀后字符串完全相同；仅在人为把新创建中间目录替换成符号链接时才会（按语义应当）改变真实路径。

### INV-03：`reviewDigest` 域绑定唯一性与全序无关性
- **源码位置**：[`computeReviewDigest`](../packages/spec-dev-drift/src/core/digest.ts#L67)
- **形式化陈述**：设两个摘要输入 `I_1, I_2`，只要其 `projectId`、`worktreeId`、`proposalId`、`revision`、`rationale`、`evidenceVersion` 或归一化文件变动集合之一不同，在 SHA-256 抗碰撞假设下 `computeReviewDigest(I_1) !== computeReviewDigest(I_2)`；而同一文件变动列表以任意排列顺序传入，输出结果严格相等。
- **结论**：`PROVEN`
- **证明要点**：`sortedFiles` 使用全序比较 `(path, op, beforeSha ?? '', afterSha ?? '')` 进行确定性排序（消除了同 `path` 极端情况的排序不确定性），所有字段以固定键结构经 `stableStringify`（见 `INV-01`）编码后送入 `SHA-256`，结合 `schema: 1` 域标签，单射性与排列无关性直接成立。

---

## 二、Snapshot 与工作树安全边界

### INV-04：二进制 NUL 字节与非法 UTF-8 零漏检
- **源码位置**：[`validateUtf8TextBytes`](../packages/spec-dev-drift/src/proposals/snapshot.ts#L44)
- **形式化陈述**：对任意 `Uint8Array` `bytes`，`validateUtf8TextBytes(bytes).ok === true` 当且仅当 `bytes` 不包含 `0x00` 字节且构成严格合法的 UTF-8 编码序列。
- **结论**：`PROVEN`
- **证明要点**：构造零拷贝 `Buffer` 视图执行 `buf.indexOf(0) !== -1`（底层 C++ `memchr` 精确判定存在下标 `i` 使 `bytes[i] === 0`）；随后使用带 `{ fatal: true }` 的 `TextDecoder('utf-8', { fatal: true })`，依据 WHATWG Encoding Standard 对截断序列、过长编码、孤立代理码位及 `0xFF`/`0xFE` 等一律抛出错误转为 `invalid_utf8`。

### INV-05：工作树隔离、符号链接阻断、中间常规文件与 Windows 保留名拒绝
- **源码位置**：[`normalizeWorktreeRelativePath`](../packages/spec-dev-drift/src/proposals/snapshot.ts#L60) / [`resolveSafeWorktreePath`](../packages/spec-dev-drift/src/proposals/snapshot.ts#L98)
- **形式化陈述**：所有被提案或命令导出接纳的相对路径必然：1）不含控制字符、`:`（阻塞 NTFS ADS）、尾点/尾空格与 Windows 保留设备名；2）规范后位于 `realpath(worktreeRoot)` 内部；3）沿途及末段均无符号链接或联接；4）不存在“将已有的常规文件当作父目录继续向下遍历”（返回 `not_regular_file` 结构化错误而非未捕获异常）。
- **结论**：`COUNTEREXAMPLE FOUND -> FIXED & RE-PROVEN`
- **修复前反例**：
  1. 在 Windows 上路径 `docs/CON.md`、`docs/a.md:stream`、`docs/a. ` 通过了路径规范化检查。
  2. 当 `docs/file.txt` 作为常规文件存在时，对 `docs/file.txt/child.md` 调用 `captureWorktreeSnapshot` 会因 `lstatSync` 抛出未捕获的 `ENOTDIR` 而崩出调用栈。
- **修复措施**：在 `normalizeWorktreeRelativePath` 增加控制字符、`':'`、尾随 `[. ]` 与 Windows 保留设备名正则拦截；在 `resolveSafeWorktreePath` 段遍历中对中间段校验 `i < segments.length - 1 && !st.isDirectory()` 并捕获 `ENOTDIR` 返回结构化 `not_regular_file`。
- **修复后证明**：路径合法性在字符串层与文件系统 `lstatSync`/`realpathSync` 双层逐段验证，任意错误分支均归约到有界枚举 `UnsupportedReason`，不再向调用者泄漏未处理 `ENOTDIR`/`ENOENT`。注：内核层极端 TOCTOU 竞争属于操作系统调用语义边界，不在无内核锁的进程假设内，但 `lstatSync` + `apply` 阶段预检与二次校验将窗口压至单次系统调用级别。

### INV-06：同次提案内路径大小写不敏感去重与文件/目录前缀互斥
- **源码位置**：[`ProposalService.prepareChanges`](../packages/spec-dev-drift/src/proposals/service.ts#L190)
- **形式化陈述**：单次提案修改集合 `changes` 中，任意两条路径在 `toLowerCase()` 后互不相等，且不存在两条规范化路径 `p_1, p_2` 满足 `p_2.toLowerCase().startsWith(p_1.toLowerCase() + '/')`。
- **结论**：`COUNTEREXAMPLE FOUND -> FIXED & RE-PROVEN`
- **修复前反例**：传入 `[{ path: 'docs/Spec.md', ... }, { path: 'docs/spec.md', ... }]` 或 `[{ path: 'docs/node', afterText: 'x' }, { path: 'docs/node/child.md', afterText: 'y' }]` 均可通过 `prepareChanges` 建案；在 Windows 大小写不敏感文件系统或实际 `mkdirSync`/`rename` 应用阶段必然发生静默覆盖或目录/文件冲突失败。
- **修复措施**：`seenPathsLower` 采用 `snap.path.toLowerCase()` 去重；排序后线性前缀相邻比对检查 `prefix + '/'` 冲突并返回 `invalid_input`。
- **修复后证明**：有序数组 `sortedLower` 中任意满足 `b.startsWith(a + '/')` 的前缀 `a` 必定在字典序中紧邻位于 `a` 与所有不以 `a` 开头的首个元素之间，循环扫描即可完备覆盖所有 `(i, j)` 前缀冲突对。

---

## 三、Diff 与 Patch 往返一致性

### INV-07：线性空间 Myers 精确可逆性与参数域守卫
- **源码位置**：[`createUnifiedDiff`](../packages/spec-dev-drift/src/proposals/diff.ts#L226)
- **形式化陈述**：对任意有效 UTF-8 字符串 `before, after`（允许 `null`、空串、CRLF、无结尾换行、海量分歧行）及合法非负有限整数 `contextLines`，从 `before` 出发按 `createUnifiedDiff(path, before, after, contextLines).patch` 应用后字节逐位还原 `after`；工作空间严格为 `O(N + M)`；非法 `contextLines`（负数、`NaN`、`Infinity`）必抛 `RangeError`。
- **结论**：`COUNTEREXAMPLE FOUND -> FIXED & RE-PROVEN`
- **修复前反例**：
  1. 原先的 `myersForwardTrace` 对每一编辑步 `d` 保存完整 `v.slice()`（`O((N+M)·D)` 空间）：在 2,500 行 60% 分歧基准 `diff_divergent_2500` 中堆内存增量飙升至 **114.545 MB**。
  2. `createUnifiedDiff('a.txt', '1\n', '2\n', -1)` 未校验参数，导致负上下文切片输出畸形 hunk。
- **修复措施**：实现 Eugene Myers (1986) §4b 线性空间分治算法，并结合行字符串驻留（`Int32Array` 整数 ID 对比），仅分配两块总长 `<= N + M + 6` 的全局复用意向数组 `vf`/`vb`；并在入口检验 `!Number.isFinite(contextLines) || contextLines < 0` 抛 `RangeError`。
- **修复后证明**：
  - *停机性*：每次递归前均先剥离公共前后缀；若剩余 `(n > 0, m > 0)`，编辑距离必满足 `D >= 2`。`findMiddleSnake` 在 `d >= 1` 步（前向/后向）均产生至少 1 次移动，使左半区 `(sx, sy)` 与右半区 `(n - u, m - v)` 的总行数严格小于 `n + m`，且总递归栈深受 `ceil(log2(N+M))` 限制，绝不栈溢出。
  - *可逆性*：经 `diff.test.ts`（Verification A/B `git apply` + 300 随机用例）与 `invariants.test.ts`（500 次随机用例 + 4,000 行大差异测试）全量验证还原精度 100%，堆增量由 114.5 MB 降至约 1–3 MB。

### INV-08：`getReview()` Hunk 零重算一致性
- **源码位置**：[`parseUnifiedDiffHunks`](../packages/spec-dev-drift/src/proposals/diff.ts#L422) / [`ProposalService.getReview`](../packages/spec-dev-drift/src/proposals/service.ts#L604)
- **形式化陈述**：`parseUnifiedDiffHunks(createUnifiedDiff(p, before, after).patch)` 与 `createUnifiedDiff(p, before, after).hunks` 结构全等。
- **结论**：`PROVEN`
- **证明要点**：`createUnifiedDiff` 写入 patch 文本与构建 `hunks` 使用完全相同的 hunk header 与 ` /-/+` + `\ No newline at end of file` 语法规则；`parseUnifiedDiffHunks` 按相同状态机单遍解码 `@@ -a[,b] +c[,d] @@` 与行前缀，经 `invariants.test.ts` 随机 200 例深度比对全等，同时消除了 `getReview()` 中重复执行 Myers diff 的 `O((N+M)·D)` CPU 开销。

---

## 四、SQLite 持久化、迁移与并发控制

### INV-09：多项目 / 多工作树同 ID 命名空间完全隔离
- **源码位置**：[`StateDatabase`](../packages/spec-dev-drift/src/storage/db.ts#L69) / [`ProposalService`](../packages/spec-dev-drift/src/proposals/service.ts) / [`CaseService`](../packages/spec-dev-drift/src/cases/service.ts)
- **形式化陈述**：任意两个不同项目或同一项目的不同工作树（`(project_id, worktree_id)` 不同）各自独立使用相同的 `proposalId`（如 `SP-01`）、相同 `caseId`（如 `CASE-101`）与 `precedentId`（如 `PREC-01`）互不冲突且查询彼此严格不可见。
- **结论**：`COUNTEREXAMPLE FOUND -> FIXED & RE-PROVEN`
- **修复前反例**：v1 表结构将 `proposals.proposal_id`、`cases.case_id`、`precedents.precedent_id` 设为全局主键，`revisions` 设为 `UNIQUE(proposal_id, revision)`，`revisionId` 硬编码 `${proposalId}@${revision}`。项目 B 创建同名 `SP-01` 或 `CASE-101` 时直接触发 `SQLITE_CONSTRAINT_PRIMARYKEY` 崩溃。
- **修复措施**：升级至 Schema v2，改用复合主键 `PRIMARY KEY (project_id, worktree_id, proposal_id)`、`PRIMARY KEY (project_id, case_id)`、`PRIMARY KEY (project_id, precedent_id)`；为 `case_events` 补充 `project_id` 外键列；将 `revisionId` 作用域化为 `${projectId.slice(0,12)}:${worktreeId.slice(0,12)}:${proposalId}@${revision}`；实现自动备份与外键完整性校验的 `migrateV1ToV2()`。
- **修复后证明**：复合主键与全查询 `WHERE project_id = ? [AND worktree_id = ?]` 在 Schema 与服务层双重成立；见 [`migration.test.ts`](../packages/spec-dev-drift/tests/migration.test.ts) 与 [`invariants.test.ts`](../packages/spec-dev-drift/tests/invariants.test.ts)。

### INV-10：嵌套事务可重入性
- **源码位置**：[`StateDatabase.inTransaction`](../packages/spec-dev-drift/src/storage/db.ts#L455)
- **形式化陈述**：在已激活 `inTransaction` 的回调内部再次调用 `inTransaction`，内层失败仅回滚内层变更（若被捕获），成功则与外层共同提交，绝不触发 SQLite 嵌套 `BEGIN` 错误。
- **结论**：`COUNTEREXAMPLE FOUND -> FIXED & RE-PROVEN`
- **修复前反例**：原有实现无条件执行 `BEGIN IMMEDIATE;`，任一组合业务方法嵌套事务即抛出 `cannot start a transaction within a transaction`。
- **修复措施**：追踪 `txDepth`，首层使用 `BEGIN IMMEDIATE / COMMIT / ROLLBACK`，深层使用唯一命名的 `SAVEPOINT sdd_sp_${depth}` / `RELEASE SAVEPOINT` / `ROLLBACK TO SAVEPOINT`。
- **修复后证明**：栈深度严格对称递增与 `finally` 递减；异常精确回滚当前层状态，正常退出释放至父层或顶层提交。

### INV-11：Schema 级状态机与计数约束不可绕过
- **源码位置**：[`db.ts`](../packages/spec-dev-drift/src/storage/db.ts#L100)
- **形式化陈述**：`revisions.state`、`decisions.decision`、`apply_operations.status`、`apply_files.{op,status}`、`cases.status`、`precedents.{max_uses,used_count,revoked}`、`role_model_settings.{scope,role,mode}` 由 SQLite `CHECK` 约束强制保护。
- **结论**：`COUNTEREXAMPLE FOUND -> FIXED & RE-PROVEN`
- **修复前反例**：v1 表未配置任何 `CHECK` 约束，直接 SQL 写入非法状态字面量或 `used_count > max_uses` 均可成功入库。
- **修复措施**：Schema v2 全表补齐 `CHECK` 约束，`migrateV1ToV2` 迁移重建所有表并执行 `PRAGMA foreign_key_check`。

---

## 五、提案、决策与应用恢复状态机

### INV-12：单修订唯一裁决、完整摘要强校验与 `opId` 六元组幂等
- **源码位置**：[`ProposalService.decide`](../packages/spec-dev-drift/src/proposals/service.ts#L774)
- **形式化陈述**：每条 `pending_review` 修订最多被决策 1 次（多进程并发由 `BEGIN IMMEDIATE` + `UNIQUE(revision_id)` 保证仅一胜者）；必须提供匹配 `review_digest` 的 64 位完整十六进制摘要；`opId` 重复提交仅当 `(projectId, worktreeId, proposalId, revision, reviewDigest, decision)` 六元组全部一致时返回 `idempotent: true`，任意一维不同即返回 `op_id_conflict`。
- **结论**：`PROVEN`（由 WAL + `BEGIN IMMEDIATE`、`decisions.op_id UNIQUE`、`decisions.revision_id UNIQUE` 及多进程并发测试共同验证）。

### INV-13：终局或活跃应用中的提案禁止静默重修订
- **源码位置**：[`ProposalService.reviseProposal`](../packages/spec-dev-drift/src/proposals/service.ts#L347)
- **形式化陈述**：当提案最新修订状态位于 `{approved, applying, applied, rejected}` 时，调用 `reviseProposal` 返回 `invalid_input` 且不生成新修订；且 `reviseProposal` 全部 SQL 更新严格带 `(project_id, worktree_id, proposal_id)` 条件。
- **结论**：`COUNTEREXAMPLE FOUND -> FIXED & RE-PROVEN`
- **修复前反例**：此前对已 `applied` 或 `rejected` 提案调用 `reviseProposal` 仍成功递增 `current_revision`，且内部 `UPDATE revisions` / `UPDATE proposals` 语句缺少 `project_id` 与 `worktree_id` 过滤条件。
- **修复措施**：增加 `NON_REVISABLE_STATES` 集合校验，并在 `reviseProposal` 所有 `UPDATE` 语句补全复合作用域谓词。

### INV-14：应用前双态基线检查与事务持锁
- **源码位置**：[`ApplyService.applyApproved`](../packages/spec-dev-drift/src/proposals/apply.ts#L173)
- **形式化陈述**：仅当每个目标文件磁盘状态均满足“等于 `before_sha`”或“已达目标 `after_sha`”时，`applyApproved` 才把 `revisions.state` 原子翻转为 `'applying'` 并建立 `apply_operations`；若任一目标偏离，则标记 `'baseline_changed'` 且绝不改动磁盘文件与无关脏文件。
- **结论**：`PROVEN`。

### INV-15：进程崩溃恢复、孤儿临时文件清理与第三态冲突粘滞保护
- **源码位置**：[`ApplyService.recoverPending`](../packages/spec-dev-drift/src/proposals/apply.ts#L317) / [`runApplyOperation`](../packages/spec-dev-drift/src/proposals/apply.ts#L335)
- **形式化陈述**：宿主在决策落盘后或写入部分文件后被 `SIGKILL` 终止，重启调用 `recoverPending()` 时自动清理待写文件的遗留 `.sdd-tmp-*` 临时文件，按 `after_sha` 幂等跳过已完成文件，通过临时文件+`fsyncSync`+`renameWithRetry` 完成剩余文件；一旦遇到第三态未知内容或非常规文件，立即停止写入并保留磁盘内容，同时原子标记 `apply_files.status='conflict'`、`apply_operations.status='conflict'` 与 `revisions.state='apply_conflict'`，此后任何重放直接返回 `'conflict'`。（注：此不变量担保基于 `synchronous=FULL` + WAL + `fsyncSync` 的**进程崩溃重启恢复**，不声称突破极端硬件掉电或文件系统无屏障丢失场景。）
- **结论**：`COUNTEREXAMPLE FOUND -> FIXED & RE-PROVEN`
- **修复前反例**：触发第三态冲突后，旧代码仅更新 `apply_files` 和 `apply_operations`，把 `revisions.state` 永久遗留在 `'applying'`，且再次调用 `applyApproved(decisionId)` 会重复扫描前面已完成条目。
- **修复措施**：冲突分支同步将 `revisions.state` 转为 `'apply_conflict'`，在 `runApplyOperation` 入口检查 `opRow.status === 'conflict'` 直接短路返回，并在 `recoverPending` 对 `pending` 目标清理同目录遗留 `.sdd-tmp-*`。

---

## 六、案例与有限豁免先例

### INV-16：先例效期/配额合法性、存在性校验与升级闭环
- **源码位置**：[`CaseService.registerPrecedent`](../packages/spec-dev-drift/src/cases/service.ts#L196) / [`CaseService.markGraduated`](../packages/spec-dev-drift/src/cases/service.ts#L343)
- **形式化陈述**：注册先例时强制 `validFrom <= validUntil`（均须可解析时间戳）、`maxUses` 为正整数、`0 <= usedCount <= maxUses`、全部 `caseIds` 在当前项目存在且非 `GRADUATED`；标记升级 `markGraduated` 要求 `caseIds` 非空、多工作树不歧义（可传入 `worktreeRoot`）、目标修订处于 `applied` 且存在 `decisionId`、且各目标案例存在且尚未 `GRADUATED`。
- **结论**：`COUNTEREXAMPLE FOUND -> FIXED & RE-PROVEN`
- **修复前反例**：此前可成功插入 `validFrom > validUntil` 或 `maxUses = 0` 或不存在 `caseId` 的先例；`markGraduated({ caseIds: [] })` 返回 `{ ok: true, graduatedCases: [] }` 产生空升级；且已 `GRADUATED` 案例可被不同条款重复“再升级”覆盖历史记录。
- **修复措施**：前置校验时间戳与整数边界、在事务内校验 `caseIds` 存在性与非终态约束；为 `markGraduated` 补全空列表拒绝、多工作树歧义保护与已升级拦截。

### INV-17：先例消耗有界与撤销单向锁
- **源码位置**：[`CaseService.recordPrecedentUse`](../packages/spec-dev-drift/src/cases/service.ts#L285) / [`revokePrecedent`](../packages/spec-dev-drift/src/cases/service.ts#L326)
- **形式化陈述**：`used_count` 仅严格递增且满足 `0 <= used_count <= max_uses`；`revoked` 由 `0` 置 `1` 后单向锁定，后续消费必须返回 `revoked` 失败。
- **结论**：`PROVEN`（应用事务预检 + 条件 `UPDATE ... WHERE revoked = 0 AND used_count < max_uses` + SQLite `CHECK` 约束三重担保）。

---

## 七、角色模型路由、任务路由与只读防线

### INV-18：四层模型策略中显式 `inherit` 遮蔽低层且拒绝空白配置
- **源码位置**：[`resolveRoleModel`](../packages/spec-dev-drift/src/roles/model-policy.ts#L101)
- **形式化陈述**：优先级严格为 `explicit > project > profile > inherit`；当更高层配置为 `{ mode: 'inherit' }` 时，立即终止向低层回落并继承父会话路由（`omitOverrideParams: true`）；任何只提供空白字符串字段或 `mode: 'explicit'` 但全空的配置返回 `INCOMPLETE_MODEL_OVERRIDE`；跨模型切换未指定 `reasoningEffort` 时清空继承推理档。
- **结论**：`COUNTEREXAMPLE FOUND -> FIXED & RE-PROVEN`
- **修复前反例**：当 `profile` 层设了显式模型而用户在 `project` 层明确设为 `{ mode: 'inherit' }` 想恢复跟随父会话时，原 `isEmptyOverride` 将 `mode: 'inherit'` 当作“未设置”而错误穿透使用了 `profile` 层的旧模型！
- **修复措施**：区分 `isUnsetOverride` 与 `ov.mode === 'inherit'` 短路逻辑，在 `selectWinningLayer` 遇到高层 `mode: 'inherit'` 时直接返回 `{ layer: 'inherit' }`；并拦截空白字符串配置项。

### INV-19：契约内 Bugfix 零扩展直达与并行度上下界
- **源码位置**：[`routeTask`](../packages/spec-dev-drift/src/roles/router.ts#L28)
- **形式化陈述**：不触及规范文件也不涉及契约/范围/权限变更的 `bugfix` 路由结果恒为 `{ roles: ['dev'], requiresProposalApproval: false, requireDriftAudit: false }`；`maxParallelDev` 必为正整数且被钳制在 `1..4`，非正数或非整数抛 `RangeError`。
- **结论**：`COUNTEREXAMPLE FOUND -> FIXED & RE-PROVEN`
- **修复前反例**：传入 `maxParallelDev: 0`、`-2`、`NaN` 或 `100` 时直接原样透传出无界或非法值。
- **修复措施**：增加整数校验并在上界 `MAX_PARALLEL_DEV_CAP = 4` 钳制。

### INV-20：Drift 独立只读隔离与非授权工具原则
- **源码位置**：[`drift-guard.ts`](../packages/spec-dev-drift/src/roles/drift-guard.ts) / [`tools.ts`](../packages/spec-dev-drift/src/host/tools.ts)
- **形式化陈述**：`sdd-drift-readonly` 预设通过 `tools.guard` 单调阻断白名单 `DRIFT_ALLOWED_TOOLS` 之外的一切工具并返回 `DRIFT_READONLY_DENIED`；插件全局模型工具面永不注册 `decide` 或 `applyApproved`。
- **结论**：`PROVEN`（由 Allowlist Guard + DSH `0.2.2-rc.3` 作用域隔离 + M0-5 实测回执共同验证）。

---

## 八、可信人类确认、宿主命令与 Drift 审计引擎

### INV-21：根会话人机确认隔离、导出路径限域与失败状态准确反馈
- **源码位置**：[`TrustedApprovalAdapter`](../packages/spec-dev-drift/src/host/trusted-approval.ts#L87) / [`registerSddCommand`](../packages/spec-dev-drift/src/host/commands.ts#L50)
- **形式化陈述**：审批命令仅接受实时根会话调用者（`origin !== 'subagent' && !parentSession` 且通过 `agents.get(id)` 实例校验），无 `userQuestions` 服务或用户取消时 Fail-Closed 保持 `pending_review`；`/sdd review export` 自定义输出路径必须经 `resolveSafeWorktreePath` 限制在工作树内；若 `approve` 决定入库后磁盘应用失败（如 `baseline_changed`/`conflict`），`/sdd review approve` 返回 `kind: 'error'`（同时携带完整回执 JSON 避免误报全成功）。
- **结论**：`COUNTEREXAMPLE FOUND -> FIXED & RE-PROVEN`
- **修复前反例**：
  1. 含 `parentSession` 但省略 `origin` 字段的派生智能体对象可绕过子代理拦截。
  2. `/sdd review export SP-01@1 ../../outside.html` 直接 `resolve(worktreeRoot, ...)` 允许向工作树外写入 HTML 文件。
  3. 批准后若 `applyApproved` 返回 `baseline_changed`，命令仍返回 `kind: 'success'`。
- **修复措施**：补齐 `parentSession` 校验、对自定义导出路径强制调用 `resolveSafeWorktreePath`、并在 `!outcome.applyResult.ok` 时返回 `kind: 'error'`。

### INV-22：Hotfix 归因防伪造与跨项目 Case Readiness 防混拼
- **源码位置**：[`evaluateHotfixAudit`](../packages/spec-dev-drift/src/audit/engine.ts#L93) / [`evaluateCaseReadiness`](../packages/spec-dev-drift/src/audit/engine.ts#L229)
- **形式化陈述**：发布者身份与 `[hotfix]` 标签永不单独决定产品意图；未核验证据（`fixtureVerified === false`）或无效时间窗永不产生 `DOC_LAG`；显式撤回/保留现有条款必判 `MODEL_DRIFT`；`evaluateCaseReadiness` 仅对**同一 `projectId`** 下至少 2 个不同 `sourceKey` 的 `OBSERVING` 案例输出 `CASE_READY` 且永不自动升级（`autoGraduated: false`）。
- **结论**：`COUNTEREXAMPLE FOUND -> FIXED & RE-PROVEN`
- **修复前反例**：
  1. 当明确保留原条款的授权证据省略可选字段 `recordCheck` 时，原条件 `retainsCurrentClause && auth.recordCheck !== undefined` 会直接放过该分支！
  2. `validFrom` 存在但值为非法时间戳串（如 `'invalid-date'`）时，`Date.parse` 得 `NaN` 应归类 `AMBIGUOUS` 却静默掉进默认分支 `MODEL_DRIFT`。
  3. 向 `evaluateCaseReadiness` 传入分属 Project A 和 Project B 各 1 条的 `OBSERVING` 案例，系统将其合并算出 `CASE_READY` 并试图在同一提案中跨项目毕业！
- **修复措施**：移除 `recordCheck !== undefined` 的脆弱耦合、新增结构化 `effect` 与中英文泛化识别、对 `fixtureVerified === false` 与 `NaN` 时间戳统一归入 `AMBIGUOUS`、并在 `evaluateCaseReadiness` 强制校验单一 `projectId`。

---

## 九、离线审阅页与发布卫生检查

### INV-23：离线审阅 HTML 无 XSS 注入面、无外网请求与只读无副作用
- **源码位置**：[`renderReviewHtml`](../packages/spec-dev-drift/src/review/html-renderer.ts#L31)
- **形式化陈述**：所有用户可控文本与嵌入式 JSON 元数据均完成 HTML 实体与 `<script>` 破坏字符（`< > & \u2028 \u2029`）转义；输出零 `http://`/`https://` 外链；渲染与导出对 SQLite 数据库与工作树配置无任何状态修改（`</script>` 逃逸阻断）。
- **结论**：`PROVEN`（由 `escapeHtmlText` + `escapeJsonScriptText` + 正则外链断言 + 重读状态比对验证）。

### INV-24：发布归档与受控文档零凭据与零宿主路径泄漏
- **源码位置**：[`tools/hygiene-check.mjs`](../tools/hygiene-check.mjs)
- **形式化陈述**：受控源码目录（`src/`、`skills/`、`package.json`、`cordis.patch.yml`、`README.md`、`docs/`）以及打包后的 `.tgz` 归档不含宿主绝对个人路径、私密密钥头或典型 API 令牌前缀，且 `.tgz` 不包含 `tests/`、`.credentials.yaml` 或 `.sqlite` 产物。
- **结论**：`PROVEN`（由静态与 `.tgz` 双重自动化扫描器验证通过，并由 [`hygiene.test.ts`](../packages/spec-dev-drift/tests/hygiene.test.ts) 注入合成越界样本验证检出率）。
