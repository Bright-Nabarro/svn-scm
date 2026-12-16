import { BlameAuthorColorMap } from "./blameAuthorColors";
import { SvnBlameLine } from "./parser/blameParser";

/** Width of the left-side file blame column, in editor character units. */
export const FILE_BLAME_COLUMN_WIDTH = "48ch";

/** Files at or below this line count are rendered in full. */
export const FILE_BLAME_FULL_RENDER_LINE_LIMIT = 10000;

/** Files at or below this unique revision count are rendered in full. */
export const FILE_BLAME_FULL_RENDER_REVISION_LIMIT = 2000;

/** Minimum lines kept above and below the visible range for large files. */
export const FILE_BLAME_VIEWPORT_BUFFER = 500;

/** Margin before a viewport render is refreshed while scrolling. */
export const FILE_BLAME_VIEWPORT_MARGIN = 150;

export interface FileBlameViewportRange {
  /** Zero-based, inclusive. */
  from: number;
  /** Zero-based, inclusive. */
  to: number;
}

/** Author names are truncated and padded to this width for alignment. */
export const FILE_BLAME_AUTHOR_MAX = 24;

const FILE_BLAME_MISSING_DATE = "----------";
const FILE_BLAME_PLACEHOLDER = "\u00a0";

export interface FileBlameEntry {
  line: number;
  text: string;
  /** True for the first line of a consecutive revision block. */
  leader: boolean;
  authorColor?: string;
}

export function revisionLabel(revision: string): string {
  return revision === "-" ? "local" : `r${revision}`;
}

function truncate(value: string, max: number): string {
  return value.length <= max
    ? value
    : `${value.slice(0, Math.max(0, max - 1))}…`;
}

export function formatBlameDate(value?: string): string {
  if (!value) {
    return "";
  }

  const date = new Date(value);
  if (Number.isNaN(date.valueOf())) {
    return "";
  }

  const year = String(date.getUTCFullYear()).padStart(4, "0");
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");
  return `${year}/${month}/${day}`;
}

export function fileBlameText(line: SvnBlameLine): string {
  const author = (
    line.author ? truncate(line.author, FILE_BLAME_AUTHOR_MAX) : "unknown"
  ).padEnd(FILE_BLAME_AUTHOR_MAX, FILE_BLAME_PLACEHOLDER);
  const date = formatBlameDate(line.date) || FILE_BLAME_MISSING_DATE;
  const revision = revisionLabel(line.revision);

  return `${author} · ${date} · ${revision}`;
}

/**
 * Consecutive lines from the same revision share one label so a long block
 * does not repeat the same text on every row.
 */
export function buildFileBlameEntries(
  lines: readonly SvnBlameLine[],
  compact = true,
  authorColors?: BlameAuthorColorMap
): FileBlameEntry[] {
  const entries: FileBlameEntry[] = [];
  let previousRevision: string | undefined;

  for (const line of lines) {
    const text =
      compact && previousRevision === line.revision
        ? FILE_BLAME_PLACEHOLDER
        : fileBlameText(line);
    const entry: FileBlameEntry = {
      line: line.line,
      text,
      leader: !(compact && previousRevision === line.revision)
    };
    const authorColor = line.author
      ? authorColors?.get(line.author)
      : undefined;
    if (authorColor !== undefined) {
      entry.authorColor = authorColor;
    }
    entries.push(entry);
    previousRevision = line.revision;
  }

  return entries;
}

/**
 * Builds entries for every line in the inclusive zero-based range. Lines
 * without blame attribution, such as edited or newly inserted lines, keep a
 * blank placeholder so the rendered code does not shift left.
 */
export function buildFileBlameRangeEntries(
  lines: readonly SvnBlameLine[],
  from: number,
  to: number,
  authorColors?: BlameAuthorColorMap
): FileBlameEntry[] {
  if (to < from) {
    return [];
  }

  const attributed = sliceFileBlameLines(lines, from, to);
  const entries: FileBlameEntry[] = [];
  let previousRevision: string | undefined;
  let index = 0;

  for (let zeroBased = from; zeroBased <= to; zeroBased++) {
    const blame =
      index < attributed.length && attributed[index].line - 1 === zeroBased
        ? attributed[index++]
        : undefined;

    if (!blame) {
      entries.push({
        line: zeroBased + 1,
        text: FILE_BLAME_PLACEHOLDER,
        leader: false
      });
      previousRevision = undefined;
      continue;
    }

    const leader = previousRevision !== blame.revision;
    const entry: FileBlameEntry = {
      line: zeroBased + 1,
      text: leader ? fileBlameText(blame) : FILE_BLAME_PLACEHOLDER,
      leader
    };
    const authorColor = blame.author
      ? authorColors?.get(blame.author)
      : undefined;
    if (authorColor !== undefined) {
      entry.authorColor = authorColor;
    }
    entries.push(entry);
    previousRevision = blame.revision;
  }

  return entries;
}

export function fileBlameVisibleRange(
  visibleRanges: readonly {
    start: { line: number };
    end: { line: number };
  }[]
): FileBlameViewportRange | undefined {
  if (!visibleRanges.length) {
    return undefined;
  }

  return {
    from: Math.min(...visibleRanges.map(range => range.start.line)),
    to: Math.max(...visibleRanges.map(range => range.end.line))
  };
}

export function shouldUseFileBlameViewport(
  lineCount: number,
  uniqueRevisionCount: number
): boolean {
  return (
    lineCount > FILE_BLAME_FULL_RENDER_LINE_LIMIT &&
    uniqueRevisionCount > FILE_BLAME_FULL_RENDER_REVISION_LIMIT
  );
}

export function shouldRefreshFileBlameViewport(
  visibleFrom: number,
  visibleTo: number,
  renderedFrom: number,
  renderedTo: number,
  margin = FILE_BLAME_VIEWPORT_MARGIN,
  lineCount?: number
): boolean {
  const canRefreshTop = renderedFrom > 0;
  const canRefreshBottom =
    lineCount === undefined || renderedTo < lineCount - 1;
  return (
    (canRefreshTop && visibleFrom < renderedFrom + margin) ||
    (canRefreshBottom && visibleTo > renderedTo - margin)
  );
}

export function fileBlameViewportRange(
  visibleRanges: readonly {
    start: { line: number };
    end: { line: number };
  }[],
  lineCount: number
): FileBlameViewportRange | undefined {
  const visible = fileBlameVisibleRange(visibleRanges);
  if (!visible || lineCount <= 0) {
    return undefined;
  }

  const padding = Math.max(
    visible.to - visible.from,
    FILE_BLAME_VIEWPORT_BUFFER
  );

  return {
    from: Math.max(0, visible.from - padding),
    to: Math.min(lineCount - 1, visible.to + padding)
  };
}

/**
 * `lines` is sorted ascending by `line`, as produced by parseBlameXml and
 * preserved by shiftBlameLines. Both bounds are zero-based and inclusive.
 */
export function sliceFileBlameLines(
  lines: readonly SvnBlameLine[],
  from: number,
  to: number
): readonly SvnBlameLine[] {
  if (to < from) {
    return [];
  }

  let low = 0;
  let high = lines.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (lines[mid].line - 1 < from) {
      low = mid + 1;
    } else {
      high = mid;
    }
  }
  const first = low;

  high = lines.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (lines[mid].line - 1 <= to) {
      low = mid + 1;
    } else {
      high = mid;
    }
  }

  return lines.slice(first, low);
}
