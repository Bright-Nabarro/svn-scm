# SVN 扩展开发待办

## Blame

参考 Gitlens 的作者查看体验，改善当前行署名和悬浮详情的展示，让提交人、日期、修订号和提交说明更容易查看。

### 界面展示

- [ ] 去掉侧边时间显示
- [x] 去除左侧圆圈（File Blame 开启时隐藏 gutter 圆圈）
- [ ] 触发 blame 按钮变成当前行的: 提交人，日期，修订号（与 Toggle git blame editor类似（也与当前效果相似））（当前行已显示修订号和作者，并在 File Blame 开启时保持显示；尚未包含日期）
- [ ] blame生效时点击左侧的提交信息变成右侧面板扩展
- [x] 左侧新增一条：显示提交人，日期，修订号（参照gitlens左侧信息）
- [ ] 鼠标在上面可以看提交消息(svn log -r xxxx)（当前可显示已加载/选中 revision 的提交消息；任意行悬停按需执行 `svn log -r` 尚未实现）
- [ ] Fileblame需要看每一行（当前同一 revision 的连续行仍会合并显示，只显示首个标签）
- [ ] 增加邮箱分隔符特化

### 作者色条

- [ ] **File Blame 作者色条支持邻接图着色**。第一版暂不做相邻检测；后续根据完整 blame 行序列建立作者邻接图（相邻非空且不同作者连边），按首次出现顺序贪心着色，保证同一作者全文件同色、相邻不同作者异色；调色板耗尽时选择冲突最少的颜色。

### 稳定性

- [ ] **修复自动 Blame 保存后的隐藏 Session**。当 `svn.blame.auto=true` 且保存时没有 session/pending（例如编辑取消 pending 后保存），`restartAutoBlame()` 会以两个模式都关闭的状态调用 `show()`，仍执行 `svn blame/log` 并创建不可见 session。无启用模式时直接跳过，或按 `blame.auto` 语义默认恢复普通 blame；补保存路径回归测试。

## Diff

- [ ] **SVN DIFF** 支持历史版本的当前工作区对应文件打开和偏移函数（lsp？）

## History

- [ ] **File History** 打开File History的diff对比时，保持源文件
- [ ] **为 SVN History 增加搜索和筛选**。支持按提交说明关键词搜索，以及按指定日期、SVN 修订号和提交人查找。
- [ ] **为单文件 SVN History 增加搜索**。在 File History 中搜索当前文件的提交记录。
- [ ] **优化提交人相关界面**。参考 Git 的提交记录界面，优化仓库历史、文件历史和提交详情中的提交人展示。
