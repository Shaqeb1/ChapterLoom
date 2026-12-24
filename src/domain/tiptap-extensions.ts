import { Mark, Node } from "@tiptap/core";
import { AUTHOR_MARKER_CATEGORIES, SCENE_BEAT_STATUSES } from "./ids.ts";

/**
 * Pure Tiptap schema definitions shared by server-side ProseMirror validation/apply
 * and browser NodeView/Decoration plugins.
 */
export const SceneBeatNodeSchema = Node.create({
  name: "sceneBeat",
  group: "block",
  atom: true,
  selectable: true,
  draggable: false,

  addAttributes() {
    return {
      beatId: { default: null },
      summary: { default: "" },
      status: { default: SCENE_BEAT_STATUSES[0] },
      worldTimePointId: { default: null },
    };
  },

  parseHTML() {
    return [{ tag: 'div[data-type="scene-beat"]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      "div",
      {
        "data-type": "scene-beat",
        "data-beat-id": HTMLAttributes.beatId ?? "",
        "data-beat-status": HTMLAttributes.status ?? "planned",
      },
      `Beat: ${typeof HTMLAttributes.summary === "string" ? HTMLAttributes.summary : ""}`,
    ];
  },
});

export const AuthorMarkerMarkSchema = Mark.create({
  name: "authorMarker",
  inclusive: false,
  spanning: true,

  addAttributes() {
    return {
      category: { default: AUTHOR_MARKER_CATEGORIES[0] },
      markerId: { default: null },
      note: { default: "" },
    };
  },

  parseHTML() {
    return [{ tag: "mark[data-author-marker]" }];
  },

  renderHTML({ HTMLAttributes }) {
    const category =
      typeof HTMLAttributes.category === "string" ? HTMLAttributes.category : AUTHOR_MARKER_CATEGORIES[0];
    const note = typeof HTMLAttributes.note === "string" ? HTMLAttributes.note : "";
    return [
      "mark",
      {
        "data-author-marker": category,
        ...(HTMLAttributes.markerId ? { "data-marker-id": String(HTMLAttributes.markerId) } : {}),
        ...(note ? { title: note, "data-marker-note": note } : {}),
      },
      0,
    ];
  },
});
