import {
  Disposable,
  MarkdownString,
  Range,
  TextEditor,
  TextEditorDecorationType,
  ThemeColor,
  Uri,
  window,
  workspace
} from "vscode";
import {
  buildFileBlameRangeEntries,
  fileBlameViewportRange,
  FILE_BLAME_COLUMN_WIDTH,
  revisionLabel
} from "./blameFormat";
import { SvnBlameLine } from "./parser/blameParser";

const VIEWPORT_BUFFER = 200;

function iconForRevision(revision: string): Uri {
  let hash = 0;
  for (const char of revision) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  const hue = hash % 360;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><circle cx="5" cy="5" r="4" fill="hsl(${hue} 60% 55%)"/></svg>`;
  return Uri.parse(`data:image/svg+xml,${encodeURIComponent(svg)}`);
}

function formatDate(value?: string): string {
  if (!value) return "";
  const date = new Date(value);
  return Number.isNaN(date.valueOf()) ? value : date.toLocaleString();
}

function hoverText(line: SvnBlameLine, log?: string): string {
  const parts = [`r${line.revision}`];
  if (line.author) parts.push(line.author);
  if (line.date) parts.push(formatDate(line.date));

  let text = parts.join(" · ");
  if (log) text += `\n\n${log}`;
  return text;
}

export function fileBlameHoverMarkdown(
  line: SvnBlameLine,
  log?: string
): MarkdownString {
  const md = new MarkdownString();
  md.appendMarkdown("**");
  md.appendText(line.author ?? "unknown");
  md.appendMarkdown("**");
  if (line.date) {
    md.appendMarkdown(" · ");
    md.appendText(formatDate(line.date));
  }
  md.appendMarkdown(" · `" + revisionLabel(line.revision) + "`");
  if (log) {
    md.appendMarkdown("\n\n");
    md.appendText(log);
  }
  return md;
}

export class BlameDecorations implements Disposable {
  private readonly gutter = new Map<string, TextEditorDecorationType>();
  private activeGutterRevisions = new WeakMap<TextEditor, Set<string>>();
  private active?: TextEditorDecorationType;
  private fileBlameLeader?: TextEditorDecorationType;
  private fileBlameCompact?: TextEditorDecorationType;

  public renderGutter(
    editor: TextEditor,
    lines: readonly SvnBlameLine[],
    logs: ReadonlyMap<string, string>
  ): void {
    const showGutter = workspace
      .getConfiguration("svn", editor.document.uri)
      .get<boolean>("blame.gutter", true);
    if (!showGutter) {
      this.clearGutterDecorations(editor);
      return;
    }

    const visible = lines.filter(line => {
      const zeroBased = line.line - 1;
      return (
        editor.visibleRanges.length === 0 ||
        editor.visibleRanges.some(
          range =>
            zeroBased >= Math.max(0, range.start.line - VIEWPORT_BUFFER) &&
            zeroBased <= range.end.line + VIEWPORT_BUFFER
        )
      );
    });

    const byRevision = new Map<string, SvnBlameLine[]>();
    for (const line of visible) {
      const entries = byRevision.get(line.revision) ?? [];
      entries.push(line);
      byRevision.set(line.revision, entries);
    }

    for (const [revision, revisionLines] of byRevision) {
      let decoration = this.gutter.get(revision);
      if (!decoration) {
        decoration = window.createTextEditorDecorationType({
          gutterIconPath: iconForRevision(revision),
          gutterIconSize: "contain"
        });
        this.gutter.set(revision, decoration);
      }
      editor.setDecorations(
        decoration,
        revisionLines.map(line => ({
          range: new Range(line.line - 1, 0, line.line - 1, 0),
          hoverMessage: hoverText(line, logs.get(revision))
        }))
      );
    }

    const active = this.activeGutterRevisions.get(editor);
    if (active) {
      for (const revision of active) {
        if (byRevision.has(revision)) continue;
        const decoration = this.gutter.get(revision);
        if (decoration) editor.setDecorations(decoration, []);
      }
    }
    this.activeGutterRevisions.set(editor, new Set(byRevision.keys()));
  }

  private clearGutterDecorations(editor: TextEditor): void {
    const active = this.activeGutterRevisions.get(editor);
    if (active) {
      for (const revision of active) {
        const decoration = this.gutter.get(revision);
        if (decoration) editor.setDecorations(decoration, []);
      }
    }
    this.activeGutterRevisions.delete(editor);
  }

  public renderFileBlame(
    editor: TextEditor,
    lines: readonly SvnBlameLine[],
    renderAll: boolean
  ): void {
    const viewport = renderAll
      ? undefined
      : fileBlameViewportRange(editor.visibleRanges, editor.document.lineCount);
    if (!renderAll && !viewport) {
      return;
    }
    const entries = buildFileBlameRangeEntries(
      lines,
      viewport ? viewport.from : 0,
      viewport ? viewport.to : editor.document.lineCount - 1
    );

    this.ensureFileBlameTypes();

    const leaderOptions = new Map<
      string,
      { before: { contentText: string } }
    >();
    const leaders: Array<{
      range: Range;
      renderOptions: { before: { contentText: string } };
    }> = [];
    const followers: Range[] = [];

    for (const entry of entries) {
      const range = new Range(entry.line - 1, 0, entry.line - 1, 0);
      if (!entry.leader) {
        followers.push(range);
        continue;
      }

      let renderOptions = leaderOptions.get(entry.text);
      if (!renderOptions) {
        renderOptions = { before: { contentText: entry.text } };
        leaderOptions.set(entry.text, renderOptions);
      }
      leaders.push({ range, renderOptions });
    }

    editor.setDecorations(this.fileBlameLeader!, leaders);
    editor.setDecorations(this.fileBlameCompact!, followers);
  }

  private ensureFileBlameTypes(): void {
    if (this.fileBlameLeader) {
      return;
    }

    const before = {
      width: FILE_BLAME_COLUMN_WIDTH,
      margin: "0 1em 0 0",
      color: new ThemeColor("editorCodeLens.foreground")
    };
    this.fileBlameLeader = window.createTextEditorDecorationType({
      before: { ...before }
    });
    this.fileBlameCompact = window.createTextEditorDecorationType({
      before: { ...before, contentText: " " }
    });
  }

  public clearFileBlame(): void {
    this.fileBlameLeader?.dispose();
    this.fileBlameCompact?.dispose();
    this.fileBlameLeader = undefined;
    this.fileBlameCompact = undefined;
  }

  public renderActive(
    editor: TextEditor,
    line: SvnBlameLine,
    log?: string
  ): void {
    this.clearActive();

    const zeroBased = line.line - 1;
    if (zeroBased < 0 || zeroBased >= editor.document.lineCount) return;

    this.active = window.createTextEditorDecorationType({
      after: {
        contentText: `  r${line.revision}${line.author ? ` · ${line.author}` : ""}`,
        color: new ThemeColor("editorCodeLens.foreground"),
        margin: "0 0 0 2em"
      }
    });

    const end = editor.document.lineAt(zeroBased).range.end;
    editor.setDecorations(this.active, [
      {
        range: new Range(end, end),
        hoverMessage: hoverText(line, log)
      }
    ]);
  }

  public clearActive(): void {
    this.active?.dispose();
    this.active = undefined;
  }

  public dispose(): void {
    this.clearActive();
    this.clearGutter();
    this.clearFileBlame();
  }

  private clearGutter(): void {
    for (const decoration of this.gutter.values()) decoration.dispose();
    this.gutter.clear();
    this.activeGutterRevisions = new WeakMap();
  }
}
