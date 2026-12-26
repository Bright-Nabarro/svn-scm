import { BlameAuthorColorMap } from "./blameAuthorColors";
import {
  DEFAULT_BLAME_AUTHOR_SEPARATOR,
  DEFAULT_BLAME_COLUMN_WIDTH
} from "./helpers/settingValues";
import { SvnBlameLine } from "./parser/blameParser";

/** Default width of the left-side file blame column, in editor character units. */
export const FILE_BLAME_COLUMN_WIDTH = `${DEFAULT_BLAME_COLUMN_WIDTH}ch`;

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

/** Author names are truncated and padded to this width for default alignment. */
export const FILE_BLAME_AUTHOR_MAX = 15;

const FILE_BLAME_REVISION_RESERVE =
  DEFAULT_BLAME_COLUMN_WIDTH - FILE_BLAME_AUTHOR_MAX;
const FILE_BLAME_MIN_AUTHOR_MAX = 4;

const FILE_BLAME_PLACEHOLDER = "\u00a0";

export interface FileBlameFormatOptions {
  authorSeparator?: string;
  authorMax?: number;
  compactConsecutiveLines?: boolean;
}

export function fileBlameAuthorMax(columnWidth: number): number {
  return Math.max(
    FILE_BLAME_MIN_AUTHOR_MAX,
    columnWidth - FILE_BLAME_REVISION_RESERVE
  );
}

export interface FileBlameEntry {
  line: number;
  text: string;
  /** True for attributed lines showing a blame label; false for placeholders. */
  leader: boolean;
  authorColor?: string;
}

export function revisionLabel(revision: string): string {
  return revision === "-" ? "local" : `r${revision}`;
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

export function formatBlameAuthor(
  author?: string,
  separator: string = DEFAULT_BLAME_AUTHOR_SEPARATOR
): string {
  const trimmed = author?.trim();
  if (!trimmed || !separator) {
    return trimmed ?? "";
  }

  const sepIndex = trimmed.indexOf(separator);
  if (separator === "@") {
    if (
      sepIndex > 0 &&
      sepIndex < trimmed.length - 1 &&
      !/\s/.test(trimmed) &&
      trimmed.indexOf("@", sepIndex + 1) === -1
    ) {
      return trimmed.slice(0, sepIndex);
    }
    return trimmed;
  }

  if (sepIndex > 0) {
    const prefix = trimmed.slice(0, sepIndex).trim();
    if (prefix) {
      return prefix;
    }
  }

  return trimmed;
}

export function activeBlameText(
  line: SvnBlameLine,
  authorSeparator: string = DEFAULT_BLAME_AUTHOR_SEPARATOR
): string {
  const parts: string[] = [];
  const author = formatBlameAuthor(line.author, authorSeparator);
  if (author) {
    parts.push(author);
  }
  const date = formatBlameDate(line.date);
  if (date) {
    parts.push(date);
  }
  parts.push(revisionLabel(line.revision));
  return parts.join(" · ");
}

function truncate(value: string, max: number): string {
  return value.length <= max
    ? value
    : `${value.slice(0, Math.max(0, max - 1))}…`;
}

function normalizeFormatOptions(
  options?: string | FileBlameFormatOptions
): Required<FileBlameFormatOptions> {
  if (typeof options === "string") {
    return {
      authorSeparator: options,
      authorMax: FILE_BLAME_AUTHOR_MAX,
      compactConsecutiveLines: false
    };
  }
  return {
    authorSeparator: options?.authorSeparator ?? DEFAULT_BLAME_AUTHOR_SEPARATOR,
    authorMax: options?.authorMax ?? FILE_BLAME_AUTHOR_MAX,
    compactConsecutiveLines: options?.compactConsecutiveLines ?? false
  };
}

export function fileBlameText(
  line: SvnBlameLine,
  options?: string | FileBlameFormatOptions
): string {
  const { authorSeparator, authorMax } = normalizeFormatOptions(options);
  const formattedAuthor = formatBlameAuthor(line.author, authorSeparator);
  const author = (
    formattedAuthor ? truncate(formattedAuthor, authorMax) : "unknown"
  ).padEnd(authorMax, FILE_BLAME_PLACEHOLDER);
  const revision = revisionLabel(line.revision);

  return `${author} ${revision}`;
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
  authorColors?: BlameAuthorColorMap,
  options?: string | FileBlameFormatOptions
): FileBlameEntry[] {
  if (to < from) {
    return [];
  }

  const resolved = normalizeFormatOptions(options);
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

    const leader =
      !resolved.compactConsecutiveLines || previousRevision !== blame.revision;
    const entry: FileBlameEntry = {
      line: zeroBased + 1,
      text: leader ? fileBlameText(blame, resolved) : FILE_BLAME_PLACEHOLDER,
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
