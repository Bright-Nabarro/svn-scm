import { ISvnLogEntry } from "../common/types";

export type DateRangePreset =
  "last1d" | "today" | "last7d" | "last30d" | "last90d" | "thisYear";

export interface IDateRange {
  readonly kind: "date";
  readonly label: string;
  readonly startMs: number;
  readonly endMs: number;
  readonly svnFrom: string;
  readonly svnTo: string;
}

export interface IRevisionRange {
  readonly kind: "revision";
  readonly label: string;
  readonly minRevision: number;
  readonly maxRevision: number;
}

export interface IAllHistoryRange {
  readonly kind: "all";
  readonly label: string;
}

export interface IRecentDefaultRange {
  readonly kind: "recent";
  readonly label: string;
  readonly startMs: number;
  readonly endMs: number;
  readonly svnFrom: string;
  readonly svnTo: string;
  readonly minCount: number;
}

export type IHistoryRange =
  IDateRange | IRevisionRange | IAllHistoryRange | IRecentDefaultRange;

export const DEFAULT_RECENT_MIN_COMMITS = 500;

export interface IHistoryFilter {
  readonly keyword?: string;
  readonly range?: IHistoryRange;
}

export interface IHistoryFilterStats {
  readonly matched: number;
  readonly loaded: number;
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

export function formatSvnDateSpec(date: Date): string {
  const year = date.getFullYear();
  const month = pad2(date.getMonth() + 1);
  const day = pad2(date.getDate());
  const hours = pad2(date.getHours());
  const minutes = pad2(date.getMinutes());
  const seconds = pad2(date.getSeconds());

  // getTimezoneOffset() is minutes behind UTC (e.g. -480 for +08:00).
  const offsetMinutes = -date.getTimezoneOffset();
  const sign = offsetMinutes >= 0 ? "+" : "-";
  const absOffset = Math.abs(offsetMinutes);
  const offsetHours = pad2(Math.floor(absOffset / 60));
  const offsetMins = pad2(absOffset % 60);

  return `{${year}-${month}-${day}T${hours}:${minutes}:${seconds}${sign}${offsetHours}${offsetMins}}`;
}

function buildDateRange(label: string, start: Date, end: Date): IDateRange {
  const startMs = start.getTime();
  const endMs = end.getTime();
  // Add 1 second to the upper SVN bound so commits at HH:MM:SS.xxx are always included;
  // exact closed-interval filtering is enforced client-side using [startMs, endMs].
  const svnUpper = new Date(endMs + 1000);
  return {
    kind: "date",
    label,
    startMs,
    endMs,
    svnFrom: formatSvnDateSpec(svnUpper),
    svnTo: formatSvnDateSpec(start)
  };
}

function startOfDay(date: Date): Date {
  return new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate(),
    0,
    0,
    0,
    0
  );
}

function endOfDay(date: Date): Date {
  return new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate(),
    23,
    59,
    59,
    999
  );
}

export function createPresetDateRange(
  preset: DateRangePreset,
  now: Date = new Date()
): IDateRange {
  switch (preset) {
    case "last1d": {
      const end = new Date(now.getTime());
      const start = new Date(now.getTime() - 24 * 60 * 60 * 1000);
      return buildDateRange("Last 1 Day", start, end);
    }
    case "today": {
      return buildDateRange("Today", startOfDay(now), endOfDay(now));
    }
    case "last7d": {
      const start = new Date(
        now.getFullYear(),
        now.getMonth(),
        now.getDate() - 6,
        0,
        0,
        0,
        0
      );
      return buildDateRange("Last 7 Days", start, endOfDay(now));
    }
    case "last30d": {
      const start = new Date(
        now.getFullYear(),
        now.getMonth(),
        now.getDate() - 29,
        0,
        0,
        0,
        0
      );
      return buildDateRange("Last 30 Days", start, endOfDay(now));
    }
    case "last90d": {
      const start = new Date(
        now.getFullYear(),
        now.getMonth(),
        now.getDate() - 89,
        0,
        0,
        0,
        0
      );
      return buildDateRange("Last 90 Days", start, endOfDay(now));
    }
    case "thisYear": {
      const start = new Date(now.getFullYear(), 0, 1, 0, 0, 0, 0);
      return buildDateRange("This Year", start, endOfDay(now));
    }
  }
}

