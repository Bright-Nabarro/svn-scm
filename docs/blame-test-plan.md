# SVN Blame 工作流测试与缺陷复现计划

本文档定义 `feature/interface-opt` 分支中 **SVN Blame**（左侧 File Blame 信息列、行内当前行注释与 Hover 装饰注入、Author Color Gutter / 普通 Revision Gutter，以及大文件打开与刷新状态）的端到端测试、本地 SVN 实机复现、截图取证与缺陷归档工作流程。

---

## 1. 测试目标与范围

重点验证近期 Blame 相关提交（`09ca19b` 至 `79aadc5`）在真实本地 SVN 仓库和 VS Code 扩展宿主中的表现，覆盖以下核心模块：

- **左侧 File Blame 信息列**：[src/blameDecorations.ts](../src/blameDecorations.ts)、[src/blameFormat.ts](../src/blameFormat.ts)
- **Author Color Gutter 与普通 Revision Gutter**：[src/blameDecorations.ts](../src/blameDecorations.ts)、[src/blameAuthorColors.ts](../src/blameAuthorColors.ts)
- **行内当前行注释与 Hover 提交日志**：[src/blameSession.ts](../src/blameSession.ts)、[src/svnRepository.ts](../src/svnRepository.ts)
- **生命周期、自动刷新、切换标签/分屏、大文件视口刷新**：[src/blameController.ts](../src/blameController.ts)、[src/blameSession.ts](../src/blameSession.ts)、[src/blameModel.ts](../src/blameModel.ts)
- **命令与菜单配置**：[package.json](../package.json)

---

## 2. 标准测试与复现工作流

```mermaid
flowchart LR
    S1["① 代码静态审查<br/>梳理状态机与风险点"] --> S2["② 搭建本地 SVN 环境<br/>生成多场景测试仓库与大文件"]
    S2 --> S3["③ 自动化 + 实机复现<br/>单测 / 集成测试 / VS Code 交互"]
    S3 --> S4["④ 截图取证与识别<br/>保存并核对异常画面"]
    S4 --> S5["⑤ 缺陷归档<br/>将确认 Bug 写入 docs/TODO.md"]
```

### 各阶段产出与原则

1. **静态审查**：追踪真实执行路径，排除无法到达的臆测问题，列出待验证的疑点清单。
2. **独立本地 SVN 夹具**：在系统临时目录（不污染本 Git 工作区）通过本地 `svnadmin` / `svn` CLI 创建仓库与工作副本，确保复现过程完全可重复。
3. **分层验证**：
   - 先运行现有静态检查与测试（`yarn check`、`yarn test:unit`、`yarn test:integration`）确认基线；
   - 再针对每个测试场景编写或运行自动化复现脚本，并在真实 VS Code 窗口中执行交互操作。
4. **截图取证**：对每个复现成功的界面/状态类缺陷采集截图，确认肉眼可见或状态可验证（同时保留 `SVN` Output 面板日志辅助定位）。
5. **只登记不混改**：测试阶段发现并确认复现的缺陷，统一按模板补充到 [docs/TODO.md](TODO.md) 的对应分类中，不直接混入未确认的修复提交。

---

## 3. 本地 SVN 测试仓库与夹具准备

### 3.1 环境前置条件

- 本地可用 `svn` 与 `svnadmin` CLI（当前环境已验证：`svn 1.15.0` / `svnadmin 1.15.0`）。
- 依赖已按项目规范安装（Corepack + Yarn 4，`yarn install --immutable`）并完成编译（`yarn test-compile` 或 `yarn build`）。

### 3.2 仓库搭建步骤

在临时目录（例如 `%TEMP%\svn-blame-test\`）创建：

1. **本地仓库服务端**：`svnadmin create repo`，并启用 `pre-revprop-change` 钩子（用于给不同提交设置不同 `svn:author`，模拟多作者真实协作场景）。
2. **本地工作副本**：`svn checkout file:///.../repo wc`。
3. **测试文件矩阵**：

| 文件名 | 构造特征 | 用途 |
| --- | --- | --- |
| `small-multi-author.ts` | ~80 行、5+ 位作者（含超 15 字符长作者名、中文作者名）、连续同修订块、空行、多行提交说明 | 验证左侧列排版、背景着色、Author Gutter、行内注释、Hover 提交日志 |
| `large-few-revs.ts` | **15,000 行**、约 **50 个唯一修订**、5 位作者 | 验证 `lineCount > 10000` 但 `uniqueRevisionCount <= 2000` 时的渲染策略、首次加载与编辑重绘耗时 |
| `large-many-revs.ts` | **10,500 行**、**2,050+ 个唯一修订**（可通过脚本批量 `svn commit` 或 dump/load 快速生成） | 触发视口渲染模式（`shouldUseFileBlameViewport === true`），验证滚动、跳转、折叠、隐藏/恢复列的刷新状态 |
| `added-uncommitted.ts` | 已 `svn add` 但未提交 | 验证无提交历史文件的拦截提示 |
| `unversioned.txt` | 未纳入 SVN 版本控制 | 验证未纳管文件的跳过逻辑 |
| `file@v2.ts` | 文件名包含 `@` 字符并已提交 | 验证 SVN peg revision 路径转义问题 |

