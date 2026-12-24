import type { Editor } from "@tiptap/core";
import { AUTHOR_MARKER_CATEGORIES, type AuthorMarkerCategory } from "../../domain/ids.ts";
import { AuthorMarkerMarkSchema } from "../../domain/tiptap-extensions.ts";

export const MARKER_META: Record<
  AuthorMarkerCategory,
  { label: string; short: string; colorVar: string; badgeClass: string }
> = {
  plot_hole: {
    label: "Plot Hole",
    short: "Plot",
    colorVar: "var(--marker-plot-hole)",
    badgeClass: "studio-marker-dot--plot_hole",
  },
  research: {
    label: "Research",
    short: "Info",
    colorVar: "var(--marker-research)",
    badgeClass: "studio-marker-dot--research",
  },
  dialogue_pass: {
    label: "Dialogue Pass",
    short: "Dial",
    colorVar: "var(--marker-dialogue)",
    badgeClass: "studio-marker-dot--dialogue_pass",
  },
  cut_candidate: {
    label: "Cut Candidate",
    short: "Cut",
    colorVar: "var(--marker-cut)",
    badgeClass: "studio-marker-dot--cut_candidate",
  },
};

export interface CollectedEditorMarker {
  key: string;
  from: number;
  to: number;
  category: AuthorMarkerCategory;
  note: string;
  excerpt: string;
  ratio: number;
}

export function collectAuthorMarkers(editor: Editor | null): CollectedEditorMarker[] {
  if (!editor) return [];
  const doc = editor.state.doc;
  const totalSize = Math.max(1, doc.content.size);
  const items: CollectedEditorMarker[] = [];

  doc.descendants((node, pos) => {
    if (!node.isText || !node.text) return true;
    const markerMark = node.marks.find((m) => m.type.name === "authorMarker");
    if (!markerMark) return false;

    const rawCat = markerMark.attrs?.category;
    const category: AuthorMarkerCategory =
      typeof rawCat === "string" && (AUTHOR_MARKER_CATEGORIES as readonly string[]).includes(rawCat)
        ? (rawCat as AuthorMarkerCategory)
        : "plot_hole";
    const note = typeof markerMark.attrs?.note === "string" ? markerMark.attrs.note : "";
    const excerpt = node.text.trim().slice(0, 64);

    // Merge contiguous spans with the exact same mark metadata into one logical tick.
    const prev = items[items.length - 1];
    if (prev && prev.to === pos && prev.category === category && prev.note === note) {
      prev.to = pos + node.text.length;
      if (prev.excerpt.length < 64) {
        prev.excerpt = `${prev.excerpt} ${excerpt}`.trim().slice(0, 64);
      }
      return false;
    }

    items.push({
      key: `${pos}:${category}:${items.length}`,
      from: pos,
      to: pos + node.text.length,
      category,
      note,
      excerpt,
      ratio: Math.max(0.02, Math.min(0.98, pos / totalSize)),
    });
    return false;
  });

  return items;
}

export const AuthorMarkerExtension = AuthorMarkerMarkSchema;
