import { Fragment, Slice, type Node as ProseMirrorNode, type Schema } from "@tiptap/pm/model";

export interface ProseDiffHunk {
  id: string;
  removed: string;
  added: string;
}

export type ProseDiffSegment =
  | { kind: "equal"; text: string }
  | { kind: "change"; hunkId: string; removed: string; added: string };

export interface ProseDiffResult {
  segments: ProseDiffSegment[];
  hunks: ProseDiffHunk[];
  hasChanges: boolean;
}

const MAX_TOKEN_LCS_CELLS = 250_000;

export function normalizeSuggestionText(raw: string): string {
  return raw.replace(/\r\n?/g, "\n");
}

/**
 * Tokenizes prose into words, single whitespace runs, paragraph breaks (\n\n), and punctuation
 * so word/paragraph diffs remain exact and round-trip without losing formatting breaks.
 */
export function tokenizeProseForDiff(input: string): string[] {
  const text = normalizeSuggestionText(input);
  if (text.length === 0) return [];
  const matches = text.match(/\n{2,}|\n|[A-Za-z0-9\p{L}\p{N}_'’-]+|[ \t]+|./gu);
  return matches ?? [];
}

export function buildProseDiff(beforeRaw: string, afterRaw: string): ProseDiffResult {
  const before = normalizeSuggestionText(beforeRaw);
  const after = normalizeSuggestionText(afterRaw);

  if (before === after) {
    return {
      segments: before.length > 0 ? [{ kind: "equal", text: before }] : [],
      hunks: [],
      hasChanges: false,
    };
  }

  const beforeTokens = tokenizeProseForDiff(before);
  const afterTokens = tokenizeProseForDiff(after);

  let prefix = 0;
  while (
    prefix < beforeTokens.length &&
    prefix < afterTokens.length &&
    beforeTokens[prefix] === afterTokens[prefix]
  ) {
    prefix += 1;
  }

  let suffix = 0;
  while (
    suffix < beforeTokens.length - prefix &&
    suffix < afterTokens.length - prefix &&
    beforeTokens[beforeTokens.length - 1 - suffix] === afterTokens[afterTokens.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  const rawOps: Array<{ kind: "equal" | "removed" | "added"; text: string }> = [];
  if (prefix > 0) {
    rawOps.push({ kind: "equal", text: beforeTokens.slice(0, prefix).join("") });
  }

  const midBefore = beforeTokens.slice(prefix, beforeTokens.length - suffix);
  const midAfter = afterTokens.slice(prefix, afterTokens.length - suffix);
  const m = midBefore.length;
  const n = midAfter.length;

  if (m === 0 && n === 0) {
    // identical mid section
  } else if (m === 0) {
    rawOps.push({ kind: "added", text: midAfter.join("") });
  } else if (n === 0) {
    rawOps.push({ kind: "removed", text: midBefore.join("") });
  } else if (m * n > MAX_TOKEN_LCS_CELLS) {
    rawOps.push({ kind: "removed", text: midBefore.join("") });
    rawOps.push({ kind: "added", text: midAfter.join("") });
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
        rawOps.push({ kind: "equal", text: midBefore[i] });
        i += 1;
        j += 1;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        rawOps.push({ kind: "removed", text: midBefore[i] });
        i += 1;
      } else {
        rawOps.push({ kind: "added", text: midAfter[j] });
        j += 1;
      }
    }
    while (i < m) {
      rawOps.push({ kind: "removed", text: midBefore[i] });
      i += 1;
    }
    while (j < n) {
      rawOps.push({ kind: "added", text: midAfter[j] });
      j += 1;
    }
  }

  if (suffix > 0) {
    rawOps.push({ kind: "equal", text: beforeTokens.slice(beforeTokens.length - suffix).join("") });
  }

  const segments: ProseDiffSegment[] = [];
  const hunks: ProseDiffHunk[] = [];
  let pendingRemoved = "";
  let pendingAdded = "";

  const flushChange = () => {
    if (!pendingRemoved && !pendingAdded) return;
    const hunkId = `hunk_${hunks.length}`;
    hunks.push({ id: hunkId, removed: pendingRemoved, added: pendingAdded });
    segments.push({ kind: "change", hunkId, removed: pendingRemoved, added: pendingAdded });
    pendingRemoved = "";
    pendingAdded = "";
  };

  for (const op of rawOps) {
    if (op.kind === "equal") {
      flushChange();
      const prev = segments[segments.length - 1];
      if (prev && prev.kind === "equal") {
        prev.text += op.text;
      } else if (op.text.length > 0) {
        segments.push({ kind: "equal", text: op.text });
      }
    } else if (op.kind === "removed") {
      pendingRemoved += op.text;
    } else {
      pendingAdded += op.text;
    }
  }
  flushChange();

  return { segments, hunks, hasChanges: hunks.length > 0 };
}

export function resolveAcceptedDiffText(
  beforeRaw: string,
  afterRaw: string,
  acceptedHunkIds?: ReadonlyArray<string> | ReadonlySet<string>,
): string {
  const after = normalizeSuggestionText(afterRaw);
  if (acceptedHunkIds === undefined) return after;
  const acceptedSet = acceptedHunkIds instanceof Set ? acceptedHunkIds : new Set(acceptedHunkIds);
  const diff = buildProseDiff(beforeRaw, after);
  return diff.segments
    .map((seg) => {
      if (seg.kind === "equal") return seg.text;
      return acceptedSet.has(seg.hunkId) ? seg.added : seg.removed;
    })
    .join("");
}

/**
 * Extracts selected text in a ProseMirror document matching multi-paragraph breaks (\n\n)
 * and soft line breaks (\n) consistently with buildReplacementSlice.
 */
export function extractSelectionDiffText(doc: ProseMirrorNode, from: number, to: number): string {
  if (from >= to) return "";
  return doc.textBetween(from, to, "\n\n", "\n");
}

function paragraphLinesToInlineFragment(schema: Schema, paragraphText: string): Fragment {
  const lines = paragraphText.split("\n");
  const hardBreak = schema.nodes.hardBreak;
  const nodes = lines.flatMap((line, index) => [
    ...(index > 0 && hardBreak ? [hardBreak.create()] : []),
    ...(line.length > 0 ? [schema.text(line)] : []),
  ]);
  return Fragment.fromArray(nodes);
}

/**
 * Converts merged suggestion text into a ProseMirror Slice capable of replacing both single-paragraph
 * ranges and multi-paragraph selections cleanly across paragraph and dialogue breaks.
 */
export function buildProseReplacementSlice(
  schema: Schema,
  textRaw: string,
  targetInsideCodeBlock: boolean,
): Slice {
  const text = normalizeSuggestionText(textRaw);
  if (targetInsideCodeBlock) {
    return new Slice(Fragment.from(text ? schema.text(text) : []), 0, 0);
  }

  const paragraphs = text.split(/\n{2,}/);
  if (paragraphs.length <= 1) {
    const inline = paragraphLinesToInlineFragment(schema, paragraphs[0] ?? "");
    return new Slice(inline, 0, 0);
  }

  const paragraphNodes = paragraphs.map((pText) => {
    const inline = paragraphLinesToInlineFragment(schema, pText);
    return schema.nodes.paragraph.create(null, inline);
  });
  return new Slice(Fragment.fromArray(paragraphNodes), 1, 1);
}
