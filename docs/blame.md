# SVN blame

SVN for VSCode can annotate a saved, versioned file with the revision that last changed each line.

## Commands

- **SVN: Show Blame** runs blame for the active saved versioned file. Save pending editor changes first so filesystem blame data cannot be applied to a different in-memory buffer.
- **SVN: Hide Blame** removes blame decorations for the active file.
- **SVN: Toggle File Blame** adds or removes file blame mode, including the left-side file blame column and author gutter.
- **SVN: Toggle File Blame Column** hides or restores only the left-side file blame column. It is also available from the line-number/gutter context menu and keeps the author gutter and selected-line annotation.

When blame is active, the editor gutter groups lines by revision. The active line also shows its revision and author inline. Hovering a decorated line or the active inline annotation shows revision, author, date, and the commit message. Commit messages are loaded lazily via `svn log -r <rev>` instead of fetching log messages for every revision up front.

## File blame

The file blame column shows the author and revision for each line. Author names
are truncated and padded to a fixed width so revisions start in the same column.
Each attributed row has a low-opacity background matching its author color.
It reuses the existing blame result,
so enabling it does not issue another SVN command. Consecutive lines from the
same revision are compacted into one label. A file is rendered in full unless it
exceeds 10,000 lines or 2,000 unique revisions; those files render the visible
ranges plus at least 500 lines of outer padding above the first visible range
and below the last visible range, skipping hidden folded lines between disjoint
visible ranges. Edits refresh the column after
a short pause. Edited or newly inserted lines keep a blank placeholder so the
code column stays aligned. File blame mode and the column's hidden or visible
state are preserved when auto-blame reloads the file after saving. The column is
26 editor characters wide. Hovering any attributed line in the column shows the
author, full date, revision, and loads its commit message on demand via
`svn log -r <rev>` (returning immediately when already cached, and falling back
to revision, author, and date if loading fails or is cancelled).

## Settings

- `svn.blame.auto` automatically enables blame for a versioned file when it becomes active or its repository reopens. Startup auto-blame waits until repository discovery and initial status have completed, then validates file membership. It is disabled by default because `svn blame` may require repository access and can be expensive on large histories.
- `svn.blame.gutter` controls gutter indicators while blame is active.

## Architecture and performance

Blame uses the existing `SourceControlManager` repository routing and `Repository.run()` / base repository execution path, so it shares the configured SVN executable, credential retry/prompt flow, encoding, process handling and output logging with the rest of the extension. `BlameController` coordinates editor/repository lifecycle, each loaded document owns a `BlameSession`, and rendering is isolated in `BlameDecorations`.

Blame is deliberately independent from status refresh. Enabling or using it does not add work to startup status, normal auto-refresh, targeted status refreshes, or remote-status polling. The optional file blame column reuses the cached blame result and does not fetch commit messages for every revision.

Decorations are limited to the visible editor ranges plus a buffer. The blame result is cached for the open document. Local edits shift attribution for untouched lines and remove attribution from lines changed in memory rather than assigning an old revision to new text. Closing the document, hiding blame, closing its repository, or disposing the extension cancels pending blame/log work and removes the cache and decorations.

Rapid selection and gutter viewport events are debounced separately for each editor. The file blame column updates immediately on visible-range changes so a jump does not leave the target viewport undecorated. Concurrent log lookups for the same revision across selections and file blame column hovers are deduplicated and cached per session; cancelling one consumer only aborts the underlying `svn log` process when no other consumer still waits on that revision. Pending editor timers are cancelled when blame is cleared or the controller is disposed.

The implementation was informed by the MIT-licensed `opista/svn-blamer` extension, but uses this extension's existing SVN and lifecycle infrastructure rather than embedding a second SVN/process/authentication stack.
