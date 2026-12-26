# SVN Diff 历史版本跳转本地工作区文件与行号偏移方案

## 背景与现状

在 **File History** / **SVN History** / **Branch Changes** 中查看某次提交的历史 diff 时：

1. [package.json](../../package.json) 的 `editor/title` 菜单已经在 diff 编辑器右上角挂载了 `svn.openFile`（**Open File**）按钮：
   ```json
   {
     "command": "svn.openFile",
     "group": "navigation",
     "when": "config.svn.enabled && svnOpenRepositoryCount != 0 && isInDiffEditor && resourceScheme != extension && resourceScheme != merge-conflicts.conflicts-diff"
   }
   ```
2. 历史对比窗口左右两侧打开的是由 `TempSvnFs` 管理的 `tempsvnfs:` 虚拟文档（例如 `tempsvnfs:/<hash>/r18500_authService.ts`）。
3. 当前 [src/commands/openFile.ts](../../src/commands/openFile.ts) 仅处理 `svn:` 和 `file:` 两种 URI scheme，遇到 `tempsvnfs:` 会直接忽略返回，导致在历史 diff 中点击 **Open File** 无任何效果。
4. 即使跳回本地文件，由于历史版本与当前工作区文件之间可能存在增删行，直接按原行号定位容易偏离当前代码位置。

## 设计目标与原则

- **直接跳回当前工作区文件**：在历史 diff（`tempsvnfs:` vs `tempsvnfs:`、`tempsvnfs:` vs `file:`）或单历史版本预览（`Open this revision`）中点击 **Open File**，直接打开当前工作区对应本地文件。
- **缺失文件有明确反馈**：当该历史文件不属于当前工作区，或本地文件已被删除/移动时，给出明确错误提示，不静默无响应。
- **轻量、讨巧的行号偏移定位**：不引入重型 diff 引擎、复杂 AST 分析或 LSP 依赖，直接利用纯文本行内容与就近上下文锚点计算偏移；全程纯本地计算，**不触发任何网络 SVN 命令**。
- **显式生命周期管理**：临时文件元数据与 `TempSvnFs` 条目同生共死，文档关闭或插件释放时同步清理，无内存泄漏。

## 实现方案

### 1. 维护 `tempsvnfs:` 到本地工作区路径的元数据映射

- **修改文件**：
  - [src/temp_svn_fs.ts](../../src/temp_svn_fs.ts)
  - [src/historyView/common.ts](../../src/historyView/common.ts)
  - [src/svnRI.ts](../../src/svnRI.ts) / [src/pathNormalizer.ts](../../src/pathNormalizer.ts)
- **具体做法**：
  1. 在 `TempSvnFs` 中新增内存映射 `Map<string, ITempSvnRevisionMetadata>`（以 `uri.toString()` 为 key），记录：
     ```ts
     export interface ITempSvnRevisionMetadata {
       readonly svnUri: Uri;
       readonly revision: string;
       readonly localUri?: Uri;
     }
     ```
  2. `createTempSvnRevisionFile(svnUri, revision, content, localUri?)` 写入该元数据，并新增 `getRevisionMetadata(uri: Uri)` 供命令查询。
  3. 在 `TempSvnFs.delete(uri)` 和 `TempSvnFs.dispose()` 中同步删除对应元数据，避免残留。
  4. 在 [src/historyView/common.ts](../../src/historyView/common.ts) 的 `downloadFile()` 与 `openFileRemote()` 调用 `createTempSvnRevisionFile` 时，通过 `repo.getPathNormalizer().parse(arg.toString(true)).localFullPath` 解析对应本地工作区路径并传入（解析失败或纯远程仓库时为 `undefined`）。
  5. 同步修复 `pathOrRoot()` 在 Windows `file:///` 仓库下盘符大小写（`/C:/...` vs `/c:/...`）导致 `localFullPath` 拼接错位的问题。

### 2. 扩展 `svn.openFile` 命令与入口可见性

- **修改文件**：
  - [src/commands/openFile.ts](../../src/commands/openFile.ts)
  - [package.json](../../package.json)
- **具体做法**：
  1. 当 `arg` 为 `Uri` 且 `arg.scheme === "tempsvnfs"` 时（以及无参通过命令面板调用且当前 `window.activeTextEditor` 为 `tempsvnfs:` / `svn:` 时）：
     - 通过 `tempSvnFs.getRevisionMetadata(uri)` 获取 `localUri`。
     - 若 `localUri` 不存在，提示：当前工作区中找不到对应的本地文件（如 `No working copy file found for this historical revision.`）。
     - 检查 `await exists(localUri.fsPath)`：若本地文件已被删除或移走，调用 `window.showErrorMessage(...)` 明确提示文件不存在（如 `Local file does not exist: <fsPath>`）并中止。
     - 检查若目标为目录则跳过/提示。
  2. 确定跳转时的源历史编辑器与光标行号：
     - 优先取当前聚焦的 `window.activeTextEditor`（只要其属于本次对比的 `tempsvnfs:` 或 `svn:` 侧，即可同时支持在 diff 左侧旧版本或右侧新版本定位光标）。
     - 记录源历史文档对象 `sourceDocument` 与光标位置 `sourcePosition = activeTextEditor.selection.active`。
  3. 打开目标本地文档 `targetDocument = await workspace.openTextDocument(localUri)`，计算目标行号后通过 `window.showTextDocument(targetDocument, { selection, ... })` 打开并将视图居中/揭示到该行。
  4. 在 [package.json](../../package.json) 的 `editor/title` 中，将 `svn.openFile` 的 `when` 条件扩展为同时覆盖 `resourceScheme == tempsvnfs`，使单独查看历史版本（`Open this revision`）时也能一键跳回本地文件。

