import {
  Disposable,
  Hover,
  Position,
  Range,
  TextDocument,
  TextDocumentChangeEvent,
  TextEditor,
  workspace
} from "vscode";
import {
  BlameAuthorColorMap,
  buildBlameAuthorColors
} from "./blameAuthorColors";
import { BlameDecorations, fileBlameHoverMarkdown } from "./blameDecorations";
import {
  fileBlameViewportRange,
  fileBlameVisibleRange,
  FileBlameViewportRange,
  shouldRefreshFileBlameViewport,
  shouldUseFileBlameViewport
} from "./blameFormat";
import { blameInline } from "./helpers/settingValues";
import { shiftBlameLines } from "./blameModel";
import { SvnBlameLine } from "./parser/blameParser";
import { Repository } from "./repository";
import { SvnCancellationError } from "./svnProcess";
import { ISvnLogEntry } from "./common/types";

export class BlameSession implements Disposable {
  private readonly logs = new Map<string, ISvnLogEntry>();
  private authorColors: Map<string, string>;
  private readonly decorations = new BlameDecorations();
  private fileBlameRendered = new WeakMap<
    TextEditor,
    FileBlameViewportRange | undefined
  >();
  private revisions = new Set<string>();
  private fileBlameColumnVisible: boolean;
  private readonly fileBlameTimers = new Map<
    TextEditor,
    ReturnType<typeof setTimeout>
  >();
  private selectionGeneration = 0;
  private pendingLog?: {
    revision: string;
    controller: AbortController;
    promise: Promise<ISvnLogEntry | undefined>;
  };
  private disposed = false;

  constructor(
    public readonly repository: Repository,
    private lines: SvnBlameLine[],
    private fileBlameEnabled = false,
    private blameEnabled = false,
    fileBlameColumnVisible = true,
    authorPalette?: readonly string[]
  ) {
    this.fileBlameColumnVisible = fileBlameColumnVisible;
    for (const line of lines) {
      this.revisions.add(line.revision);
    }
    this.authorColors = buildBlameAuthorColors(lines, authorPalette);
  }

  public get uniqueRevisionCount(): number {
    return this.revisions.size;
  }

  public render(editor: TextEditor): void {
    if (this.disposed) return;

    if (this.fileBlameEnabled) {
      this.cancelFileBlameTimer(editor);
      this.renderFileBlame(editor);
    } else {
      this.cancelFileBlameTimers();
      this.decorations.clearFileBlame();
      this.decorations.clearAuthorGutter();
      this.fileBlameRendered = new WeakMap();
    }

    this.renderGutter(editor);
  }

  public updateAuthorPalette(authorPalette?: readonly string[]): void {
    if (this.disposed) return;
    this.authorColors = buildBlameAuthorColors(this.lines, authorPalette);
    this.decorations.clearAuthorGutter();
    this.fileBlameRendered = new WeakMap();
  }

  public refreshDecorations(editor: TextEditor): void {
    if (this.disposed) return;
    this.fileBlameRendered.delete(editor);
    this.render(editor);
    if (this.blameEnabled || this.fileBlameEnabled) {
      void this.select(editor);
    }
  }

  public renderFileBlame(editor: TextEditor): void {
    if (this.disposed || !this.fileBlameEnabled || editor.document.isClosed) {
      return;
    }

    const lineCount = editor.document.lineCount;
    if (!shouldUseFileBlameViewport(lineCount, this.uniqueRevisionCount)) {
      if (this.fileBlameRendered.has(editor)) return;
      this.decorations.renderFileBlame(
        editor,
        this.lines,
        true,
        this.authorColors,
        this.fileBlameColumnVisible
      );
      this.fileBlameRendered.set(editor, undefined);
      return;
    }

    const visible = fileBlameVisibleRange(editor.visibleRanges);
    if (!visible) {
      return;
    }

    const rendered = this.fileBlameRendered.get(editor);
    if (
      this.fileBlameRendered.has(editor) &&
      rendered &&
      !shouldRefreshFileBlameViewport(
        visible.from,
        visible.to,
        rendered.from,
        rendered.to,
        undefined,
        lineCount
      )
    ) {
      return;
    }

    this.decorations.renderFileBlame(
      editor,
      this.lines,
      false,
      this.authorColors,
      this.fileBlameColumnVisible
    );
    this.fileBlameRendered.set(
      editor,
      fileBlameViewportRange(editor.visibleRanges, lineCount)
    );
  }