> 提示：生成 2,050+ 修订的仓库时，使用 `svnadmin load` 导入脚本生成的标准 SVN dump 文件可在数秒内完成，避免执行 2,000 次 `svn commit` 耗时过长。

---

## 4. 核心测试用例矩阵

### A. 左侧 File Blame 信息列（装饰注入与 Hover）

| 编号 | 测试场景 | 操作步骤 | 预期结果 | 截图检查点 |
| --- | --- | --- | --- | --- |
| A1 | 开启 / 关闭 File Blame | 在 `small-multi-author.ts` 点击编辑器右上角 `Toggle File Blame` 按钮，再点击一次 | 首次点击展示左侧列 + Author Gutter + 当前行注释；再次点击全部清除 | 开启态与关闭态对比图 |
| A2 | 仅隐藏 / 恢复左侧列 | File Blame 开启状态下，右键行号区域点击 `Toggle File Blame Column`，再执行一次 | 隐藏时左侧列消失，但 Author Gutter 与当前行注释保留；恢复时左侧列重现且内容一致 | 隐藏列态与恢复列态对比图 |
| A3 | 左侧列排版与着色 | 检查短作者名、超 15 字符作者名、中文/宽字符作者名、连续同修订块、空行、长行自动换行 | 作者截断并对齐、`r<rev>` 起始列对齐、同作者背景浅色一致、未归属/编辑行保留占位不左移 | 局部放大截图，核对列对齐与背景色 |
| A4 | Hover 提交日志加载 | 将光标移到某修订行，悬停在行内注释与左侧列第 0 列上，查看 Hover 弹窗及 SVN Output | 应执行 `svn log --xml -r <rev>` 并在 Hover 中展示该修订的提交说明 | Hover 弹窗 + SVN Output 面板截图 |
| A5 | 未开启 File Blame 时点击 Gutter 菜单 | 未启用 File Blame 时右键行号区查看并点击 `Toggle File Blame Column` | 确认菜单可见性与点击反馈是否合理（是否静默无反应） | 右键菜单截图 |

### B. Gutter 表现（Author Color Gutter 与 Revision Circle Gutter）

| 编号 | 测试场景 | 操作步骤 | 预期结果 | 截图检查点 |
| --- | --- | --- | --- | --- |
| B1 | 普通 Blame 与 File Blame 切换 | 先执行 `SVN: Show Blame`（出现圆点 Gutter），再点击 `Toggle File Blame`，再关闭 File Blame | 开启 File Blame 时圆点消失、切换为 2px 作者色条；关闭 File Blame 后圆点 Gutter 恢复 | 三种状态 Gutter 对比图 |
| B2 | `svn.blame.gutter` 配置联动 | 在普通 Blame / File Blame 下切换 `svn.blame.gutter` 为 `false` / `true` | 普通 Blame 圆点随配置即时显隐；确认 File Blame 的 Author Gutter 行为与文档一致 | 配置切换前后截图 |
| B3 | 隐藏列后滚动更新 Author Gutter | 在 `large-many-revs.ts` 隐藏左侧列后向下滚动超过 1,000 行 | 新视口内的 Author Gutter 持续完整渲染，不出现断层或残留旧行色条 | 滚动前/后 Gutter 截图 |

### C. 行内当前行注释、标签页切换与分屏

| 编号 | 测试场景 | 操作步骤 | 预期结果 | 截图检查点 |
| --- | --- | --- | --- | --- |
| C1 | 默认配置（`blame.auto = false`）切标签返回 | 在 `small-multi-author.ts` 开启 File Blame，切到另一文件标签页，再切回（不移动光标、不滚动） | 左侧列、Author Gutter、当前行内注释均应完整恢复 | 切回后立即截图（移动光标前） |
| C2 | `blame.auto = true` 下仅 File Blame 切标签返回 | 仅开启 File Blame（普通 Blame 关闭），切走再切回标签页，然后点击 `Toggle File Blame` 关闭 | 切回后 File Blame 保持完整，且不应被悄悄开启普通 Blame（关闭 File Blame 后不应冒出圆点 Gutter） | 切回态与关闭 File Blame 后的截图 |
| C3 | 分屏双编辑器同步 | 将 `small-multi-author.ts` 分屏为左右两个编辑器，在左侧分别执行 `Show Blame`、`Toggle File Blame`、`Toggle File Blame Column` | 左右两个分屏的左侧列、Author Gutter、圆点 Gutter 状态应保持同步 | 双分屏同屏截图 |