export function createAllHistoryRange(): IAllHistoryRange {
  return {
    kind: "all",
    label: "All History"
  };
}

export function createDefaultSearchRange(
  now: Date = new Date(),
  minCount: number = DEFAULT_RECENT_MIN_COMMITS
): IRecentDefaultRange {
  const dayRange = createPresetDateRange("last1d", now);
  return {
    kind: "recent",
    label: `Last 1 Day (min ${minCount})`,
    startMs: dayRange.startMs,
    endMs: dayRange.endMs,
    svnFrom: dayRange.svnFrom,
    svnTo: dayRange.svnTo,
    minCount
  };
}

function parseCalendarDate(
  yearStr: string,
  monthStr: string,
  dayStr: string
): Date | undefined {
  const year = Number(yearStr);
  const month = Number(monthStr);
  const day = Number(dayStr);
  if (
    !Number.isInteger(year) ||
    !Number.isInteger(month) ||
    !Number.isInteger(day) ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31
  ) {
    return undefined;
  }
  const date = new Date(year, month - 1, day, 0, 0, 0, 0);
  if (
    date.getFullYear() !== year ||
    date.getMonth() !== month - 1 ||
    date.getDate() !== day
  ) {
    return undefined;
  }
  return date;
}

function formatYmd(date: Date): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

function parseDateEndpoint(
  raw: string
): { start: Date; end: Date; label: string } | undefined {
  const trimmed = raw.trim();
  const ymd = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(trimmed);
  if (ymd) {
    const day = parseCalendarDate(ymd[1], ymd[2], ymd[3]);
    if (!day) {
      return undefined;
    }
    return {
      start: startOfDay(day),
      end: endOfDay(day),
      label: formatYmd(day)
    };
  }

  const ym = /^(\d{4})-(\d{1,2})$/.exec(trimmed);
  if (ym) {
    const year = Number(ym[1]);
    const month = Number(ym[2]);
    if (month < 1 || month > 12) {
      return undefined;
    }
    const start = new Date(year, month - 1, 1, 0, 0, 0, 0);
    const end = new Date(year, month, 0, 23, 59, 59, 999);
    return {
      start,
      end,
      label: `${year}-${pad2(month)}`
    };
  }

  return undefined;
}

export function parseDateRangeInput(input: string): IDateRange | undefined {
  const trimmed = input.trim();
  if (!trimmed) {
    return undefined;
  }

  const rangeMatch = /^([^\s.~:]+)\s*(?:\.\.|~|:|\s+)\s*([^\s.~:]+)$/.exec(
    trimmed
  );
  if (rangeMatch) {
    const left = parseDateEndpoint(rangeMatch[1]);
    const right = parseDateEndpoint(rangeMatch[2]);
    if (!left || !right) {
      return undefined;
    }
    const [first, second] =
      left.start.getTime() <= right.start.getTime()
        ? [left, right]
        : [right, left];
    const label =
      first.label === second.label
        ? first.label
        : `${first.label}..${second.label}`;
    return buildDateRange(label, first.start, second.end);
  }

  const single = parseDateEndpoint(trimmed);
  if (!single) {
    return undefined;
  }
  return buildDateRange(single.label, single.start, single.end);
}

