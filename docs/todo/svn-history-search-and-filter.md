# SVN History 与单文件 File History 搜索、筛选及加载控制方案

## 背景与目标

本方案同时覆盖以下两项待办需求，采用**乌龟（TortoiseSVN Show Log）风格**与**共享核心引擎**的设计，避免两套历史视图重复实现：

1. **SVN History（仓库历史，`repolog`）搜索与筛选**：支持指定日期闭区间、提交修订号闭区间或全量加载，并在已加载历史上通过**统一关键词**直观过滤提交说明（message）、提交人（author）和 SVN 修订号（revision）。
2. **File History（单文件历史，`itemlog`）搜索与筛选**：针对当前打开文件的提交历史，提供完全一致的范围加载与统一关键词搜索能力。
3. **可控的历史加载与大仓性能保护**：不向用户暴露复杂的“扫描上限”弹窗，面向 20,000+ 提交大仓，提供清晰的分页加载、闭区间全量加载与可取消全量加载（Show All）。

---

## 窗口与交互设计（TortoiseSVN 风格）

将 **「加载哪些历史（数据范围）」** 和 **「关键词筛选」** 拆成两个独立、零套娃的动作，并把 `RepoLogProvider` 与 `ItemLogProvider` 从 `window.registerTreeDataProvider` 升级为 `window.createTreeView`，利用原生 `treeView.description` 与 `treeView.message` 展示当前状态。

### 1. 视图顶部工具栏（两个视图统一）

| 按钮 | 交互形式 | 行为说明 |
| --- | --- | --- |
| `$(search)` **关键词筛选** | **直接弹单行 `InputBox`**（零套娃） | 输入关键词（空格分隔多词 AND，同时匹配**提交说明 / 提交人 / 修订号**）：<br>• 若当前**尚未选择范围**：自动锁定为 **max(最近 1 天, 最近 500 条提交)**（平时 1 次拉取最新 500 条即可覆盖最近 1 天，高频日超过 500 条时自动补齐过去 24 小时全量提交）；<br>• 若当前**已选择范围**（或已全量加载）：直接在当前已加载记录上**毫秒级本地过滤**，不重复请求 SVN；<br>• 清空输入回车即清除关键词。 |
| `$(calendar)` **范围 / 加载控制** | 弹一次 `QuickPick` | 选择历史加载范围（均为闭区间 `[start, end]`）：<br>• 快捷日期闭区间：`最近 1 天`、`今天`、`最近 7 天`、`最近 30 天`、`最近 90 天`、`今年`<br>• `自定义日期范围（闭区间）...`：`YYYY-MM-DD`、`YYYY-MM`、`YYYY-MM-DD..YYYY-MM-DD`<br>• `自定义提交修订号范围（闭区间）...`：`18000..18500`、`18500:18000`、`18000-18500` 或单号 `18500`<br>• `加载全部历史（Show All，可取消）`<br>• `重置为默认分页浏览`（当前已指定范围时显示） |
| `$(clear-all)` **清除** | 仅在有关键词或范围生效时显示 | 仅一项生效时一键清除；同时有关键词和范围时提供「仅清关键词」与「全部重置」两项。 |
| `$(refresh)` **刷新** | 原有行为 | 重新拉取当前浏览或当前选定范围的历史。 |

### 2. 顶部状态横幅与底部乌龟三件套

- **顶部状态横幅（`treeView.message`）与标题计数（`treeView.description`）**：
  - 未筛选/未定范围时 `message` 置空，不占空间；
  - 范围或关键词生效时展示清晰摘要，例如：
    ```text
    关键词: "alice auth" · 范围: 最近 1 天 · 命中 4 / 18 条
    ```
- **列表底部加载控制**：
  - 普通分页浏览态：
    - `$(unfold) Load another <N> revisions`（沿用 `svn.log.length`）
    - `$(calendar) Load by Date / Revision Range...`
    - `$(cloud-download) Load All History (Cancellable)`
  - 范围/关键词筛选态：
    - 列表底部提供 `$(calendar) Change / Expand Range...`，当“最近 1 天”未命中或需要查更早历史时，一键扩大到近 7 天 / 近 30 天 / 自定义闭区间 / 全部历史，**并自动保留当前关键词立即过滤**。

---

## 核心技术与性能优化

1. **SVN 原生闭区间范围查询与边界修正**
   - **日期闭区间 `[startMs, endMs]`**：构造本地时区 ISO 时间戳传给 `svn log -r "{end+1s}:{start}" --xml` 由服务端索引裁剪，客户端再用 `startMs <= Date.parse(entry.date) <= endMs` 做严格闭区间过滤（消除 SVN `-r {date}` 边界多带一条旧提交或未来日期返回 HEAD 的问题）。
   - **修订号闭区间 `[minRev, maxRev]`**：执行 `svn log -r maxRev:minRev --xml`；若 `maxRev` 超过 `HEAD` 导致 `E160006`，自动回退为 `HEAD:minRev` 并在客户端做 `minRev <= rev <= maxRev` 过滤。
   - **空范围容错**：日期早于建库时间（`E195012`）或修订号不存在（`E160006`）时优雅返回空列表，不弹异常报错。