### 3. 轻量行号偏移映射

- **新增文件**：`src/helpers/lineMapping.ts`
- **定位流程**（从 `sourceDocument` 的 `sourceLine` 映射到 `targetDocument` 的 `targetLine`）：

```mermaid
flowchart TD
    A["输入: 历史文本、本地文本、光标行 sourceLine"] --> B["第 1 层: 当前行内容 + 上下 ±3 行上下文匹配"]
    B -->|命中唯一或最佳上下文行| Z["返回目标行 targetLine"]
    B -->|当前行本身已被修改/删除| C["第 2 层: 向上/下 ±20 行寻找最近非空锚点行"]
    C -->|命中锚点行 anchor| D["按相对偏移计算 targetAnchor + (sourceLine - anchor)"]
    D --> Z
    C -->|附近大段重写未命中| G["第 3 层: 行号安全截断 clamp(sourceLine, 0, targetLineCount - 1)"]
    G --> Z
```

#### 各层细节

1. **第 1 层：当前行内容 + 上下文窗口匹配（O(N)，覆盖绝大多数场景）**
   - 对历史文档的 `sourceLine` 做 `trim()`；若该行为非空行，在目标文档中查找所有 `trim()` 相同的候选行。
   - 若仅有 1 个匹配，直接返回该行。
   - 若有多个匹配（如 `}`、`return;`、`break;`），比较每个候选行上下各 `±3` 行邻域（忽略首尾空白）的匹配度（非空代码行权重高于空行）；上下文得分最高者胜出，同分时选离 `sourceLine` 绝对距离最近的行。
2. **第 2 层：就近锚点行 + 相对偏移（覆盖光标所在行本身被修改/删除的情况）**
   - 当 `sourceLine` 为空行或在目标文档中找不到相同行时，以 `d = 1, 2, ..., 20` 交替向上（`sourceLine - d`）和向下（`sourceLine + d`）扫描，取第一个在目标文档中能可靠匹配（非空且包含有效标识符的锚点行）的锚点行 `anchorLine -> targetAnchor`。
   - 返回 `clamp(targetAnchor + (sourceLine - anchorLine), 0, targetLines.length - 1)`，保持在原代码块/函数内的相对位置。
3. **第 3 层：行号安全截断兜底**
   - 若附近大段重写导致前两层均未命中，最终降级为 `clamp(sourceLine, 0, Math.max(0, targetLines.length - 1))`，保证永不越界。

## 边界情况处理

| 场景 | 预期行为 |
| --- | --- |
| 历史文件在当前工作区存在，上方新增/删除了若干行 | 精准跳转到当前本地文件对应行 |
| 光标停在历史版本中已被修改或删除的行 | 通过就近锚点行 + 相对偏移落到同一代码块/函数位置 |
| 光标在 diff 左侧（旧版本）或右侧（新版本）点击 Open File | 均以当前聚焦窗格的历史文本和光标行作为映射源 |
| 历史文件在本地已删除或已重命名 | 弹出错误提示（`window.showErrorMessage`），不报错崩溃 |
| 来自纯远程 URL（无本地工作区）的 Repo History diff | 提示当前工作区无对应本地文件 |
| `svn:` scheme（如 `Open Changes with BASE` 左侧窗格）点击 Open File | 复用同一套行号偏移映射跳到本地对应行 |
| 超大文件（上万行） | 第 1/2 层均为线性扫描，毫秒级完成，不卡顿 UI |

## 测试与验证计划

1. **单元测试**（`src/test/lineMapping.test.ts`）：
   - 文件上方增行、删行后的精确行号偏移；
   - 重复行（如多个 `return;` / `}`）通过上下上下文窗口正确消歧；
   - 光标在已修改行/空行上时通过就近锚点计算相对偏移；
   - 大改场景的越界行号安全截断。
2. **集成测试**（`src/test/openHistoricalFile.test.ts`）：
   - 打开真实 SVN 仓库的 File History diff，在修改后的本地文件中执行 `svn.openFile`，验证成功打开本地文件并定位到偏移后的正确行号；
   - 删除本地文件后再次执行 `svn.openFile`，验证弹出错误提示且不抛未捕获异常；
   - 验证 `TempSvnFs` 关闭文档 / `dispose()` 后元数据已清理。
3. **常规校验**：
   - `corepack yarn check`
   - `corepack yarn test:unit`
   - `corepack yarn test:integration`（Windows 需先取消 `ELECTRON_RUN_AS_NODE`）

## 后续 TODO

- [ ] **LSP 符号级兜底定位**：当历史版本与当前本地文件发生大段重写、纯文本行与就近锚点均无法命中时，可选通过 `vscode.executeDocumentSymbolProvider` 获取当前光标所在函数/方法符号路径（如 `AuthService.login`），在当前工作区文件中按同名符号定位到对应函数位置（需处理 `tempsvnfs:` 虚拟文档无 LSP 响应的静默降级）。
