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

export interface FileBlameLineRangeLike {
  start: { line: number };
  end: { line: number };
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

export function isBlameLogRevision(revision: string): boolean {
  return /^\d+$/.test(revision);
}

export function normalizeBlameCommitMessage(log?: string): string | undefined {
  if (!log) {
    return undefined;
  }
  const normalized = log.replace(/\r\n?/g, "\n").trim();
  return normalized.length > 0 ? normalized : undefined;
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

export function mergeFileBlameRanges(
  ranges: readonly FileBlameViewportRange[]
): FileBlameViewportRange[] {
  const valid = ranges
    .filter(range => range.to >= range.from)
    .sort((left, right) => left.from - right.from || left.to - right.to);
  if (!valid.length) {
    return [];
  }

  const merged: FileBlameViewportRange[] = [
    { from: valid[0].from, to: valid[0].to }
  ];
  for (let index = 1; index < valid.length; index++) {
    const current = valid[index];
    const previous = merged[merged.length - 1];
    if (current.from <= previous.to + 1) {
      previous.to = Math.max(previous.to, current.to);
    } else {
      merged.push({ from: current.from, to: current.to });
    }
  }

  return merged;
}

/**
 * Builds entries across one or more disjoint inclusive zero-based ranges.
 * Consecutive same-revision compaction resets at each disjoint range boundary
 * so the first visible line after a folded gap always displays its label.
 */
export function buildFileBlameEntriesForRanges(
  lines: readonly SvnBlameLine[],
  ranges: readonly FileBlameViewportRange[],
  authorColors?: BlameAuthorColorMap,
  options?: string | FileBlameFormatOptions
): FileBlameEntry[] {
  const merged = mergeFileBlameRanges(ranges);
  if (merged.length === 1) {
    return buildFileBlameRangeEntries(
      lines,
      merged[0].from,
      merged[0].to,
      authorColors,
      options
    );
  }

  const entries: FileBlameEntry[] = [];
  for (const range of merged) {
    for (const entry of buildFileBlameRangeEntries(
      lines,
      range.from,
      range.to,
      authorColors,
      options
    )) {
      entries.push(entry);
    }
  }
  return entries;
}

export function fileBlameVisibleRanges(
  visibleRanges: readonly FileBlameLineRangeLike[],
  lineCount?: number
): FileBlameViewportRange[] {
  if (!visibleRanges.length || (lineCount !== undefined && lineCount <= 0)) {
    return [];
  }

  const normalized: FileBlameViewportRange[] = [];
  for (const range of visibleRanges) {
    const from = Math.max(0, range.start.line);
    const to =
      lineCount === undefined
        ? range.end.line
        : Math.min(lineCount - 1, range.end.line);
    if (to >= from) {
      normalized.push({ from, to });
    }
  }

  return mergeFileBlameRanges(normalized);
}

export function shouldUseFileBlameViewport(
  lineCount: number,
  uniqueRevisionCount: number
): boolean {
  return (
    lineCount > FILE_BLAME_FULL_RENDER_LINE_LIMIT ||
    uniqueRevisionCount > FILE_BLAME_FULL_RENDER_REVISION_LIMIT
  );
}

export function shouldRefreshFileBlameViewport(
  visibleRanges: readonly FileBlameViewportRange[],
  renderedRanges: readonly FileBlameViewportRange[],
  margin = FILE_BLAME_VIEWPORT_MARGIN,
  lineCount?: number
): boolean {
  const visible = mergeFileBlameRanges(visibleRanges);
  if (!visible.length) {
    return false;
  }

  const rendered = mergeFileBlameRanges(renderedRanges);
  if (!rendered.length) {
    return true;
  }

  let renderedIndex = 0;
  let firstCovering: FileBlameViewportRange | undefined;
  let lastCovering: FileBlameViewportRange | undefined;

  for (const range of visible) {
    while (
      renderedIndex < rendered.length &&
      rendered[renderedIndex].to < range.from
    ) {
      renderedIndex++;
    }
    const candidate = rendered[renderedIndex];
    if (!candidate || candidate.from > range.from || candidate.to < range.to) {
      return true;
    }
    if (!firstCovering) {
      firstCovering = candidate;
    }
    lastCovering = candidate;
  }

  const firstVisible = visible[0];
  const lastVisible = visible[visible.length - 1];
  const canRefreshTop = firstCovering!.from > 0;
  const canRefreshBottom =
    lineCount === undefined || lastCovering!.to < lineCount - 1;
  return (
    (canRefreshTop && firstVisible.from < firstCovering!.from + margin) ||
    (canRefreshBottom && lastVisible.to > lastCovering!.to - margin)
  );
}

export function fileBlameViewportRanges(
  visibleRanges: readonly FileBlameLineRangeLike[],
  lineCount: number
): FileBlameViewportRange[] {
  const visible = fileBlameVisibleRanges(visibleRanges, lineCount);
  if (!visible.length) {
    return [];
  }

  const visibleLineCount = visible.reduce(
    (total, range) => total + (range.to - range.from + 1),
    0
  );
  const padding = Math.max(visibleLineCount, FILE_BLAME_VIEWPORT_BUFFER);

  const result = visible.map(range => ({ from: range.from, to: range.to }));
  result[0].from = Math.max(0, result[0].from - padding);
  result[result.length - 1].to = Math.min(
    lineCount - 1,
    result[result.length - 1].to + padding
  );

  return result;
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