  public renderGutter(editor: TextEditor): void {
    if (
      this.disposed ||
      !this.blameEnabled ||
      this.fileBlameEnabled ||
      editor.document.isClosed
    ) {
      return;
    }

    this.decorations.renderGutter(editor, this.lines, this.logs);
  }

  public toggleFileBlame(editor: TextEditor): void {
    this.setFileBlameEnabled(editor, !this.fileBlameEnabled);
  }

  public hideFileBlameColumn(): void {
    if (
      this.disposed ||
      !this.fileBlameEnabled ||
      !this.fileBlameColumnVisible
    ) {
      return;
    }
    this.fileBlameColumnVisible = false;
    this.decorations.clearFileBlameColumn();
  }

  public restoreFileBlameColumn(editor: TextEditor): void {
    if (
      this.disposed ||
      !this.fileBlameEnabled ||
      this.fileBlameColumnVisible
    ) {
      return;
    }
    this.fileBlameColumnVisible = true;
    this.fileBlameRendered = new WeakMap();
    this.cancelFileBlameTimer(editor);
    this.renderFileBlame(editor);
  }

  public toggleFileBlameColumn(editor: TextEditor): void {
    if (this.disposed || !this.fileBlameEnabled) {
      return;
    }
    if (this.fileBlameColumnVisible) {
      this.hideFileBlameColumn();
    } else {
      this.restoreFileBlameColumn(editor);
    }
  }

  public setFileBlameEnabled(editor: TextEditor, enabled: boolean): void {
    if (this.disposed || this.fileBlameEnabled === enabled) return;
    this.cancelFileBlameTimers();
    this.fileBlameEnabled = enabled;
    this.fileBlameColumnVisible = true;
    this.fileBlameRendered = new WeakMap();
    if (enabled) {
      this.decorations.clearActive();
      this.decorations.clearGutter();
      this.renderFileBlame(editor);
    } else {
      this.decorations.clearFileBlame();
      this.decorations.clearAuthorGutter();
      if (this.blameEnabled) {
        this.renderGutter(editor);
      }
    }
    if (this.blameEnabled || this.fileBlameEnabled) {
      void this.select(editor);
    }
  }

  public setBlameEnabled(editor: TextEditor, enabled: boolean): void {
    if (this.disposed || this.blameEnabled === enabled) return;
    this.blameEnabled = enabled;
    if (!enabled) {
      this.decorations.clearActive();
      this.decorations.clearGutter();
    } else if (!this.fileBlameEnabled) {
      this.renderGutter(editor);
    }
    if (this.blameEnabled || this.fileBlameEnabled) {
      void this.select(editor);
    }
  }

  public isBlameEnabled(): boolean {
    return this.blameEnabled;
  }

  public isFileBlameEnabled(): boolean {
    return this.fileBlameEnabled;
  }

  public isFileBlameColumnVisible(): boolean {
    return this.fileBlameColumnVisible;
  }

  public getAuthorColors(): BlameAuthorColorMap {
    return this.authorColors;
  }

  public getFileBlameHover(
    document: TextDocument,
    position: Position
  ): Hover | undefined {
    if (
      this.disposed ||
      !this.fileBlameEnabled ||
      !this.fileBlameColumnVisible ||
      position.character !== 0
    ) {
      return undefined;
    }

    const line = this.lines.find(item => item.line === position.line + 1);
    if (!line) {
      return undefined;
    }

    const range = new Range(
      position.line,
      0,
      position.line,
      document.lineAt(position.line).text.length
    );
    return new Hover(
      fileBlameHoverMarkdown(line, this.logs.get(line.revision)?.msg),
      range
    );
  }

