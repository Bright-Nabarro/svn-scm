export interface ILineMappingResult {
  readonly line: number;
  readonly exactMatch: boolean;
}

const CONTEXT_RADIUS = 3;
const MAX_ANCHOR_DISTANCE = 20;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(value, max));
}

function isReliableAnchor(trimmedLine: string): boolean {
  return trimmedLine.length >= 3 && /[A-Za-z0-9_$]/.test(trimmedLine);
}

function scoreContext(
  sourceLines: string[],
  targetLines: string[],
  sourceIndex: number,
  targetIndex: number
): number {
  let score = 0;
  for (let offset = -CONTEXT_RADIUS; offset <= CONTEXT_RADIUS; offset++) {
    if (offset === 0) {
      continue;
    }
    const sIdx = sourceIndex + offset;
    const tIdx = targetIndex + offset;
    if (
      sIdx < 0 ||
      sIdx >= sourceLines.length ||
      tIdx < 0 ||
      tIdx >= targetLines.length
    ) {
      continue;
    }
    const sLine = sourceLines[sIdx];
    const tLine = targetLines[tIdx];
    if (sLine === tLine) {
      score += sLine.length > 0 ? 2 : 1;
    }
  }
  return score;
}

function findBestLineMatch(
  sourceLines: string[],
  targetLines: string[],
  sourceIndex: number
): number | undefined {
  const needle = sourceLines[sourceIndex];
  if (!needle) {
    return undefined;
  }

  let bestTarget: number | undefined;
  let bestScore = -1;
  let bestDistance = Number.POSITIVE_INFINITY;

  for (let t = 0; t < targetLines.length; t++) {
    if (targetLines[t] !== needle) {
      continue;
    }

    const score = scoreContext(sourceLines, targetLines, sourceIndex, t);
    const distance = Math.abs(t - sourceIndex);

    if (score > bestScore || (score === bestScore && distance < bestDistance)) {
      bestScore = score;
      bestDistance = distance;
      bestTarget = t;
    }
  }

  return bestTarget;
}

export function mapHistoricalLineToCurrent(
  sourceText: string,
  targetText: string,
  sourceLine: number
): ILineMappingResult {
  const sourceLines = sourceText.split(/\r?\n/).map(line => line.trim());
  const targetLines = targetText.split(/\r?\n/).map(line => line.trim());

  if (targetLines.length === 0) {
    return { line: 0, exactMatch: false };
  }

  const maxTargetLine = targetLines.length - 1;
  const clampedSourceLine = clamp(
    sourceLine,
    0,
    Math.max(0, sourceLines.length - 1)
  );

  // 1. Direct match on the cursor line with surrounding context disambiguation.
  const directMatch = findBestLineMatch(
    sourceLines,
    targetLines,
    clampedSourceLine
  );
  if (directMatch !== undefined) {
    return { line: directMatch, exactMatch: true };
  }

  // 2. Fallback to nearest reliable anchor line within ±MAX_ANCHOR_DISTANCE.
  for (let distance = 1; distance <= MAX_ANCHOR_DISTANCE; distance++) {
    const candidates = [
      clampedSourceLine - distance,
      clampedSourceLine + distance
    ];
    for (const anchorLine of candidates) {
      if (anchorLine < 0 || anchorLine >= sourceLines.length) {
        continue;
      }
      if (!isReliableAnchor(sourceLines[anchorLine])) {
        continue;
      }
      const targetAnchor = findBestLineMatch(
        sourceLines,
        targetLines,
        anchorLine
      );
      if (targetAnchor !== undefined) {
        const mapped = clamp(
          targetAnchor + (clampedSourceLine - anchorLine),
          0,
          maxTargetLine
        );
        return { line: mapped, exactMatch: false };
      }
    }
  }

  // 3. Final fallback: keep original line clamped to target document bounds.
  return {
    line: clamp(clampedSourceLine, 0, maxTargetLine),
    exactMatch: false
  };
}
