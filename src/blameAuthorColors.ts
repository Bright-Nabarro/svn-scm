import { SvnBlameLine } from "./parser/blameParser";

export const BLAME_AUTHOR_PALETTE = [
  "#4D8BFF",
  "#FF9A3D",
  "#1FD4C0",
  "#FF5F85",
  "#9B7BFF",
  "#E09545",
  "#FF78AE",
  "#E07A5F",
  "#FFD23F",
  "#38DB8D"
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