  public async select(editor: TextEditor): Promise<void> {
    if (this.disposed) return;

    const generation = ++this.selectionGeneration;
    const selectedLine = editor.selection.active.line + 1;
    const blame = this.lines.find(line => line.line === selectedLine);
    if (this.pendingLog && this.pendingLog.revision !== blame?.revision) {
      this.pendingLog.controller.abort();
      this.pendingLog = undefined;
    }

    this.decorations.clearActive();
    if (!blame || (!this.blameEnabled && !this.fileBlameEnabled)) return;

    const inlineEnabled = blameInline(
      workspace.getConfiguration("svn", editor.document.uri).get("blame.inline")
    );
    if (!inlineEnabled) {
      if (this.pendingLog) {
        this.pendingLog.controller.abort();
        this.pendingLog = undefined;
      }
      return;
    }

    const isCurrent = () =>
      !this.disposed &&
      this.selectionGeneration === generation &&
      !editor.document.isClosed &&
      editor.selection.active.line + 1 === selectedLine;

    const canFetchLog =
      !this.logs.has(blame.revision) && /^\d+$/.test(blame.revision);

    const renderActive = (loading: boolean) => {
      if (!isCurrent()) return;
      if (!this.blameEnabled && !this.fileBlameEnabled) return;
      this.decorations.renderActive(
        editor,
        blame,
        this.logs.get(blame.revision),
        {
          loading,
          workspaceRoot: this.repository.workspaceRoot
        }
      );
    };

    renderActive(canFetchLog);

    if (!canFetchLog) {
      return;
    }

    let request = this.pendingLog;
    if (!request) {
      const controller = new AbortController();
      request = {
        revision: blame.revision,
        controller,
        promise: this.repository.blameLog(
          editor.document.uri.fsPath,
          blame.revision,
          controller.signal
        )
      };
      this.pendingLog = request;
    }
    const { controller } = request;

    try {
      const entry = await request.promise;
      if (controller.signal.aborted || !isCurrent()) return;
      if (!entry) {
        renderActive(false);
        return;
      }

      this.logs.set(blame.revision, entry);
      this.renderGutter(editor);
      renderActive(false);
    } catch (error) {
      if (
        !(error instanceof SvnCancellationError) &&
        !controller.signal.aborted
      ) {
        // Per-line blame remains useful even if revision details are unavailable.
        renderActive(false);
      }
    } finally {
      if (this.pendingLog === request) {
        this.pendingLog = undefined;
      }
    }
  }

  public applyDocumentChange(
    event: TextDocumentChangeEvent,
    editors: readonly TextEditor[] = []
  ): void {
    if (this.disposed || !event.contentChanges.length) return;

    this.cancelSelection();
    this.decorations.clearActive();

    this.lines = shiftBlameLines(
      this.lines,
      event.contentChanges.map(change => ({
        startLine: change.range.start.line,
        startCharacter: change.range.start.character,
        endLine: change.range.end.line,
        endCharacter: change.range.end.character,
        insertedLineCount: (change.text.match(/\n/g) ?? []).length,
        preservesEndLine:
          change.text.length === 0 || change.text.endsWith("\n"),
        startLineShift: this.getStartLineShift(event, change)
      }))
    );

    this.revisions = new Set(this.lines.map(line => line.revision));
    this.fileBlameRendered = new WeakMap();
    if (editors.length) {
      for (const editor of editors) {
        this.renderGutter(editor);
      }
      void this.select(editors[0]);
      for (const editor of editors) {
        this.scheduleFileBlameRender(editor);
      }
    }
  }

  private scheduleFileBlameRender(editor: TextEditor): void {
    if (this.disposed || !this.fileBlameEnabled) return;

    this.cancelFileBlameTimer(editor);
    const timer = setTimeout(() => {
      this.fileBlameTimers.delete(editor);
      if (!this.disposed && !editor.document.isClosed) {
        this.renderFileBlame(editor);
      }
    }, 250);
    this.fileBlameTimers.set(editor, timer);
  }

  private cancelFileBlameTimer(editor: TextEditor): void {
    const timer = this.fileBlameTimers.get(editor);
    if (timer) {
      clearTimeout(timer);
      this.fileBlameTimers.delete(editor);
    }
  }

  private cancelFileBlameTimers(): void {
    for (const timer of this.fileBlameTimers.values()) clearTimeout(timer);
    this.fileBlameTimers.clear();
  }

  private getStartLineShift(
    event: TextDocumentChangeEvent,
    change: TextDocumentChangeEvent["contentChanges"][number]
  ): number | undefined {
    if (event.contentChanges.length !== 1 || !change.range.isEmpty) {
      return undefined;
    }

    const insertedLineCount = (change.text.match(/\n/g) ?? []).length;
    if (insertedLineCount === 0) {
      return undefined;
    }

    // A newline-terminated insertion at column zero adds complete lines before
    // the original line, so its old attribution survives but moves down.
    if (change.range.start.character === 0 && /\r?\n$/.test(change.text)) {
      return insertedLineCount;
    }

    // An insertion beginning with a newline at EOL leaves the original line
    // text untouched (including auto-indent payloads such as "\n    ").
    if (
      change.range.start.character > 0 &&
      /^\r?\n/.test(change.text) &&
      event.document.lineAt(change.range.start.line).text.length ===
        change.range.start.character
    ) {
      return 0;
    }

    return undefined;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.cancelFileBlameTimers();
    this.cancelSelection();
    this.decorations.dispose();
  }

  private cancelSelection(): void {
    this.selectionGeneration++;
    this.pendingLog?.controller.abort();
    this.pendingLog = undefined;
  }
}