### D. 大文件打开、滚动、折叠与刷新状态

| 编号 | 测试场景 | 操作步骤 | 预期结果 | 截图 / 指标检查点 |
| --- | --- | --- | --- | --- |
| D1 | 大文件少修订（`large-few-revs.ts`，15,000 行 / 50 修订） | 打开文件并开启 File Blame；输入 1 个字符后等待 250ms 刷新 | 记录 `svn blame` 耗时与 `renderFileBlame` 耗时，确认是否因 `&&` 条件走全量渲染造成明显卡顿 | 渲染耗时日志 + 编辑器界面截图 |
| D2 | 大文件多修订（`large-many-revs.ts`，10,500 行 / 2,050+ 修订） | 首次打开开启 File Blame -> 快速滚轮滚动 -> `Ctrl+G` 跳转到第 8,000 行 -> 跳回第 1 行 | 视口缓冲（上下 500 行）与刷新阈值（150 行）生效，目标视口的左侧列与 Author Gutter 均无空白 | 顶部 / 第 8,000 行 / 底部截图 |
| D3 | 大文件慢 `svn blame` 期间切换标签再切回 | 在 `svn blame` 尚未返回时（可用大文件或延迟包装复现），切换到其他标签页并切回，等待 `svn blame` 完成 | `svn blame` 完成后装饰应渲染到**当前可见的新 `TextEditor`**，而非已失效的旧 `TextEditor` | `svn blame` 完成后页面截图 + Output 日志 |
| D4 | 大文件代码折叠状态下的滚动刷新 | 在 `large-many-revs.ts` 折叠顶部大段代码块（使 `visibleRanges` 跨越数千行），再缓慢滚动 | 不应在每次滚动事件中把被折叠区间全部展开计算并重绘导致卡顿 | 折叠滚动截图 + 渲染行数统计 |
| D5 | 大文件加载过程状态反馈 | 打开大文件触发 `Toggle File Blame`，观察 `svn blame` 执行期间的界面提示与再次点击取消行为 | 核对加载期间是否有明确状态反馈、二次点击是否能干净取消且不残留状态 | 加载中与取消后的状态记录 |

### E. 编辑、撤销、保存与特殊路径

| 编号 | 测试场景 | 操作步骤 | 预期结果 | 截图检查点 |
| --- | --- | --- | --- | --- |
| E1 | 编辑插入/删除行后的偏移与占位 | 在已开启 File Blame 的文件中：行首回车、行尾回车、修改某行内容、删除多行 | 未改动行归属跟随偏移，改动/新增行保持空白占位符且代码列不左移 | 编辑前后对比图 |
| E2 | `blame.auto = true` 加载中被编辑打断后再撤销/保存 | 打开文件使 auto-blame 进入 pending -> 立即输入字符打断 pending -> `Ctrl+Z` 撤销或 `Ctrl+S` 保存 | 不应创建两个模式都为 `false` 的隐藏 session，也不应反复执行无意义的 `svn blame` / `svn log` | SVN Output 日志 + 编辑器截图 |
| E3 | 保存后保持隐藏列状态 | `blame.auto = true`，开启 File Blame -> 隐藏左侧列 -> 编辑并保存 | 保存重载后保持 File Blame 开启且左侧列仍隐藏，Author Gutter 保持可见 | 保存后截图 |
| E4 | 含 `@` 字符的文件名 | 对 `file@v2.ts` 执行 `Show Blame` 与 `Toggle File Blame` | 正常解析 blame 并展示装饰，不报 SVN peg revision 错误 | 成功/报错弹窗与 Output 截图 |

---

## 5. 代码静态审查预筛疑点（待实测与截图逐项确认）

以下是在本轮代码走查中发现的具体高风险缺陷，需按第 3、4 节步骤在本地 SVN 环境中逐项复现并截图取证后再写入 [docs/TODO.md](TODO.md)：

