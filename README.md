# SVN for VSCode

> Independent maintained fork of [AntonM030481/svn-scm](https://github.com/AntonM030481/svn-scm)
> and [JohnstonCode/svn-scm](https://github.com/JohnstonCode/svn-scm).
> Not affiliated with or endorsed by the original publishers.

Modern Subversion integration for VS Code with GitLens-style SVN Blame,
TortoiseSVN-style History Search, large working-copy support, and everyday SCM
workflows.

![CI](https://github.com/Bright-Nabarro/svn-scm/actions/workflows/main.yml/badge.svg)

## Featured: SVN Blame & File Blame

![SVN File Blame](images/docs/blame.png)

Open any saved, versioned file and click **SVN: Toggle File Blame** in the
editor title bar (or run **SVN: Show Blame**):

- **Per-line File Blame column & author gutter**: every attributed line shows
  its author and revision alongside an adjacency-colored 2px author gutter bar
  and matching tinted row background. Right-click the line-number/gutter area
  (or run **SVN: Toggle File Blame Column**) to hide or restore only the column.
- **Active-line inline blame & hover panel**: displays
  `author · date · revision` at the end of the active line; hovering loads the
  full commit message via `svn log -r` with quick **Copy Revision** and
  **Open Full Log** actions (UTF-8 XML-backed, no Windows locale garbling).
- **Smooth loading**: interactive File Blame shows a cancellable progress
  notification and ignores duplicate clicks while `svn blame` is running.
- **Configurable display**: customize author shortening (`authorSeparator`),
  column width (`columnWidth`), consecutive-line compaction
  (`compactConsecutiveLines`), custom color palette & synced opacity
  (`authorPalette`, `authorBackgroundOpacity`), inline toggle (`inline`), and
  whitespace handling (`ignoreWhitespace`). See [SVN blame](docs/blame.md).

## Featured: SVN History & File History Search

![SVN History Search and Range Picker](images/docs/history-search.png)

Both **SVN History** (in the Source Control sidebar) and **File History** (in
the Subversion activity bar) share a TortoiseSVN-style search and range loading
workflow:

- **Unified keyword search**: click the search icon in the view toolbar to
  filter commits by commit message, author, or revision number (space-separated
  AND tokens). Searching without an active range automatically fetches
  `max(Last 1 Day, 500 commits)` and filters subsequent queries locally without
  extra SVN calls.
- **Closed date & revision ranges**: click the calendar icon to pick inclusive
  presets (`Last 1 Day`, `Today`, `Last 7/30/90 Days`, `This Year`), enter a
  custom date range (`YYYY-MM-DD`, `YYYY-MM`, or `YYYY-MM-DD..YYYY-MM-DD`),
  enter a revision range (`18000..18500`, `18500:18000`, or `18500`), or run a
  cancellable **Load All History** scan.
- **Built for large repositories**: range scans skip `-v` and load changed file
  lists on demand when expanding a commit; single-repository **SVN History**
  flattens directly to commits; clearing filters immediately restores the
  previous browse cache.

![File History Search and Historical Diff](images/docs/file-history-search.png)

- **File History diff workflow**: opening a historical diff from **File
  History** keeps the current file history and active filters intact
  (auto-switching on cross-file diffs), opens historical revisions as read-only,
  and supports **Open File** in the diff title bar to jump to the matching line
  in your local working copy.

## Requirements & Installation

- Requires a local [SVN command-line client](https://subversion.apache.org)
  (1.6+). On Windows with TortoiseSVN, install **Command Line Tools** and add
  `svn.exe` to `PATH`.
- Marketplace ID: `lin17.svn-for-vscode` (or install a VSIX from
  [GitHub Releases](https://github.com/Bright-Nabarro/svn-scm/releases/latest);
  see [Installing from a VSIX](docs/install.md)). Disable other SVN SCM
  extensions to avoid duplicate Source Control providers.

## Core SVN Workflows

Inherited and maintained capabilities from the upstream codebase:

- **Stage & commit**: separate **Changes** and **Staged Changes** groups with
  **Stage**, **Unstage**, and **Commit Staged**; opened workspace folders
  sharing one physical working copy combine into a single SCM provider.
- **Branch changes & incoming updates**: **Branch Changes** in the Subversion
  activity bar, cancellable text-log search, and on-demand or polled remote
  incoming changes.
- **Conflicts & diffs**: three-way Merge Editor for text conflicts (with normal
  editor fallback), quick diffs, patches, revert, cleanup, checkout, and
  branching/switching.
- **Large working copies**: startup status snapshot, targeted incremental
  refreshes with full-status fallback, changelists, externals, and nested
  working copies.

## Settings

Change settings in the VS Code Settings UI or in `settings.json`. See
[settings behavior and application timing](docs/settings.md) for details.

<!--begin-settings-->
| Config | Description | Default |
| --- | --- | --- |
| `svn.autorefresh` | Whether auto refreshing is enabled | `true` |
| `svn.commit.checkEmptyMessage` | Check empty message before commit | `true` |
| `svn.conflicts.autoResolve` | Automatically mark a conflicted file as resolved after saving it without conflict markers. When disabled, ask for confirmation. | `false` |
| `svn.default.encoding` | Encoding of svn output if the output is not utf-8. When this parameter is null, the encoding is automatically detected. Example: 'windows-1252'. | `null` |
| `svn.defaultCheckoutDirectory` | The default location to checkout a svn repository. | `null` |
| `svn.delete.actionForDeletedFiles` | When a file is deleted, what SVN should do? &#96;none&#96; - Do nothing, &#96;prompt&#96; - Ask the action, &#96;remove&#96; - automatically remove from SVN Allowed values: `"none"`, `"prompt"`, `"remove"`. | `"prompt"` |
| `svn.delete.ignoredRulesForDeletedFiles` | Ignored files/rules for &#96;svn.delete.actionForDeletedFiles&#96;(Ex.: file.txt or \*\*/\*.txt) | `[]` |
| `svn.detectExternals` | Controls whether to automatically detect svn externals. | `true` |
| `svn.detectIgnored` | Controls whether to automatically detect svn on ignored folders. | `true` |
| `svn.diff.withHead` | Show diff changes using latest revision in the repository. Set false to use latest revision in local folder | `true` |
| `svn.enabled` | Whether svn is enabled | `true` |
| `svn.experimental.detect_encoding` | Try the experimental encoding detection | `false` |
| `svn.experimental.encoding_priority` | Priority of encoding | `[]` |
| `svn.gravatar.icon_url` | Url for the gravitar icon using the \<AUTHOR\>, \<AUTHOR_MD5\> and \<SIZE\> placeholders | `"https://www.gravatar.com/avatar/<AUTHOR_MD5>.jpg?s=<SIZE>&d=robohash"` |
| `svn.gravatars.enabled` | Use garavatar icons in log viewers | `true` |
| `svn.ignoreMissingSvnWarning` | Ignores the warning when SVN is missing | `false` |
| `svn.ignoreRepositories` | List of SVN repositories to ignore. | `null` |
| `svn.ignoreWorkingCopyIsTooOld` | Ignores the warning when working copy is too old | `false` |
| `svn.layout.branchesRegex` | Regex to detect path for 'branches' in SVN URL, 'null' to disable. Subpath use 'branches/[^/]+/([^/]+)(/.\*)?' (Ex.: 'branches/...', 'versions/...') | `"branches/([^/]+)(/.*)?"` |
| `svn.layout.branchesRegexName` | Regex group position for name of branch | `1` |
| `svn.layout.showFullName` | Set true to show 'branches/\<name\>' and false to show only '\<name\>' | `true` |
| `svn.layout.tagRegexName` | Regex group position for name of tag | `1` |
| `svn.layout.tagsRegex` | Regex to detect path for 'tags' in SVN URL, 'null' to disable. Subpath use 'tags/[^/]+/([^/]+)(/.\*)?'. (Ex.: 'tags/...', 'stamps/...') | `"tags/([^/]+)(/.*)?"` |
| `svn.layout.trunkRegex` | Regex to detect path for 'trunk' in SVN URL, 'null' to disable. (Ex.: '(trunk)', '(main)') | `"(trunk)(/.*)?"` |
| `svn.layout.trunkRegexName` | Regex group position for name of trunk | `1` |
| `svn.log.length` | Maximum log entries per history page and previous-message list (1-1000; invalid values use 50) | `50` |
| `svn.multipleFolders.depth` | Maximum depth to find subfolders using SVN | `4` |
| `svn.multipleFolders.enabled` | Allow to find subfolders using SVN | `false` |
| `svn.multipleFolders.ignore` | Folders to ignore using SVN | `["**/.git","**/.hg","**/vendor","**/node_modules"]` |
| `svn.path` | Path to the svn executable | `null` |
| `svn.previousCommitsUser` | Exact, case-sensitive author for previous commit messages, searched within the latest 1000 log entries; returns at most svn.log.length messages. Requires svn \>= 1.8 | `null` |
| `svn.refresh.remoteChanges` | Refresh remote changes on refresh command | `false` |
| `svn.remoteChanges.checkFrequency` | Background remote-check interval in seconds. 0 disables polling, not manual remote refresh. Invalid values disable polling | `300` |
| `svn.showOutput` | Show the output window when the extension starts | `false` |
| `svn.showUpdateMessage` | Show the update message when update is run | `true` |
| `svn.sourceControl.changesLeftClick` | Set left click functionality on changes resource state Allowed values: `"open"`, `"open diff"`. | `"open diff"` |
| `svn.sourceControl.combineExternalIfSameServer` | Combine the svn external in the main if is from the same server. | `false` |
| `svn.sourceControl.countUnversioned` | Allow to count unversioned files in status count | `true` |
| `svn.sourceControl.hideUnversioned` | Hide unversioned files in Source Control UI | `false` |
| `svn.sourceControl.ignore` | Minimatch patterns hiding unversioned files in SCM; does not set SVN ignore properties or implement .gitignore files | `[]` |
| `svn.sourceControl.ignoreOnCommit` | Changelists to ignore on commit | `["ignore-on-commit"]` |
| `svn.sourceControl.ignoreOnStatusCount` | Changelists to ignore on status count | `["ignore-on-commit"]` |
| `svn.update.ignoreExternals` | Set to ignore externals definitions on update (add --ignore-externals) | `true` |
| `svn.blame.auto` | Automatically show SVN blame when opening a versioned file | `false` |
| `svn.blame.gutter` | Show revision indicators in the editor gutter while SVN blame is active | `true` |
| `svn.blame.authorSeparator` | Separator used to shorten SVN author names in compact blame labels (shows only the part before the first match; leave empty to show the full author name) | `"@"` |
| `svn.blame.columnWidth` | Fixed width (in characters) of the left-side file blame column; author truncation adjusts automatically to keep revisions aligned | `26` |
| `svn.blame.compactConsecutiveLines` | Compact consecutive lines from the same revision in the file blame column so only the first line of each block displays the label | `false` |
| `svn.blame.authorBackgroundOpacity` | Opacity (0 to 1) of the author color background and author gutter bar in file blame mode; set to 0 to hide both | `0.2` |
| `svn.blame.authorPalette` | Custom list of 6-digit hex colors (for example #4D8BFF) for blame author colors; leave empty to use the built-in palette | `[]` |
| `svn.blame.inline` | Show inline blame annotation (author, date, revision) at the end of the active line while SVN blame is active | `true` |
| `svn.blame.ignoreWhitespace` | Whitespace handling passed to svn blame Allowed values: `"all"`, `"eol"`, `"none"`. | `"all"` |
<!--end-settings-->

## Contributing & Project History

- Issues & PRs: [GitHub Issues](https://github.com/Bright-Nabarro/svn-scm/issues)
  / [Pull Requests](https://github.com/Bright-Nabarro/svn-scm/pulls) ·
  [Maintainer docs](docs/README.md)
- Maintained fork of [AntonM030481/svn-scm](https://github.com/AntonM030481/svn-scm)
  and [JohnstonCode/svn-scm](https://github.com/JohnstonCode/svn-scm)
  ([original contributors](https://github.com/JohnstonCode/svn-scm/graphs/contributors)).
  The `svn.*` command and configuration namespace is kept for compatibility.
  Requires a local SVN client; manually installed VSIXs do not auto-update via
  Marketplace.
