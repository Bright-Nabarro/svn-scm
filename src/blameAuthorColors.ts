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

export type BlameAuthorLine = Pick<SvnBlameLine, "line" | "author">;

function addAdjacency(
  adjacency: Map<string, Map<string, number>>,
  from: string,
  to: string
): void {
  const neighbors = adjacency.get(from);
  if (!neighbors) {
    adjacency.set(from, new Map([[to, 1]]));
    return;
  }
  neighbors.set(to, (neighbors.get(to) ?? 0) + 1);
}

/**
 * Assigns each non-empty author a single consistent color across the file.
 *
 * `lines` is sorted ascending by 1-based `line`, as produced by parseBlameXml.
 * Builds an undirected adjacency graph connecting consecutive physical lines
 * with different non-empty authors, then greedily colors authors in
 * first-appearance order:
 * 1. Minimize adjacent-boundary conflicts with already-colored neighbors.
 * 2. Prefer palette colors assigned to fewer authors so reuse stays balanced
 *    and files with up to palette.length authors get distinct colors.
 * 3. Break remaining ties by palette order.
 */
export function buildBlameAuthorColors(
  lines: readonly BlameAuthorLine[],
  palette: readonly string[] = BLAME_AUTHOR_PALETTE
): Map<string, string> {
  const colors = new Map<string, string>();
  if (palette.length === 0 || lines.length === 0) {
    return colors;
  }

  const authors: string[] = [];
  const adjacency = new Map<string, Map<string, number>>();
  let previousLine: number | undefined;
  let previousAuthor: string | undefined;

  for (const entry of lines) {
    const author = entry.author;
    if (author) {
      if (!adjacency.has(author)) {
        authors.push(author);
        adjacency.set(author, new Map());
      }

      if (
        previousAuthor &&
        previousLine !== undefined &&
        entry.line === previousLine + 1 &&
        author !== previousAuthor
      ) {
        addAdjacency(adjacency, previousAuthor, author);
        addAdjacency(adjacency, author, previousAuthor);
      }
    }

    previousLine = entry.line;
    previousAuthor = author || undefined;
  }

  const colorIndices = new Map<string, number>();
  const usageCount = new Array<number>(palette.length).fill(0);
  const conflicts = new Array<number>(palette.length);

  for (const author of authors) {
    conflicts.fill(0);
    const neighbors = adjacency.get(author);
    if (neighbors) {
      for (const [neighbor, weight] of neighbors) {
        const neighborColor = colorIndices.get(neighbor);
        if (neighborColor !== undefined) {
          conflicts[neighborColor] += weight;
        }
      }
    }

    let bestIndex = 0;
    for (let index = 1; index < palette.length; index++) {
      if (
        conflicts[index] < conflicts[bestIndex] ||
        (conflicts[index] === conflicts[bestIndex] &&
          usageCount[index] < usageCount[bestIndex])
      ) {
        bestIndex = index;
      }
    }

    colorIndices.set(author, bestIndex);
    usageCount[bestIndex]++;
    colors.set(author, palette[bestIndex]);
  }

  return colors;
}