2. **拉取省略 `-v` + 按需加载变更路径（大仓提速 5–10 倍）**
   - `svnRepository.ts` / `repository.ts` / `remoteRepository.ts` 的 `log()` 新增可选参数 `{ verbose?: boolean; signal?: AbortSignal }`，并支持 `limit <= 0` 时不传 `--limit`（全量拉取闭区间/全部历史）。
   - 范围加载与 `Show All` 期间使用 `verbose: false`（仅拉取 revision / author / date / msg）并配右下角**可取消进度条**（`AbortController` 真正中止 `svn` 子进程）。
   - 在 **SVN History** 中展开某条提交查看文件变更清单时，若该条提交尚未加载 `paths`，再按需请求一次 `svn log -v --xml -r <rev>` 并缓存；**File History** 始终不传 `-v`。
3. **缓存隔离与一键恢复**
   - 仓库/文件的普通浏览缓存与范围查询结果分离保存；重置范围并清空关键词后立即恢复浏览态缓存，无需重复请求 SVN。
4. **File History 筛选结果打开 Diff 的前驱版本修正**
   - 在筛选/范围结果列表中点击提交打开 diff 时，优先在完整未过滤的原始日志序列中寻找紧邻前驱；若无相邻条，按需查 `repo.log(rev, "1", 2, svnTarget)` 获取真实上一修订号，避免对比错位。

---

## 模块划分与改动清单

### 新增模块
1. `src/historyView/historyFilter.ts`（纯 TS，无 `vscode` 依赖，完整单元测试）：
   - 类型：`IDateRange`、`IRevisionRange`、`IAllHistoryRange`、`IHistoryRange`、`IHistoryFilter`；
   - 闭区间解析：`createPresetDateRange`、`parseDateRangeInput`、`parseRevisionRangeInput`；
   - 关键词与闭区间匹配：`tokenizeKeyword`、`matchesKeyword`、`matchesRange`、`matchesHistoryFilter`；
   - 状态摘要格式化：`formatHistoryFilterMessage`、`formatHistoryFilterDescription`。
2. `src/historyView/historyFilterUI.ts`：
   - 复用于 `RepoLogProvider` 与 `ItemLogProvider` 的单行关键词输入框（`promptHistoryKeyword`）、范围选择面板（`promptHistoryRange`）、清除选项（`promptClearHistoryFilter`）。

### 修改模块
1. [src/svnRepository.ts](file:///D:/workspace/svn-scm/src/svnRepository.ts) / [src/repository.ts](file:///D:/workspace/svn-scm/src/repository.ts) / [src/remoteRepository.ts](file:///D:/workspace/svn-scm/src/remoteRepository.ts)：扩展 `log()` 支持 `limit <= 0`、`verbose?: boolean`、`signal?: AbortSignal`。
2. [src/historyView/common.ts](file:///D:/workspace/svn-scm/src/historyView/common.ts)：扩展 `ICachedLog`（分离浏览缓存与范围/筛选状态、支持按需拉取 commit `paths`）、抽离范围加载辅助函数（含可取消进度条与 `E195012`/`E160006` 空范围兜底）。
3. [src/historyView/repoLogProvider.ts](file:///D:/workspace/svn-scm/src/historyView/repoLogProvider.ts)：升级为 `createTreeView`，接入关键词筛选、范围加载、全量加载、按需展开 `paths`、清除与多仓库选择。
4. [src/historyView/itemLogProvider.ts](file:///D:/workspace/svn-scm/src/historyView/itemLogProvider.ts)：升级为 `createTreeView`，复用同一套交互与范围加载，修正筛选态 diff 前驱版本，关闭 `-v`。
5. [package.json](file:///D:/workspace/svn-scm/package.json)：注册 `svn.repolog.*` 与 `svn.itemlog.*` 新命令、工具栏与上下文菜单。
6. [src/test/activationTransaction.test.ts](file:///D:/workspace/svn-scm/src/test/activationTransaction.test.ts)：适配 `window.createTreeView` 测试桩。

---

## 分阶段实施与验收

1. **阶段 1 + 阶段 2（本次先交付）**：完成共享筛选引擎 + `svn log` 可取消/无 `-v` 扩展 + 单元测试 + **SVN History（`repolog`）** 完整接入、集成测试与 20,500 提交大仓 VS Code 实机验收。
2. **阶段 3（验收通过后继续）**：接入 **单文件 File History（`itemlog`）**、修正筛选态 diff 前驱版本、集成测试与 VS Code 实机验收。

---

## 后续 TODO

- [ ] **直接根据提交编号（Revision）直查历史记录**：待进一步思考如何与单行搜索面板做最自然的交互，当前先通过统一关键词和修订号闭区间覆盖。
- [ ] **改动文件路径筛选（Path Filter）**：可选支持按变更路径/文件名过滤。
- [ ] **高级表格/图谱视图**：如后续需要表格或提交图谱，可基于共享引擎扩展 Webview。
