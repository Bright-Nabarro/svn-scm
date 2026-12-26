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
import { BlameAuthorColorMap } from "./blameAuthorColors";
import {
  buildFileBlameEntriesForRanges,
  fileBlameViewportRanges,
  FileBlameViewportRange,
  FILE_BLAME_COLUMN_WIDTH,
  mergeFileBlameRanges,
  normalizeBlameCommitMessage,
  revisionLabel,
  sliceFileBlameLines
} from "./blameFormat";
import { SvnBlameLine } from "./parser/blameParser";

const VIEWPORT_BUFFER = 200;
export const FILE_BLAME_AUTHOR_BAR_WIDTH_PX = 2;
export const FILE_BLAME_AUTHOR_BAR_OPACITY = 0.6;
export const FILE_BLAME_AUTHOR_BACKGROUND_OPACITY = 0.2;

function colorChannels(color: string): [number, number, number] | undefined {
  const match = /^#([0-9a-f]{6})$/i.exec(color);
  if (!match) {
    return undefined;
  }
  const value = parseInt(match[1], 16);
  return [(value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff];
}

function colorWithAlpha(color: string, opacity: number): string | undefined {
  const channels = colorChannels(color);
  if (!channels) {
    return undefined;
  }
  return `rgba(${channels.join(", ")}, ${opacity})`;
}

function gutterIconForColor(color: string): Uri | undefined {
  const channels = colorChannels(color);
  if (!channels) {
    return undefined;
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 18 18"><rect fill="rgb(${channels.join(
    ","
  )})" fill-opacity="${FILE_BLAME_AUTHOR_BAR_OPACITY}" x="8" y="0" width="${FILE_BLAME_AUTHOR_BAR_WIDTH_PX}" height="18"/></svg>`;
  return Uri.parse(`data:image/svg+xml,${encodeURIComponent(svg)}`);
}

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

export function blameHoverMarkdown(
  line: SvnBlameLine,
  log?: string
): MarkdownString {
  const md = new MarkdownString();
  const parts = [revisionLabel(line.revision)];
  if (line.author) parts.push(line.author);
  if (line.date) parts.push(formatDate(line.date));

  md.appendText(parts.join(" · "));
  const message = normalizeBlameCommitMessage(log);
  if (message) {
    md.appendMarkdown("\n\n");
    md.appendText(message);
  }
  return md;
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
  const message = normalizeBlameCommitMessage(log);
  if (message) {
    md.appendMarkdown("\n\n");
    md.appendText(message);
  }
  return md;
}

export class BlameDecorations implements Disposable {
  private readonly gutter = new Map<string, TextEditorDecorationType>();
  private activeGutterRevisions = new WeakMap<TextEditor, Set<string>>();
  private readonly authorGutter = new Map<string, TextEditorDecorationType>();
  private activeAuthorGutterColors = new WeakMap<TextEditor, Set<string>>();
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
          hoverMessage: blameHoverMarkdown(line, logs.get(revision))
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
    renderAll: boolean,
    authorColors?: BlameAuthorColorMap,
    renderColumn = true,
    viewportRanges?: readonly FileBlameViewportRange[]
  ): void {
    const resolvedViewport = renderAll
      ? undefined
      : (viewportRanges ??
        fileBlameViewportRanges(
          editor.visibleRanges,
          editor.document.lineCount
        ));
    if (!renderAll && resolvedViewport!.length === 0) {
      return;
    }
    if (!renderColumn) {
      this.clearFileBlameColumn();
      this.renderAuthorColorGutter(
        editor,
        lines,
        authorColors,
        resolvedViewport
      );
      return;
    }
    const targetRanges =
      resolvedViewport ??
      (editor.document.lineCount > 0
        ? [{ from: 0, to: editor.document.lineCount - 1 }]
        : []);
    const entries = buildFileBlameEntriesForRanges(
      lines,
      targetRanges,
      authorColors
    );

    this.ensureFileBlameTypes();

    const leaderOptions = new Map<
      string,
      { before: { contentText: string; backgroundColor: string } }
    >();
    const followerOptions = new Map<
      string,
      { before: { backgroundColor: string } }
    >();
    const leaders: Array<{
      range: Range;
      renderOptions: {
        before: { contentText: string; backgroundColor: string };
      };
    }> = [];
    const followers: Array<{
      range: Range;
      renderOptions: { before: { backgroundColor: string } };
    }> = [];

    for (const entry of entries) {
      const range = new Range(entry.line - 1, 0, entry.line - 1, 0);
      const backgroundColor = entry.authorColor
        ? (colorWithAlpha(
            entry.authorColor,
            FILE_BLAME_AUTHOR_BACKGROUND_OPACITY
          ) ?? "transparent")
        : "transparent";
      if (!entry.leader) {
        let renderOptions = followerOptions.get(backgroundColor);
        if (!renderOptions) {
          renderOptions = { before: { backgroundColor } };
          followerOptions.set(backgroundColor, renderOptions);
        }
        followers.push({ range, renderOptions });
        continue;
      }

      const optionKey = `${entry.text}\u0000${backgroundColor}`;
      let renderOptions = leaderOptions.get(optionKey);
      if (!renderOptions) {
        renderOptions = {
          before: { contentText: entry.text, backgroundColor }
        };
        leaderOptions.set(optionKey, renderOptions);
      }
      leaders.push({ range, renderOptions });
    }

    editor.setDecorations(this.fileBlameLeader!, leaders);
    editor.setDecorations(this.fileBlameCompact!, followers);
    this.renderAuthorColorGutter(editor, lines, authorColors, resolvedViewport);
  }

  public renderAuthorColorGutter(
    editor: TextEditor,
    lines: readonly SvnBlameLine[],
    authorColors?: BlameAuthorColorMap,
    ranges?: FileBlameViewportRange | readonly FileBlameViewportRange[]
  ): void {
    if (editor.document.isClosed) return;

    const byColor = new Map<string, number[]>();
    if (authorColors?.size) {
      const collect = (slice: readonly SvnBlameLine[]) => {
        for (const line of slice) {
          const color = line.author ? authorColors.get(line.author) : undefined;
          if (!color) continue;
          const colorLines = byColor.get(color) ?? [];
          colorLines.push(line.line);
          byColor.set(color, colorLines);
        }
      };

      if (ranges === undefined) {
        collect(lines);
      } else {
        const targetRanges = Array.isArray(ranges)
          ? mergeFileBlameRanges(ranges)
          : [ranges as FileBlameViewportRange];
        for (const range of targetRanges) {
          collect(sliceFileBlameLines(lines, range.from, range.to));
        }
      }
    }

    for (const [color, lines] of byColor) {
      let decoration = this.authorGutter.get(color);
      if (!decoration) {
        const icon = gutterIconForColor(color);
        if (!icon) continue;
        decoration = window.createTextEditorDecorationType({
          gutterIconPath: icon,
          gutterIconSize: "contain"
        });
        this.authorGutter.set(color, decoration);
      }
      editor.setDecorations(
        decoration,
        lines.map(line => new Range(line - 1, 0, line - 1, 0))
      );
    }

    const active = this.activeAuthorGutterColors.get(editor);
    if (active) {
      for (const color of active) {
        if (byColor.has(color)) continue;
        const decoration = this.authorGutter.get(color);
        if (decoration) editor.setDecorations(decoration, []);
      }
    }
    this.activeAuthorGutterColors.set(editor, new Set(byColor.keys()));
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

  public clearFileBlameColumn(): void {
    this.fileBlameLeader?.dispose();
    this.fileBlameCompact?.dispose();
    this.fileBlameLeader = undefined;
    this.fileBlameCompact = undefined;
  }

  public clearFileBlame(): void {
    this.clearFileBlameColumn();
  }

  public clearAuthorGutter(): void {
    for (const decoration of this.authorGutter.values()) decoration.dispose();
    this.authorGutter.clear();
    this.activeAuthorGutterColors = new WeakMap();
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
        hoverMessage: blameHoverMarkdown(line, log)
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
    this.clearAuthorGutter();
  }

  public clearGutter(): void {
    for (const decoration of this.gutter.values()) decoration.dispose();
    this.gutter.clear();
    this.activeGutterRevisions = new WeakMap();
  }
}
