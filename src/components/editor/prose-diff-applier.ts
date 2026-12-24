import { getSchema, type Editor } from "@tiptap/core";
import { Node as ProseMirrorNode } from "@tiptap/pm/model";
import StarterKit from "@tiptap/starter-kit";
import {
  buildProseDiff,
  buildProseReplacementSlice,
  extractSelectionDiffText,
  resolveAcceptedDiffText,
  type ProseDiffHunk,
  type ProseDiffResult,
  type ProseDiffSegment,
} from "../../domain/prose-diff.ts";
import { INITIAL_TIPTAP_DOCUMENT, type TiptapDocument } from "../../domain/tiptap.ts";
import { AuthorMarkerMarkSchema, SceneBeatNodeSchema } from "../../domain/tiptap-extensions.ts";

export {
  buildProseDiff,
  extractSelectionDiffText,
  resolveAcceptedDiffText,
  type ProseDiffHunk,
  type ProseDiffResult,
  type ProseDiffSegment,
};

let cachedSchema: ReturnType<typeof getSchema> | null = null;

function getManuscriptSchema() {
  return (cachedSchema ??= getSchema([
    StarterKit.configure({ link: false }),
    SceneBeatNodeSchema,
    AuthorMarkerMarkSchema,
  ]));
}

export function findFirstTextblockPosInNode(doc: ProseMirrorNode): number | null {
  let found: number | null = null;
  doc.descendants((node, pos) => {
    if (node.isTextblock) {
      found = pos + 1;
      return false;
    }
    return found === null;
  });
  return found;
}

export function resolveFallbackInsertRange(document: TiptapDocument | null | undefined): {
  from: number;
  to: number;
  text: string;
  withinTextblock: boolean;
} {
  try {
    const pmDoc = ProseMirrorNode.fromJSON(
      getManuscriptSchema(),
      document ?? INITIAL_TIPTAP_DOCUMENT,
    );
    const pos = findFirstTextblockPosInNode(pmDoc);
    if (pos !== null) {
      return { from: pos, to: pos, text: "", withinTextblock: true };
    }
    return { from: 1, to: 1, text: "", withinTextblock: false };
  } catch {
    return { from: 1, to: 1, text: "", withinTextblock: true };
  }
}

/**
 * Applies server-committed suggestion text into the live Tiptap EditorView as an undoable
 * ProseMirror history step so Ctrl/Cmd+Z cleanly reverts AI edits without losing history.
 */
export function applyUndoableSuggestionToEditor(
  editor: Editor,
  params: { action: "insert" | "replace"; from: number; to: number; mergedText: string },
): boolean {
  const { doc } = editor.state;
  let from = params.from;
  let to = params.to;
  if (from < 1 || to < from || to > doc.content.size) {
    return false;
  }
  let start = doc.resolve(from);
  let end = doc.resolve(to);
  if ((!start.parent.isTextblock || !end.parent.isTextblock) && params.action === "insert" && from === to) {
    const fallbackPos = findFirstTextblockPosInNode(doc);
    if (fallbackPos !== null) {
      from = fallbackPos;
      to = fallbackPos;
      start = doc.resolve(from);
      end = doc.resolve(to);
    }
  }
  if (!start.parent.isTextblock || !end.parent.isTextblock) {
    return false;
  }
  const insideCode = start.sameParent(end) && start.parent.type.name === "codeBlock";
  const slice = buildProseReplacementSlice(editor.state.schema, params.mergedText, insideCode);
  const replaceTo = params.action === "replace" ? to : from;
  const tr = editor.state.tr.replace(from, replaceTo, slice).setMeta("addToHistory", true);
  editor.view.dispatch(tr);
  return true;
}
