export const MANUSCRIPT_SEARCH_QUERY_LIMIT = 120;
export const MANUSCRIPT_SEARCH_RESULT_LIMIT = 25;

export interface ManuscriptSearchHit {
  sceneId: string;
  sceneTitle: string;
  chapterTitle: string;
  bookTitle: string;
  excerpt: string | null;
}

export interface ManuscriptSearchResponse {
  hits: ManuscriptSearchHit[];
  hasMore: boolean;
}

export function literalSearchPattern(query: string): RegExp {
  return new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "iu");
}

export function matchingExcerpt(prose: string, pattern: RegExp): string | null {
  const match = pattern.exec(prose);
  if (!match) return null;

  let start = Math.max(0, match.index - 60);
  let end = Math.min(prose.length, match.index + match[0].length + 60);
  // The regex reports UTF-16 offsets. Keep supplementary characters whole at either edge.
  if (/[\uDC00-\uDFFF]/.test(prose[start] ?? "")) start -= 1;
  if (/[\uDC00-\uDFFF]/.test(prose[end] ?? "")) end += 1;
  const before = start > 0 ? "…" : "";
  const after = end < prose.length ? "…" : "";
  return `${before}${prose.slice(start, end).trim()}${after}`;
}
