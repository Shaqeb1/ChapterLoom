export const passageAudiences = ["public", "pov", "reader", "author"] as const;
export type PassageAudience = typeof passageAudiences[number];
export type PassageKind = "summary" | "excerpt" | "style_example";

export function literalPassageQuery(query: string, names: Array<{ entityRef: string; text: string }>): string | null {
  const tokens = (text: string) => text.normalize("NFKC").toLowerCase().match(/[\p{L}\p{N}\p{M}]+/gu) ?? [];
  const queryTokens = tokens(query).slice(0, 24);
  if (!queryTokens.length) return null;

  const terms = new Set(queryTokens);
  const ownersByPhrase = new Map<string, Set<string>>();
  for (const name of names) {
    const parts = tokens(name.text);
    if (!parts.length || parts.length > 12) continue;
    const phrase = parts.join(" ");
    const owners = ownersByPhrase.get(phrase) ?? new Set<string>();
    owners.add(name.entityRef);
    ownersByPhrase.set(phrase, owners);
  }

  const identities = new Set<string>();
  for (let start = 0; start < queryTokens.length; start += 1) {
    for (let end = Math.min(start + 12, queryTokens.length); end > start; end -= 1) {
      const owners = ownersByPhrase.get(queryTokens.slice(start, end).join(" "));
      if (!owners) continue;
      if (owners.size === 1) identities.add(owners.values().next().value!);
      start = end - 1;
      break;
    }
  }
  for (const [phrase, owners] of [...ownersByPhrase].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) {
    if (terms.size >= 48) break;
    if (owners.size === 1 && identities.has(owners.values().next().value!)) terms.add(phrase);
  }

  // Only normalized word characters and phrase separators reach FTS syntax.
  return [...terms].map((term) => `"${term}"`).join(" OR ");
}
