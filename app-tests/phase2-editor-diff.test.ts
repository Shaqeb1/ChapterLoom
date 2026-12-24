import { Schema } from "@tiptap/pm/model";
import StarterKit from "@tiptap/starter-kit";
import { describe, expect, it } from "vitest";
import { validateTiptapDocument } from "../src/domain/document.ts";
import { renderTiptapDocumentToMarkdown } from "../src/domain/export-markdown.ts";
import {
  buildProseDiff,
  buildProseReplacementSlice,
  extractSelectionDiffText,
  resolveAcceptedDiffText,
} from "../src/domain/prose-diff.ts";
import { AuthorMarkerMarkSchema, SceneBeatNodeSchema } from "../src/domain/tiptap-extensions.ts";
import { extractProseTextAndWordCount } from "../src/domain/tiptap.ts";

describe("Phase 2 editor document, beat, marker, and multi-block diff domain", () => {
  it("validates sceneBeat blocks and authorMarker marks while rejecting malformed attrs", () => {
    const valid = validateTiptapDocument({
      type: "doc",
      content: [
        {
          type: "sceneBeat",
          attrs: {
            beatId: "bt_001",
            summary: "Mara enters the harbor tavern cautiously.",
            status: "planned",
            worldTimePointId: null,
          },
        },
        {
          type: "paragraph",
          content: [
            {
              type: "text",
              text: "The lantern smoke stung her eyes.",
              marks: [
                {
                  type: "authorMarker",
                  attrs: { category: "research", markerId: "mk_001", note: "Check whale oil scent" },
                },
              ],
            },
          ],
        },
      ],
    });
    expect(valid.content).toHaveLength(2);

    expect(() =>
      validateTiptapDocument({
        type: "doc",
        content: [
          {
            type: "sceneBeat",
            attrs: { beatId: "bt_bad", summary: "Bad", status: "archived" },
          },
        ],
      }),
    ).toThrow();

    expect(() =>
      validateTiptapDocument({
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [
              {
                type: "text",
                text: "Oops",
                marks: [{ type: "authorMarker", attrs: { category: "unknown_kind" } }],
              },
            ],
          },
        ],
      }),
    ).toThrow();
  });

  it("keeps sceneBeat blocks out of canonical proseText, wordCount, and default Markdown exports", () => {
    const cleanDoc = validateTiptapDocument({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: "Mara unlocked the iron gate." }],
        },
      ],
    });
    const docWithBeatAndMarker = validateTiptapDocument({
      type: "doc",
      content: [
        {
          type: "sceneBeat",
          attrs: {
            beatId: "bt_01",
            summary: "BEAT_SECRET_NOTE_TWIST: gate key is stolen",
            status: "drafting",
            worldTimePointId: null,
          },
        },
        {
          type: "paragraph",
          content: [
            { type: "text", text: "Mara unlocked the " },
            {
              type: "text",
              text: "iron gate",
              marks: [
                {
                  type: "authorMarker",
                  attrs: { category: "plot_hole", markerId: "mk_01", note: "MARKER_PRIVATE_FIX_TIMING" },
                },
              ],
            },
            { type: "text", text: "." },
          ],
        },
      ],
    });

    const a = extractProseTextAndWordCount(cleanDoc);
    const b = extractProseTextAndWordCount(docWithBeatAndMarker);
    expect(b.proseText).toBe(a.proseText);
    expect(b.wordCount).toBe(a.wordCount);
    expect(b.proseText).not.toContain("BEAT_SECRET_NOTE_TWIST");
    expect(b.proseText).not.toContain("MARKER_PRIVATE_FIX_TIMING");

    const cleanMd = renderTiptapDocumentToMarkdown(docWithBeatAndMarker);
    expect(cleanMd).toBe("Mara unlocked the iron gate.");
    expect(cleanMd).not.toContain("BEAT_SECRET_NOTE_TWIST");
    expect(cleanMd).not.toContain("MARKER_PRIVATE_FIX_TIMING");

    const withNotesMd = renderTiptapDocumentToMarkdown(docWithBeatAndMarker, {
      includeAuthorNotes: true,
    });
    expect(withNotesMd).toContain("BEAT_SECRET_NOTE_TWIST");
    expect(withNotesMd).toContain("MARKER_PRIVATE_FIX_TIMING");
  });

  it("computes multi-paragraph word hunks, merges partial hunks, and constructs ProseMirror slices", () => {
    const before = "The harbor bell rang.\n\nMara checked the cold brass lock.";
    const after = "The storm bell tolled.\n\nMara inspected the rusted iron lock.";

    const diff = buildProseDiff(before, after);
    expect(diff.hasChanges).toBe(true);
    expect(diff.hunks.length).toBeGreaterThanOrEqual(2);

    // Accept all changes in the first sentence while keeping the second paragraph unchanged.
    const firstSentenceHunks = diff.hunks
      .filter((h) => h.added === "storm" || h.added === "tolled")
      .map((h) => h.id);
    expect(firstSentenceHunks).toHaveLength(2);
    const partial = resolveAcceptedDiffText(before, after, firstSentenceHunks);
    expect(partial).toContain("storm bell tolled");
    expect(partial).toContain("cold brass lock.");
    expect(partial).not.toContain("rusted iron lock");

    const editorExtensions = [StarterKit.configure({ link: false }), SceneBeatNodeSchema, AuthorMarkerMarkSchema];
    expect(editorExtensions.length).toBe(3);

    // Minimal schema node round-trip via StarterKit doc structure
    const slice = buildProseReplacementSlice(
      // Use real ProseMirror schema via StarterKit-compatible nodes
      new Schema({
        nodes: {
          doc: { content: "block+" },
          paragraph: { content: "inline*", group: "block" },
          hardBreak: { inline: true, group: "inline", selectable: false },
          text: { group: "inline" },
        },
      }),
      partial,
      false,
    );
    expect(slice.content.childCount).toBe(2);
    expect(extractSelectionDiffText(
      slice.content.child(0).type.schema.nodes.doc.create(null, slice.content),
      0,
      slice.content.size,
    )).toBe(partial);
  });
});
