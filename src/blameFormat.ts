import { BlameAuthorColorMap } from "./blameAuthorColors";
import { SvnBlameLine } from "./parser/blameParser";

/** Width of the left-side file blame column, in editor character units. */
export const FILE_BLAME_COLUMN_WIDTH = "26ch";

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

/** Author names are truncated and padded to this width for alignment. */
export const FILE_BLAME_AUTHOR_MAX = 15;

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

function truncate(value: string, max: number): string {
  return value.length <= max
    ? value
    : `${value.slice(0, Math.max(0, max - 1))}…`;
}

export function fileBlameText(line: SvnBlameLine): string {
  const author = (
    line.author ? truncate(line.author, FILE_BLAME_AUTHOR_MAX) : "unknown"
  ).padEnd(FILE_BLAME_AUTHOR_MAX, FILE_BLAME_PLACEHOLDER);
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
  authorColors?: BlameAuthorColorMap
): FileBlameEntry[] {
  const merged = mergeFileBlameRanges(ranges);
  if (merged.length === 1) {
    return buildFileBlameRangeEntries(
      lines,
      merged[0].from,
      merged[0].to,
      authorColors
    );
  }

  const entries: FileBlameEntry[] = [];
  for (const range of merged) {
    for (const entry of buildFileBlameRangeEntries(
      lines,
      range.from,
      range.to,
      authorColors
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
