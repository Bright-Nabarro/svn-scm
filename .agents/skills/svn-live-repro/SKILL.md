---
name: svn-live-repro
description: >-
  Reproduce and visually verify svn-scm bugs in a real VS Code Extension
  Development Host against an isolated temporary local SVN repository, capture
  and inspect Windows screenshots, and file Chinese GitHub Issues or PR
  verification evidence with embedded screenshots. Use when asked to reproduce
  UI/lifecycle/large-file bugs locally, capture verification screenshots, or
  file confirmed bugs on GitHub Issues.
---

# Live SVN + VS Code Reproduction & GitHub Issue / PR Evidence

Use this workflow to verify concrete defects and fixes end-to-end without
polluting the project workspace or Git branches.

## 1. Build an isolated local SVN test repository

Create all test repositories, working copies, and temporary VS Code profiles in
the system temp directory (e.g. `%TEMP%\svn-blame-repro\`), never inside the
project Git checkout:

1. Create the repository with `svnadmin create <repoDir>`.
2. For multi-author history and large-revision fixtures (e.g., >10,000 lines and
   >2,000 unique revisions to trigger viewport mode), stream an SVN dump v2
   directly into `svnadmin load -q <repoDir>` via Node instead of running
   thousands of `svn commit` processes.
3. Include targeted fixtures as needed:
   - small multi-author file (long author names, consecutive revision blocks,
     multiline commit logs);
   - large file with few revisions (e.g. 15,000 lines / 50 revisions, ~3s real
     `svn blame`);
   - large file with >2,000 unique revisions (viewport mode & foldable blocks);
   - filename containing `@` (e.g. `file@v2.ts`) for peg-revision testing;
   - uncommitted `svn add` file and unversioned file.
4. Check out via `svn checkout -q file:///<repoDir> <wcDir>`.

## 2. Launch a real VS Code Extension Development Host

1. Compile the extension (`corepack yarn test-compile`) before launching.
2. **Unset `ELECTRON_RUN_AS_NODE`** in the launcher process (`delete
   process.env.ELECTRON_RUN_AS_NODE` in Node, or `Remove-Item
   Env:ELECTRON_RUN_AS_NODE` in PowerShell). Leaving it set causes `Code.exe`
   to execute as plain Node and reject VS Code CLI options.
3. Use `@vscode/test-electron`'s `runTests()` pointing `vscodeExecutablePath`
   at the local `Code.exe` (avoiding re-downloading VS Code) with fresh
   `--user-data-dir` and `--extensions-dir` in `%TEMP%`, plus
   `--disable-workspace-trust`, `--skip-welcome`, `--skip-release-notes`, and
   `<wcDir>`.

## 3. Capture and inspect Windows screenshots reliably

1. Capture the window using Win32 `PrintWindow(hwnd, hdc, 2)`
   (`PW_RENDERFULLCONTENT = 2`, which works on GPU-rendered Electron/Chromium
   windows; fall back to `CopyFromScreen` only if `PrintWindow` returns false).
2. **Match the OS window title precisely** using `"- <wcFolderName> -"` (e.g.
   `"- wc -"`):
   - Do **not** match generic `"Extension Development Host"`, which can capture
     a sibling test host window when integration tests run in parallel.
   - Do **not** match Chromium custom titlebar text like
     `"[Extension Development Host] wc"`, which Win32 `GetWindowText` does not
     return.
3. Visually inspect **every** saved PNG with `read_file` to confirm the defect
   or fix is actually visible on screen before reporting.

## 4. File Chinese GitHub Issues / PR screenshots

1. Verify `gh auth status` (on Windows, `C:\Program Files\GitHub CLI\gh.exe` if
   the current process PATH has not been refreshed since installation).
2. If the repository is a fork with Issues disabled, enable them with
   `gh repo edit <owner/repo> --enable-issues`.
3. **Never commit screenshots into code branches.** Host screenshots externally:
   - Create/update a secret GitHub Gist (`gh gist create`), push the PNG files
     into the gist's Git repo, verify a raw image URL
     (`https://gist.githubusercontent.com/<owner>/<gistId>/raw/<file>.png`)
     returns `200 image/png`, and immediately delete the temporary local gist
     clone.
4. Write each Issue or PR body in **Chinese** to a UTF-8 file and pass
   `--body-file` to `gh issue create` / `gh pr create` (avoids Windows
   PowerShell encoding corruption on CJK text), embedding screenshot Markdown
   links under `### 实机复现截图` (for Issues) or `### 修复后实机截图` (for PRs).
5. Call `link_issue` / `link_pull_request` for every created Issue or PR URL
   when available, reference `Closes #<number>` in fix PRs, and do **not**
   duplicate GitHub Issues into `docs/TODO.md`.
