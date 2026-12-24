export type DiffLineKind = "unchanged" | "removed" | "added";

export interface DiffLine {
  kind: DiffLineKind;
  text: string;
}

const MAX_LCS_CELLS = 250_000;

export function computeLineDiff(beforeText: string, afterText: string): DiffLine[] {
  const beforeLines = beforeText.length === 0 ? [] : beforeText.split("\n");
  const afterLines = afterText.length === 0 ? [] : afterText.split("\n");

  if (beforeLines.length === 0 && afterLines.length === 0) {
    return [];
  }
  if (beforeLines.length === 0) {
    return afterLines.map((text) => ({ kind: "added", text }));
  }
  if (afterLines.length === 0) {
    return beforeLines.map((text) => ({ kind: "removed", text }));
  }

  // Trim common prefix and suffix to keep DP compact even on large scenes.
  let prefix = 0;
  while (
    prefix < beforeLines.length &&
    prefix < afterLines.length &&
    beforeLines[prefix] === afterLines[prefix]
  ) {
    prefix += 1;
  }

  let suffix = 0;
  while (
    suffix < beforeLines.length - prefix &&
    suffix < afterLines.length - prefix &&
    beforeLines[beforeLines.length - 1 - suffix] === afterLines[afterLines.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  const midBefore = beforeLines.slice(prefix, beforeLines.length - suffix);
  const midAfter = afterLines.slice(prefix, afterLines.length - suffix);

  const result: DiffLine[] = [];
  for (let i = 0; i < prefix; i++) {
    result.push({ kind: "unchanged", text: beforeLines[i] });
  }

  const m = midBefore.length;
  const n = midAfter.length;

  if (m * n > MAX_LCS_CELLS) {
    for (const text of midBefore) result.push({ kind: "removed", text });
    for (const text of midAfter) result.push({ kind: "added", text });
  } else {
    const dp: Int32Array[] = Array.from({ length: m + 1 }, () => new Int32Array(n + 1));
    for (let i = m - 1; i >= 0; i--) {
      for (let j = n - 1; j >= 0; j--) {
        if (midBefore[i] === midAfter[j]) {
          dp[i][j] = dp[i + 1][j + 1] + 1;
        } else {
          dp[i][j] = dp[i + 1][j] >= dp[i][j + 1] ? dp[i + 1][j] : dp[i][j + 1];
        }
      }
    }

    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (midBefore[i] === midAfter[j]) {
        result.push({ kind: "unchanged", text: midBefore[i] });
        i += 1;
        j += 1;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        result.push({ kind: "removed", text: midBefore[i] });
        i += 1;
      } else {
        result.push({ kind: "added", text: midAfter[j] });
        j += 1;
      }
    }
    while (i < m) {
      result.push({ kind: "removed", text: midBefore[i] });
      i += 1;
    }
    while (j < n) {
      result.push({ kind: "added", text: midAfter[j] });
      j += 1;
    }
  }

  for (let k = beforeLines.length - suffix; k < beforeLines.length; k++) {
    result.push({ kind: "unchanged", text: beforeLines[k] });
  }

  return result;
}
