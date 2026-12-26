import { QuickPickItem, window } from "vscode";
import {
  createAllHistoryRange,
  createPresetDateRange,
  DateRangePreset,
  IHistoryFilter,
  IHistoryRange,
  parseDateRangeInput,
  parseRevisionRangeInput,
  tokenizeKeyword
} from "./historyFilter";

export type RangeSelectionResult =
  | { readonly action: "range"; readonly range: IHistoryRange }
  | { readonly action: "reset" };

interface IRangeQuickPickItem extends QuickPickItem {
  readonly id:
    DateRangePreset | "customDate" | "customRevision" | "all" | "reset";
}

export async function promptHistoryKeyword(options: {
  currentKeyword?: string;
  rangeLabel?: string;
  loadedCount?: number;
}): Promise<string | undefined> {
  const prompt = options.rangeLabel
    ? `Filtering ${options.loadedCount ?? 0} loaded commits in "${options.rangeLabel}". Matches message, author, or revision (space-separated). Clear to remove.`
    : "No range selected yet — defaults to Last 1 Day. Matches message, author, or revision (space-separated). Clear to remove.";

  const value = await window.showInputBox({
    title: "Search SVN History",
    value: options.currentKeyword ?? "",
    placeHolder: "Keywords (e.g. alice login, fix auth, 18500 or r18500)",
    prompt
  });

  if (value === undefined) {
    return undefined;
  }
  return value.trim();
}

export async function promptHistoryRange(options: {
  currentRange?: IHistoryRange;
  title?: string;
}): Promise<RangeSelectionResult | undefined> {
  const items: IRangeQuickPickItem[] = [
    {
      id: "last1d",
      label: "$(clock) Last 1 Day",
      description: "Past 24 hours (inclusive)"
    },
    {
      id: "today",
      label: "$(calendar) Today",
      description: "Today 00:00..23:59 (inclusive)"
    },
    {
      id: "last7d",
      label: "$(calendar) Last 7 Days",
      description: "Past 7 calendar days (inclusive)"
    },
    {
      id: "last30d",
      label: "$(calendar) Last 30 Days",
      description: "Past 30 calendar days (inclusive)"
    },
    {
      id: "last90d",
      label: "$(calendar) Last 90 Days",
      description: "Past 90 calendar days (inclusive)"
    },
    {
      id: "thisYear",
      label: "$(calendar) This Year",
      description: "From Jan 1 to today (inclusive)"
    },
    {
      id: "customDate",
      label: "$(edit) Custom Date Range (Inclusive)...",
      description: "YYYY-MM-DD, YYYY-MM, or YYYY-MM-DD..YYYY-MM-DD"
    },
    {
      id: "customRevision",
      label: "$(git-commit) Custom Revision Range (Inclusive)...",
      description: "e.g. 18000..18500, 18500:18000, or 18500"
    },
    {
      id: "all",
      label: "$(cloud-download) Load All History (Show All)",
      description: "Load all commits down to r1 (cancellable)"
    }
  ];

  if (options.currentRange) {
    items.push({
      id: "reset",
      label: "$(discard) Reset to Default Paging",
      description: `Clear range (${options.currentRange.label})`
    });
  }

  const picked = await window.showQuickPick(items, {
    title: options.title ?? "Select History Range",
    placeHolder: options.currentRange
      ? `Current range: ${options.currentRange.label}`
      : "Choose a closed date/revision range or load all history"
  });

  if (!picked) {
    return undefined;
  }

  switch (picked.id) {
    case "last1d":
    case "today":
    case "last7d":
    case "last30d":
    case "last90d":
    case "thisYear":
      return { action: "range", range: createPresetDateRange(picked.id) };
    case "all":
      return { action: "range", range: createAllHistoryRange() };
    case "reset":
      return { action: "reset" };
    case "customDate": {
      const input = await window.showInputBox({
        title: "Custom Date Range (Inclusive)",
        placeHolder: "2024-05-01, 2024-05, or 2024-05-01..2024-05-31",
        prompt:
          "Enter a single date, month, or closed date interval (inclusive of both endpoints)",
        validateInput: value =>
          parseDateRangeInput(value)
            ? undefined
            : "Use YYYY-MM-DD, YYYY-MM, or YYYY-MM-DD..YYYY-MM-DD"
      });
      if (!input) {
        return undefined;
      }
      const parsed = parseDateRangeInput(input);
      return parsed ? { action: "range", range: parsed } : undefined;
    }
    case "customRevision": {
      const input = await window.showInputBox({
        title: "Custom Revision Range (Inclusive)",
        placeHolder: "18000..18500, 18500:18000, or 18500",
        prompt:
          "Enter a single revision or closed revision interval (inclusive of both endpoints)",
        validateInput: value =>
          parseRevisionRangeInput(value)
            ? undefined
            : "Use positive revision numbers such as 18500 or 18000..18500"
      });
      if (!input) {
        return undefined;
      }
      const parsed = parseRevisionRangeInput(input);
      return parsed ? { action: "range", range: parsed } : undefined;
    }
  }
}

export async function promptClearHistoryFilter(
  filter: IHistoryFilter
): Promise<"keyword" | "all" | undefined> {
  const hasKeyword = tokenizeKeyword(filter.keyword).length > 0;
  const hasRange = filter.range !== undefined;

  if (!hasKeyword && !hasRange) {
    return undefined;
  }
  if (hasKeyword && !hasRange) {
    return "keyword";
  }
  if (!hasKeyword && hasRange) {
    return "all";
  }

  const picked = await window.showQuickPick<
    QuickPickItem & { readonly id: "keyword" | "all" }
  >(
    [
      {
        id: "keyword",
        label: "$(close) Clear Keyword Only",
        description: `Keep loaded range (${filter.range?.label})`
      },
      {
        id: "all",
        label: "$(clear-all) Clear Keyword and Reset Range",
        description: "Restore default paged history"
      }
    ],
    {
      title: "Clear History Filter",
      placeHolder: "Choose what to clear"
    }
  );

  return picked?.id;
}
