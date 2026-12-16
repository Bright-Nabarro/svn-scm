import { SvnBlameLine } from "./parser/blameParser";

export const BLAME_AUTHOR_PALETTE = [
  "#3D7EFF",
  "#FF9F40",
  "#1AB394",
  "#E91E63",
  "#9C27B0",
  "#8B5A2B",
  "#FF6B9D",
  "#7B7B7B",
  "#FFC107",
  "#26A69A"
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
