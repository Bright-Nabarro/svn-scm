import { SvnBlameLine } from "./parser/blameParser";

export const BLAME_AUTHOR_PALETTE = [
  "#7AB8FF",
  "#FFC078",
  "#5FD6C4",
  "#FF8FA3",
  "#B79CFF",
  "#D6A77A",
  "#FF9EC4",
  "#B8B8B8",
  "#FFD966",
  "#7ED9A5"
] as const;

export type BlameAuthorColorMap = ReadonlyMap<string, string>;

export function addBlameAuthorColor(
  colors: Map<string, string>,
  author: string | undefined
): void {
  if (!author || colors.has(author)) {
    return;
  }
  colors.set(
    author,
    BLAME_AUTHOR_PALETTE[colors.size % BLAME_AUTHOR_PALETTE.length]
  );
}

export function buildBlameAuthorColors(
  lines: readonly SvnBlameLine[]
): Map<string, string> {
  const colors = new Map<string, string>();

  for (const line of lines) {
    addBlameAuthorColor(colors, line.author);
  }

  return colors;
}
