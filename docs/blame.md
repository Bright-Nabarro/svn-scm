# SVN blame

SVN for VSCode can annotate a saved, versioned file with the revision that last changed each line.

## Commands

- **SVN: Toggle File Blame** enables or disables file blame mode for the active saved versioned file, including the left-side file blame column, 2px adjacency-colored author gutter bar, and selected-line inline annotation. Save pending editor changes first so filesystem blame data cannot be applied to a different in-memory buffer. While `svn blame` is running interactively, a cancellable notification progress bar is shown and repeated `Toggle File Blame` clicks are ignored until loading finishes or is cancelled (via the progress bar or **SVN: Hide Blame**).
  Triggering it on a file outside any opened SVN workspace repository or on an ignored/unversioned file displays a notification explaining why blame is unavailable; non-interactive `svn.blame.auto` stays silent.
- **SVN: Hide Blame** removes blame decorations and cancels any pending blame request for the active file.
- **SVN: Toggle File Blame Column** hides or restores only the left-side file blame column. It is also available from the line-number/gutter context menu and keeps the author gutter and selected-line annotation.

When blame is active and `svn.blame.inline` is enabled, the active line shows its author, date and revision inline, and hovering the inline annotation expands a commit details panel loaded lazily via `svn log --xml -r <rev>` (author, date, revision, full commit message, Copy Revision, and Open Full Log actions). Hovering any attributed line in the left-side file blame column keeps its concise author, date, revision, and commit message tooltip, loaded lazily via `svn log -r <rev>`.

## File blame

The file blame column shows the author and revision for each line in regular
type, even when syntax highlighting makes the code bold or italic. By default,
email-style authors display the local part before `@` in compact labels (controlled
by `svn.blame.authorSeparator`), while hovers retain the full SVN author name.
Author names are truncated and padded to a fixed width so revisions start in the
same column.
Each attributed row has a low-opacity background matching its author color.
Author colors are assigned once from the complete blame line sequence using an
author adjacency graph: each author keeps a single color throughout the file,
adjacent lines by different authors receive different colors whenever palette
colors are available, and when all palette colors conflict with adjacent
authors the color with the fewest adjacent conflicts is chosen.
It reuses the existing blame result,
so enabling it does not issue another SVN command. By default every attributed
line shows its author and revision label (consecutive lines from the same
revision can optionally be compacted via `svn.blame.compactConsecutiveLines`).
A file is rendered in full unless it exceeds 10,000 lines or 2,000 unique
revisions; those files render the visible ranges plus at least 500 lines of
outer padding above the first visible range and below the last visible range,
skipping hidden folded lines between disjoint visible ranges. Edits refresh the
column after
a short pause. Edited or newly inserted lines keep a blank placeholder so the
code column stays aligned. File blame mode and the column's hidden or visible
state are preserved when auto-blame reloads the file after saving. The column is
26 editor characters wide. Hovering any attributed line in the column shows the
author, full date, revision, and loads its commit message on demand via
`svn log -r <rev>` (returning immediately when already cached, and falling back
to revision, author, and date if loading fails or is cancelled).

## Settings

- `svn.blame.auto` automatically enables file blame for a versioned file when it becomes active or its repository reopens. Startup auto-blame waits until repository discovery and initial status have completed, then validates file membership. It is disabled by default because `svn blame` may require repository access and can be expensive on large histories.
- `svn.blame.authorSeparator` sets the separator used to shorten SVN author names in compact blame labels (defaults to `"@"` to keep only the username before `@`; set to `""` to keep the full author name, or specify a custom separator).
- `svn.blame.columnWidth` sets the fixed character width of the left-side file blame column (`12`–`80`, default `26`) and adjusts author name truncation automatically.
- `svn.blame.compactConsecutiveLines` compacts consecutive lines from the same revision in the file blame column when enabled (defaults to `false`, showing labels on every attributed line).
- `svn.blame.authorBackgroundOpacity` sets the opacity (`0`–`1`, default `0.2`) for both the author color background behind file blame rows and the 2px author gutter bar; set to `0` to hide both.
- `svn.blame.authorPalette` overrides the built-in 10-color author palette with a custom list of 6-digit hex colors (`#RRGGBB`); leave empty (`[]`) to use the built-in palette.
- `svn.blame.inline` controls whether the active line displays inline author, date, and revision blame text (default `true`).
- `svn.blame.ignoreWhitespace` controls the `-x` whitespace option passed to `svn blame`: `"all"` (`-w --ignore-eol-style`, default), `"eol"` (`--ignore-eol-style`), or `"none"`.

## Architecture and performance

Blame uses the existing `SourceControlManager` repository routing and `Repository.run()` / base repository execution path, so it shares the configured SVN executable, credential retry/prompt flow, encoding, process handling and output logging with the rest of the extension. `BlameController` coordinates editor/repository lifecycle, each loaded document owns a `BlameSession`, and rendering is isolated in `BlameDecorations`.

Blame is deliberately independent from status refresh. Enabling or using it does not add work to startup status, normal auto-refresh, targeted status refreshes, or remote-status polling. The optional file blame column reuses the cached blame result and does not fetch commit messages for every revision.

Decorations are limited to the visible editor ranges plus a buffer. The blame result is cached for the open document. Local edits shift attribution for untouched lines and remove attribution from lines changed in memory rather than assigning an old revision to new text. Closing the document, hiding blame, closing its repository, or disposing the extension cancels pending blame/log work and removes the cache and decorations.

Rapid selection events are debounced separately for each editor. The file blame column updates immediately on visible-range changes so a jump does not leave the target viewport undecorated. Concurrent log lookups for the same revision across selections and file blame column hovers are deduplicated and cached per session; cancelling one consumer only aborts the underlying `svn log` process when no other consumer still waits on that revision. Pending editor timers are cancelled when blame is cleared or the controller is disposed.

The implementation was informed by the MIT-licensed `opista/svn-blamer` extension, but uses this extension's existing SVN and lifecycle infrastructure rather than embedding a second SVN/process/authentication stack.