function parseSingleRevision(raw: string): number | undefined {
  const match = /^[rR]?([1-9]\d*)$/.exec(raw.trim());
  if (!match) {
    return undefined;
  }
  const value = Number(match[1]);
  return Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

export function parseRevisionRangeInput(
  input: string
): IRevisionRange | undefined {
  const trimmed = input.trim();
  if (!trimmed) {
    return undefined;
  }

  const rangeMatch = /^([rR]?\d+)\s*(?:\.\.|:|-|~|\s+)\s*([rR]?\d+)$/.exec(
    trimmed
  );
  if (rangeMatch) {
    const left = parseSingleRevision(rangeMatch[1]);
    const right = parseSingleRevision(rangeMatch[2]);
    if (left === undefined || right === undefined) {
      return undefined;
    }
    const minRevision = Math.min(left, right);
    const maxRevision = Math.max(left, right);
    const label =
      minRevision === maxRevision
        ? `r${minRevision}`
        : `r${minRevision}..r${maxRevision}`;
    return {
      kind: "revision",
      label,
      minRevision,
      maxRevision
    };
  }

  const single = parseSingleRevision(trimmed);
  if (single === undefined) {
    return undefined;
  }
  return {
    kind: "revision",
    label: `r${single}`,
    minRevision: single,
    maxRevision: single
  };
}

export function tokenizeKeyword(keyword?: string): string[] {
  if (!keyword) {
    return [];
  }
  return keyword
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(token => token.length > 0);
}

export function isHistoryFilterActive(filter?: IHistoryFilter): boolean {
  if (!filter) {
    return false;
  }
  return (
    tokenizeKeyword(filter.keyword).length > 0 || filter.range !== undefined
  );
}

export function matchesKeyword(
  entry: ISvnLogEntry,
  tokens: readonly string[]
): boolean {
  if (tokens.length === 0) {
    return true;
  }
  const msg = (entry.msg ?? "").toLowerCase();
  const author = (entry.author ?? "").toLowerCase();
  const rev = (entry.revision ?? "").toLowerCase();
  const rRev = rev ? `r${rev}` : "";

  return tokens.every(
    token =>
      msg.includes(token) ||
      author.includes(token) ||
      rev.includes(token) ||
      rRev.includes(token)
  );
}

export function matchesRange(
  entry: ISvnLogEntry,
  range?: IHistoryRange
): boolean {
  if (!range || range.kind === "all" || range.kind === "recent") {
    return true;
  }
  if (range.kind === "revision") {
    const rev = Number.parseInt(entry.revision, 10);
    return (
      !Number.isNaN(rev) && rev >= range.minRevision && rev <= range.maxRevision
    );
  }
  const timestamp = Date.parse(entry.date);
  return (
    !Number.isNaN(timestamp) &&
    timestamp >= range.startMs &&
    timestamp <= range.endMs
  );
}

export function matchesHistoryFilter(
  entry: ISvnLogEntry,
  filter?: IHistoryFilter
): boolean {
  if (!filter) {
    return true;
  }
  if (!matchesRange(entry, filter.range)) {
    return false;
  }
  const tokens = tokenizeKeyword(filter.keyword);
  return matchesKeyword(entry, tokens);
}

export function formatHistoryFilterMessage(
  filter: IHistoryFilter | undefined,
  stats?: IHistoryFilterStats
): string | undefined {
  if (!isHistoryFilterActive(filter)) {
    return undefined;
  }
  const parts: string[] = [];
  const trimmedKeyword = filter?.keyword?.trim();
  if (trimmedKeyword) {
    parts.push(`Keyword: "${trimmedKeyword}"`);
  }
  if (filter?.range) {
    parts.push(`Range: ${filter.range.label}`);
  }
  if (stats) {
    parts.push(
      trimmedKeyword
        ? `${stats.matched} / ${stats.loaded} matched`
        : `${stats.loaded} loaded`
    );
  }
  return parts.join(" · ");
}

export function formatHistoryFilterDescription(
  filter: IHistoryFilter | undefined,
  stats?: IHistoryFilterStats
): string | undefined {
  if (!isHistoryFilterActive(filter)) {
    return undefined;
  }
  if (stats) {
    return filter?.keyword?.trim()
      ? `${stats.matched}/${stats.loaded}`
      : `${stats.loaded}`;
  }
  return "Filtered";
}
