# Spec / Dev / Drift 性能优化与前后基准对比报告

## 1. 基准测试方法与环境

- **基准工具**：[`tools/bench.mjs`](../tools/bench.mjs)（确定性 LCG 种子数据 + 热身 + `--expose-gc` 控制迭代前 GC）
- **运行环境**：Node `v24.23.0` (`win32` / `x64`)
- **优化前基准**：2026-12-04T14:48:31Z（`.lab/logs/bench-before.json`，历史 `O((N+M)·D)` trace diff、`getReview()` 重算 diff、无 statement cache 及覆盖索引）
- **优化后基准**：2026-12-04T15:01:20Z（`.lab/logs/bench-after.json`）

---

## 2. 优化前后量化对比

| 基准项 | 工作负载 | 优化前中位耗时 | 优化后中位耗时 | 加速比 | 优化前 Heap Δ | 优化后 Heap Δ |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| `diff_medium_2000` | 2,000 行 · 5% 离散修改 | 2.759 ms | **1.004 ms** | **2.75×** | 6.790 MB | **1.331 MB (-80.4%)** |
| `diff_divergent_2500` | 2,500 行 · 60% 高分歧修改 | 113.642 ms | **29.690 ms** | **3.83×** | 114.545 MB | **3.167 MB (-97.2%)** |
| `diff_large_single_edit_10000` | 10,000 行 · 2 处局部编辑 | 2.127 ms | **1.708 ms** | **1.25×** | 5.582 MB | **2.671 MB (-52.1%)** |
| `get_review_10x1000` | 10 文件 × 1,000 行提案连续读取 50 次 | 575.341 ms | **71.797 ms** | **8.01×** | 92.382 MB | **75.822 MB (-17.9%)** |
| `snapshot_4mb_utf8_and_bin` | 4 MB 合法 UTF-8 + 4 MB 末位含 NUL 文件 | 15.576 ms | **8.507 ms** | **1.83×** | 8.037 MB | 8.037 MB |
| `sqlite_queries_500` | 500 提案 + 500 案例 + 200 先例批量查询 | 570.201 ms | **291.284 ms** | **1.96×** | 64.648 MB | **47.262 MB (-26.9%)** |
| `render_html_20x200` | 20 文件 × 200 行差异离线审阅 HTML × 20 | 40.532 ms | **22.729 ms** | **1.78×** | 6.921 MB | 12.453 MB |

---

## 3. 核心优化点与根因定位

1. **线性空间分治 Myers Diff + 小编辑快速路径 + 惰性行切片**（[`src/proposals/diff.ts`](../packages/spec-dev-drift/src/proposals/diff.ts)）
   - **根因**：旧版 `myersForwardTrace` 在每一编辑步 `d` 均对全长 `2*(N+M)+1` 的 `Int32Array` 执行 `v.slice()`，空间复杂度达 `O((N+M)·D)`，2,500 行高分歧输入即分配 114.5 MB 临时数组；且 `splitLinesExact` 对全量未修改上下文预先构造 `{ raw, body, hasNewline }` 对象。
   - **优化**：
     - 全文件切片改为轻量化 `string[]`（`splitLinesRaw`），仅在生成最终 hunk 时按需切片 `body` 与检测尾换行。
     - 前后缀裁剪后若 `D <= 8`，走 `trySmallEditMyers` 小数组直通路径（避免建立哈希表）。
     - 大分歧编辑采用 Eugene Myers (1986) §4b 线性空间分治算法，并先将行字符串驻留映射为 `Int32Array` 整数 ID，全局仅复用两块 `<= N+M+6` 的工作缓冲区，`diff_divergent_2500` 堆增量骤降 **97.2%**，耗时降低至原来的 **26%**。

2. **消除 `getReview()` 读取路径的重复 Diff 计算**（[`src/proposals/service.ts`](../packages/spec-dev-drift/src/proposals/service.ts) + [`parseUnifiedDiffHunks`](../packages/spec-dev-drift/src/proposals/diff.ts)）
   - **根因**：旧版 `ProposalService.getReview()` 明明已从 `revision_files.diff_patch` 读出了完整统一补丁文本，却每次读取都重新执行一遍 `createUnifiedDiff(row.path, beforeText, afterText)` 只为提取 `hunks`。
   - **优化**：实现 `parseUnifiedDiffHunks(diff_patch)` 直接单遍解析已存储的补丁流，将 `get_review_10x1000` 从 **575.34 ms 降至 71.80 ms（8.01× 加速）**。

3. **原生 C++ `Buffer.indexOf(0)` NUL 扫描与工作树基址复用**（[`src/proposals/snapshot.ts`](../packages/spec-dev-drift/src/proposals/snapshot.ts)）
   - **根因**：`validateUtf8TextBytes` 原生 JS 逐字节循环检查 `bytes[i] === 0`，且多文件提案每个文件均重复对 `worktreeRoot` 调用 `realpathSync`。
   - **优化**：使用零拷贝 `Buffer` 视图执行原生 `memchr` 搜索（`buf.indexOf(0) !== -1`），并在 `prepareChanges` / `applyApproved` / `runApplyOperation` 中预解析 `realWorktree` 复用，`snapshot_4mb_utf8_and_bin` 提速 **1.83×**。

4. **SQLite Prepared Statement 缓存、覆盖索引、短码前缀直达与路径哈希去重**（[`src/storage/db.ts`](../packages/spec-dev-drift/src/storage/db.ts) / [`src/core/digest.ts`](../packages/spec-dev-drift/src/core/digest.ts)）
   - **根因**：每次方法调用重复 `db.prepare(...)`；`resolveShortCode` 仅用 `review_digest LIKE ?` 无法命中 `idx_revisions_project_short_code`；`findCases`/`findPrecedents` 把状态、目标对象、操作名与撤销过滤拉回 JS 内存扫描；当 `projectRoot === worktreeRoot` 时重复执行两次 `realpathSync + sha256`。
   - **优化**：在 `StateDatabase` 增加 `stmt()` 语句缓存，为 Schema v2 建立针对 `proposals`/`revisions`/`cases`/`precedents`/`handoffs`/`apply_operations` 的多维复合索引，改写 `resolveShortCode` 命中 `short_code = ?` 精确索引查找，并将条件过滤下推到 SQL `WHERE`，使 `sqlite_queries_500` 从 **570.20 ms 降至 291.28 ms（1.96× 加速）**。

5. **单遍数组聚合渲染离线 HTML**（[`src/review/html-renderer.ts`](../packages/spec-dev-drift/src/review/html-renderer.ts)）
   - **根因**：导航统计重复两遍 `h.lines.filter(...)` 分配中间数组。
   - **优化**：单遍遍历行构建表格与统计 `+adds -dels`，`render_html_20x200` 提速 **1.78×**。