1. **`blameLog` 正则转义错误导致提交日志永远无法加载**（[src/svnRepository.ts:200](../src/svnRepository.ts#L200)）
   - 当前代码写为 `if (!/^\\d+$/.test(revision))`，正则字面量中的 `\\d` 匹配字面量 `\d` 而非数字，导致所有数字修订号均直接返回 `undefined`，Hover 永远无法显示 commit message。
2. **大文件/慢速 `svn blame` 完成时渲染到失效的旧 `TextEditor`**（[src/blameController.ts:353-364](../src/blameController.ts#L353-L364)）
   - `show()` 在异步等待 `repository.blame()` 后直接对闭包捕获的旧 `editor` 调用 `session.render(editor)` 和 `session.select(editor)`。若加载期间用户切走并切回标签页（VS Code 已重建 `TextEditor`）或分屏打开同一文件，当前可见编辑器会完全空白。
3. **切换标签页 / 分屏后已有 Blame Session 装饰丢失或状态被篡改**（[src/blameController.ts:147-156](../src/blameController.ts#L147-L156)、[src/blameController.ts:269-288](../src/blameController.ts#L269-L288)）
   - 默认 `svn.blame.auto = false` 时，`onActiveEditor` 直接返回，且未监听 `onDidChangeVisibleTextEditors`，切回标签页后当前行内注释丢失，左侧列与 Gutter 也可能不重绘直至滚动；
   - `svn.blame.auto = true` 时，切回仅开启 File Blame 的文件会以 `initialBlame = true` 调用 `show()`，悄悄把普通 Blame 打开且未重绘 File Blame；即使普通 Blame 已开启也未重新调用 `select(editor)`。
4. **分屏场景下切换 File Blame / 普通 Blame 未同步兄弟编辑器**（[src/blameController.ts:195-248](../src/blameController.ts#L195-L248)、[src/blameSession.ts:174-211](../src/blameSession.ts#L174-L211)）
   - 仅 `toggleFileBlameColumn` 遍历了同文档的其他 `visibleTextEditors`，而 `toggleFileActive` / `toggleActive` / `show` 只刷新单个 `editor`，且 `clearGutter()` / `clearFileBlame()` 会全局 dispose 装饰类型，导致另一分屏被清空但未重新渲染。
5. **自动 Blame 加载被打断后保存/撤销产生隐藏僵尸 Session**（[src/blameController.ts:380-430](../src/blameController.ts#L380-L430)、[src/blameSession.ts:253-315](../src/blameSession.ts#L253-L315)）
   - `onDocumentChange` 先删除 `pendingBlame` 再触发 `restartAutoBlame`，导致 `fileBlameEnabled` 与 `blameEnabled` 均为 `false`；后续仍会执行 `svn blame`、保存不可见 session，且 `select()` 仍继续调用 `blameLog()`（与 `docs/TODO.md` 已有稳定性条目相关，需核验完整触发路径）。
6. **大文件视口裁剪条件过严（`&&`）导致绝大多数大文件仍全量同步渲染**（[src/blameFormat.ts:127-135](../src/blameFormat.ts#L127-L135)、[src/blameDecorations.ts:185-239](../src/blameDecorations.ts#L185-L239)）
   - 仅当“行数 > 10,000 **且** 唯一修订数 > 2,000”时才启用视口裁剪；常见的数万行但修订数不足 2,000 的大文件仍一次性全量构造并下发全部 `before` 装饰与 Author Gutter，且每次编辑 250ms 后全量重建。
7. **大文件代码折叠时视口范围被折叠区间撑爆**（[src/blameFormat.ts:112-174](../src/blameFormat.ts#L112-L174)）
   - `fileBlameVisibleRange` 取所有 `visibleRanges` 的最小起始行和最大结束行，并用 `to - from` 作为 padding，大段折叠时会导致被折叠的上万行在滚动事件中同步全量渲染。
8. **含 `@` 字符的文件路径未处理 SVN Peg Revision**（[src/svnRepository.ts:183-210](../src/svnRepository.ts#L183-L210)）
   - `blame()` 与 `blameLog()` 未调用 `fixPegRevision`，对含 `@` 的文件或目录路径执行 blame 可能直接失败。

---

## 6. 截图取证与缺陷归档规范

### 6.1 截图保存与识别要求

- 截图统一存放在会话临时/产物目录（不提交到 Git 仓库），命名格式：`blame-repro-<用例编号>-<简述>.png`（例如 `blame-repro-A4-hover-missing-log.png`）。
- 每张截图应尽量包含：行号区、Gutter（作者色条/圆点）、左侧 File Blame 列、代码与行内注释、必要的 Hover 弹窗或底部 `Output (SVN)` 日志。
- 截图后需核对并记录：
  1. 复现步骤与前置配置；
  2. 实际看到的界面/日志现象；
  3. 对应代码位置与触发原因。

### 6.2 写入 `docs/TODO.md` 的登记格式

仅将**已通过本地 SVN 仓库实测（含自动化验证或截图确认）复现**的缺陷，追加到 [docs/TODO.md](TODO.md) 的 `## Blame` -> `### 稳定性`（或对应子节）下，条目格式保持与现有 TODO 一致：

```markdown
- [ ] **<简明缺陷标题>**。<触发条件与实测现象>（涉及 `<文件路径:行号>`）。<预期修复方向与回归测试要求>。
```
