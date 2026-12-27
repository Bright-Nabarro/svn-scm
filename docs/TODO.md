# SVN 扩展开发待办

## Blame

参考 Gitlens 的作者查看体验，改善当前行署名和悬浮详情的展示，让提交人、日期、修订号和提交说明更容易查看。

### 界面展示

- [x] 去掉侧边时间显示（左侧 File Blame 列已仅显示作者与修订号，日期移至 Hover 展示）
- [x] 去除左侧圆圈（File Blame 开启时隐藏 gutter 圆圈）
- [x] 触发 blame 按钮变成当前行的: 提交人，日期，修订号（与 Toggle git blame editor类似（也与当前效果相似））（当前行行内注释已改为 `提交人 · 日期 · 修订号`，并在 File Blame 开启时保持显示）
- [x] blame生效时右侧的Hover的提交信息变成面板扩展(svn log -r xxx)（修复 `blameLog` 正则并通过 `svn log --xml -r` 按需加载，右侧行内 Blame Hover 展示完整作者/时间/修订号、完整多行提交说明及 Copy Revision / Open Full Log 操作，左侧 Hover 保持不变，且仅在 `svn.blame.inline` 启用时生效）
- [x] 左侧新增一条：显示提交人，日期，修订号（参照gitlens左侧信息）
- [x] 鼠标在上面可以看提交消息(svn log -r xxxx)（已在 PR #10 / #3 中完成：修复 `blameLog` 正则缺陷，右侧行内注释与左侧任意行悬停均可按需异步加载并缓存 `svn log -r` 提交消息）
- [x] Fileblame需要看每一行（所有已归属的 blame 行均在左侧 File Blame 列展示作者与修订号，不再合并同 revision 连续行；未归属/本地编辑行仍保留空白占位以维持代码列对齐）
- [x] 增加邮箱分隔符特化（左侧 File Blame 列与当前行行内注释对邮箱格式作者自动按 `@` 截取用户名展示，Hover 与作者配色映射仍保留完整 SVN 作者名）
- [x] 触发 File Blame 时在右下角弹出进度条，且加载期间屏蔽重复点击（执行 `svn blame` 期间在右下角显示可取消的通知进度条，加载完成或通过进度条取消/`Hide Blame` 后立即关闭；正在加载 File Blame 时重复点击 `Toggle File Blame` 直接忽略，不翻转状态、不中止重发，确保加载完成后正常显示）

### 作者色条

- [x] **File Blame 作者色条支持邻接图着色**（已在提交 `0cedc1f` 中完成：根据完整 blame 行序列建立物理相邻非空不同作者的无向加权邻接图，按首次出现顺序贪心着色并均衡复用调色板，调色板耗尽时选择相邻冲突最少的颜色，并补充单测与会话回归测试）。

### 稳定性

- [x] **修复自动 Blame 保存后的隐藏 Session**（已在 PR #11 / #7 中修复：加载被打断后撤销/保存不再以双模式关闭状态创建隐藏 session，`select()` 在双模式关闭时也不再请求 `blameLog`，并已补充回归测试）。

## Diff

- [x] **SVN DIFF** 支持历史版本的当前工作区对应文件打开和偏移函数（lsp？）（方案见 `docs/todo/svn-diff-open-file-offset.md`：记录 `tempsvnfs:` 到本地工作区文件路径的元数据映射并随关闭/释放清理；`svn.openFile` 支持从历史 diff 与单历史版本跳回本地文件、缺失时弹窗提示，并通过纯文本行上下文 + 就近锚点相对偏移自动定位到对应行；LSP 符号兜底已记入该文档的后续 TODO）
- [x] **历史对比虚拟文件设为只读**：`TempSvnFs` 注册 `tempsvnfs:` 文件系统提供者时已补上 `isReadonly: true`，历史对比与 `Open this revision` 文档均为只读，消除 Diff 槽 `→` 覆盖箭头及误编辑状态，并已适配 `activationTransaction.test.ts` 与补充回归测试。

## History

- [x] **File History** 打开File History的diff对比时，保持源文件（复用 `resolveHistoricalLocalUri` 统一解析 `file:` / `svn:`（`SHOW`） / `tempsvnfs:` 与激活 diff 标签页对应的本地文件：同文件 diff 保持当前 File History 与筛选状态零闪烁不清空，跨文件 diff 自动跟随切换到对应文件的 File History，无关/日志虚拟文档仍正常清空）
- [x] **为 SVN History 增加搜索和筛选**（方案见 `docs/todo/svn-history-search-and-filter.md`：采用乌龟风格将「闭区间范围/全量加载」与「统一关键词即时过滤」分离；未选范围直接搜索默认拉取最近 1 天；支持日期闭区间、提交修订号闭区间、Load All 可取消进度条、按需延迟加载 commit 改动文件列表与一键还原浏览缓存）
- [x] **为单文件 SVN History 增加搜索**（File History 复用同一套乌龟风格范围加载与统一关键词即时筛选，默认 `max(最近 1 天, 500 条)`，单文件关闭 `-v` 提速并修正筛选态打开 diff 对比真实前驱修订号）
- [ ] **直接根据提交编号（Revision）直查历史记录**（待进一步设计其与单行搜索面板的交互方式，当前先通过统一关键词和修订号闭区间覆盖）。
- [ ] **优化提交人相关界面**。参考 Git 的提交记录界面，优化仓库历史、文件历史和提交详情中的提交人展示。

## 设置配置项

- [x] **邮箱分隔符特化配置**（新增 `svn.blame.authorSeparator` 配置项，默认 `"@"` 截取 `@` 前用户名，设为空字符串 `""` 保留完整作者名，也支持自定义分隔符并支持修改配置后实时刷新可见 Blame 视图）。
- [x] **左侧 File Blame 列定长宽度配置**（新增 `svn.blame.columnWidth`，范围 `12`–`80`、默认 `26`，自动联动作者名截断长度并支持热刷新）。
- [x] **连续同修订行合并展示配置**（新增 `svn.blame.compactConsecutiveLines`，默认 `false` 逐行展示，开启后合并同 revision 连续行仅首行展示标签，支持热刷新）。
- [x] **作者配色与背景透明度配置**（新增 `svn.blame.authorBackgroundOpacity` 默认 `0.2` 且同步控制左侧 2px 作者色条与列背景透明度/设为 `0` 同步隐藏，以及 `svn.blame.authorPalette` 自定义 6 位十六进制调色板，支持热刷新）。
- [x] **当前行行内 Blame 显示开关**（新增 `svn.blame.inline`，默认 `true`，控制当前光标行行尾 inline blame 显隐，支持热刷新）。
- [x] **Blame 空白忽略选项配置**（新增 `svn.blame.ignoreWhitespace`，支持 `"all"` / `"eol"` / `"none"`，控制 `svn blame` 的 `-x` 参数并在切换时重载当前干净文件的 Blame 会话）。
