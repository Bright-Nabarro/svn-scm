/** Runtime guards also protect settings written outside VS Code's schema UI. */
export function boundedInteger(
  value: unknown,
  fallback: number,
  min: number,
  max: number
): number {
  return typeof value === "number" &&
    Number.isInteger(value) &&
    value >= min &&
    value <= max
    ? value
    : fallback;
}

export function remoteIntervalSeconds(value: unknown): number {
  // Node timers overflow beyond a signed 32-bit millisecond delay.
  return boundedInteger(value, 0, 0, 2147483);
}

export function logLimit(value: unknown): number {
  return boundedInteger(value, 50, 1, 1000);
}

export const DEFAULT_BLAME_AUTHOR_SEPARATOR = "@";
export const DEFAULT_BLAME_COLUMN_WIDTH = 26;
export const MIN_BLAME_COLUMN_WIDTH = 12;
export const MAX_BLAME_COLUMN_WIDTH = 80;
export const DEFAULT_BLAME_AUTHOR_BACKGROUND_OPACITY = 0.2;

export type BlameIgnoreWhitespace = "all" | "eol" | "none";

export function blameAuthorSeparator(value: unknown): string {
  return typeof value === "string" ? value : DEFAULT_BLAME_AUTHOR_SEPARATOR;
}

export function blameColumnWidth(value: unknown): number {
  return boundedInteger(
    value,
    DEFAULT_BLAME_COLUMN_WIDTH,
    MIN_BLAME_COLUMN_WIDTH,
    MAX_BLAME_COLUMN_WIDTH
  );
}

export function blameCompactConsecutiveLines(value: unknown): boolean {
  return typeof value === "boolean" ? value : false;
}

export function blameInline(value: unknown): boolean {
  return typeof value === "boolean" ? value : true;
}

export function blameAuthorBackgroundOpacity(value: unknown): number {
  return typeof value === "number" &&
    Number.isFinite(value) &&
    value >= 0 &&
    value <= 1
    ? value
    : DEFAULT_BLAME_AUTHOR_BACKGROUND_OPACITY;
}

export function blameAuthorPalette(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const valid = value.filter(
    (item): item is string =>
      typeof item === "string" && /^#[0-9a-f]{6}$/i.test(item.trim())
  );
  return valid.length > 0 ? valid.map(item => item.trim()) : undefined;
}

export function blameIgnoreWhitespace(value: unknown): BlameIgnoreWhitespace {
  return value === "all" || value === "eol" || value === "none" ? value : "all";
}

export function blameWhitespaceArgs(mode: BlameIgnoreWhitespace): string[] {
  switch (mode) {
    case "all":
      return ["-x", "-w --ignore-eol-style"];
    case "eol":
      return ["-x", "--ignore-eol-style"];
    case "none":
      return [];
  }
}

export function matchLayout(
  folder: string,
  layout: unknown,
  capture: unknown
): { name: string; path: string } | undefined {
  if (
    typeof layout !== "string" ||
    !layout ||
    !Number.isInteger(capture) ||
    typeof capture !== "number" ||
    capture < 1 ||
    capture > 100
  )
    return undefined;
  try {
    const matches = folder.match(new RegExp(`(^|/)(${layout})$`));
    if (matches?.[2] && matches[capture + 2])
      return { name: matches[capture + 2], path: matches[2] };
  } catch {
    // An invalid configured expression disables that layout, not the workflow.
  }
  return undefined;
}
