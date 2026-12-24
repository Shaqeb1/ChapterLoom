import { createHash } from "node:crypto";
import { badRequest } from "./errors.ts";
import {
  AUTHOR_MARKER_CATEGORIES,
  SCENE_BEAT_STATUSES,
  isValidOpaqueId,
} from "./ids.ts";
import {
  extractProseTextAndWordCount,
  INITIAL_TIPTAP_DOCUMENT,
  type TiptapDocument,
  type TiptapMark,
  type TiptapNode,
} from "./tiptap.ts";

export { INITIAL_TIPTAP_DOCUMENT, type TiptapDocument, type TiptapMark, type TiptapNode };

const MAX_DOCUMENT_DEPTH = 32;
const MAX_DOCUMENT_NODES = 50_000;

const ALLOWED_MARK_TYPES = new Set(["bold", "italic", "strike", "underline", "code", "authorMarker"]);
const ALLOWED_BLOCK_NODE_TYPES = new Set([
  "paragraph",
  "heading",
  "blockquote",
  "codeBlock",
  "bulletList",
  "orderedList",
  "listItem",
  "horizontalRule",
  "sceneBeat",
]);
const ALLOWED_INLINE_NODE_TYPES = new Set(["text", "hardBreak"]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validateAttrs(type: string, rawAttrs: unknown): Record<string, unknown> | undefined {
  if (rawAttrs === undefined) return undefined;
  if (!isPlainObject(rawAttrs)) {
    throw badRequest(`Node "${type}" attrs must be an object.`);
  }
  const keys = Object.keys(rawAttrs);
  if (keys.length === 0) return undefined;

  if (type === "heading") {
    for (const k of keys) {
      if (k !== "level") throw badRequest(`Unsupported heading attribute "${k}".`);
    }
    const level = rawAttrs.level;
    if (typeof level !== "number" || !Number.isInteger(level) || level < 1 || level > 6) {
      throw badRequest("Heading level must be an integer between 1 and 6.");
    }
    return { level };
  }

  if (type === "orderedList") {
    const out: Record<string, unknown> = {};
    for (const k of keys) {
      if (k === "start") {
        if (
          rawAttrs.start !== null &&
          rawAttrs.start !== undefined &&
          (typeof rawAttrs.start !== "number" || !Number.isInteger(rawAttrs.start) || rawAttrs.start < 1)
        ) {
          throw badRequest("Ordered list start must be a positive integer.");
        }
        if (rawAttrs.start !== undefined) out.start = rawAttrs.start;
      } else if (k === "type") {
        if (rawAttrs.type !== null && rawAttrs.type !== undefined && typeof rawAttrs.type !== "string") {
          throw badRequest("Ordered list type must be a string or null.");
        }
        if (rawAttrs.type !== undefined) out.type = rawAttrs.type;
      } else {
        throw badRequest(`Unsupported orderedList attribute "${k}".`);
      }
    }
    return Object.keys(out).length > 0 ? out : undefined;
  }

  if (type === "codeBlock") {
    for (const k of keys) {
      if (k !== "language") throw badRequest(`Unsupported codeBlock attribute "${k}".`);
    }
    if (
      rawAttrs.language !== null &&
      rawAttrs.language !== undefined &&
      typeof rawAttrs.language !== "string"
    ) {
      throw badRequest("Code block language must be a string or null.");
    }
    return rawAttrs.language !== undefined ? { language: rawAttrs.language } : undefined;
  }

  if (type === "sceneBeat") {
    for (const k of keys) {
      if (k !== "beatId" && k !== "summary" && k !== "status" && k !== "worldTimePointId") {
        throw badRequest(`Unsupported sceneBeat attribute "${k}".`);
      }
    }
    const beatId = rawAttrs.beatId === undefined || rawAttrs.beatId === null ? null : rawAttrs.beatId;
    if (beatId !== null && !isValidOpaqueId(beatId)) {
      throw badRequest("sceneBeat.beatId must be null or a valid opaque ID.");
    }
    const summary = rawAttrs.summary === undefined ? "" : rawAttrs.summary;
    if (typeof summary !== "string" || summary.includes("\0") || summary.length > 2000) {
      throw badRequest("sceneBeat.summary must be a string of at most 2000 characters without NUL bytes.");
    }
    const status = rawAttrs.status === undefined ? "planned" : rawAttrs.status;
    if (typeof status !== "string" || !(SCENE_BEAT_STATUSES as readonly string[]).includes(status)) {
      throw badRequest(`sceneBeat.status must be one of: ${SCENE_BEAT_STATUSES.join(", ")}.`);
    }
    const worldTimePointId =
      rawAttrs.worldTimePointId === undefined || rawAttrs.worldTimePointId === null
        ? null
        : rawAttrs.worldTimePointId;
    if (worldTimePointId !== null && !isValidOpaqueId(worldTimePointId)) {
      throw badRequest("sceneBeat.worldTimePointId must be null or a valid opaque ID.");
    }
    return { beatId, summary, status, worldTimePointId };
  }

  throw badRequest(`Node "${type}" does not accept attributes.`);
}

function validateMarks(rawMarks: unknown): TiptapMark[] | undefined {
  if (rawMarks === undefined) return undefined;
  if (!Array.isArray(rawMarks)) {
    throw badRequest("Node marks must be an array.");
  }
  if (rawMarks.length === 0) return undefined;

  return rawMarks.map((rawMark) => {
    if (!isPlainObject(rawMark) || typeof rawMark.type !== "string") {
      throw badRequest("Each mark must be an object with a string type.");
    }
    if (!ALLOWED_MARK_TYPES.has(rawMark.type)) {
      throw badRequest(`Disallowed mark type "${rawMark.type}".`);
    }
    for (const k of Object.keys(rawMark)) {
      if (k !== "type" && k !== "attrs") {
        throw badRequest(`Unsupported property "${k}" on mark "${rawMark.type}".`);
      }
    }
    if (rawMark.type === "authorMarker") {
      if (!isPlainObject(rawMark.attrs)) {
        throw badRequest('authorMarker mark requires an "attrs" object.');
      }
      for (const k of Object.keys(rawMark.attrs)) {
        if (k !== "category" && k !== "markerId" && k !== "note") {
          throw badRequest(`Unsupported attribute "${k}" on authorMarker mark.`);
        }
      }
      const category = rawMark.attrs.category;
      if (typeof category !== "string" || !(AUTHOR_MARKER_CATEGORIES as readonly string[]).includes(category)) {
        throw badRequest(`authorMarker.category must be one of: ${AUTHOR_MARKER_CATEGORIES.join(", ")}.`);
      }
      const markerId =
        rawMark.attrs.markerId === undefined || rawMark.attrs.markerId === null ? null : rawMark.attrs.markerId;
      if (markerId !== null && !isValidOpaqueId(markerId)) {
        throw badRequest("authorMarker.markerId must be null or a valid opaque ID.");
      }
      const note = rawMark.attrs.note === undefined || rawMark.attrs.note === null ? "" : rawMark.attrs.note;
      if (typeof note !== "string" || note.includes("\0") || note.length > 1000) {
        throw badRequest("authorMarker.note must be a string of at most 1000 characters.");
      }
      return {
        type: "authorMarker",
        attrs: { category, ...(markerId ? { markerId } : {}), ...(note ? { note } : {}) },
      };
    }
    if (rawMark.attrs !== undefined && (!isPlainObject(rawMark.attrs) || Object.keys(rawMark.attrs).length > 0)) {
      throw badRequest(`Mark "${rawMark.type}" does not accept arbitrary attributes.`);
    }
    return { type: rawMark.type };
  });
}

function validateNode(
  rawNode: unknown,
  depth: number,
  counter: { count: number },
  expectedListItemsOnly = false,
): TiptapNode {
  if (depth > MAX_DOCUMENT_DEPTH) {
    throw badRequest(`Document nesting exceeds maximum depth of ${MAX_DOCUMENT_DEPTH}.`);
  }
  counter.count += 1;
  if (counter.count > MAX_DOCUMENT_NODES) {
    throw badRequest(`Document exceeds maximum node count of ${MAX_DOCUMENT_NODES}.`);
  }
  if (!isPlainObject(rawNode) || typeof rawNode.type !== "string") {
    throw badRequest("Every document node must be an object with a string type.");
  }

  const type = rawNode.type;
  if (type === "doc") {
    throw badRequest('Nested "doc" nodes are not permitted.');
  }
  if (expectedListItemsOnly && type !== "listItem") {
    throw badRequest(`List containers only permit "listItem" children, found "${type}".`);
  }
  if (!ALLOWED_BLOCK_NODE_TYPES.has(type) && !ALLOWED_INLINE_NODE_TYPES.has(type)) {
    throw badRequest(`Disallowed Tiptap node type "${type}".`);
  }

  for (const k of Object.keys(rawNode)) {
    if (k !== "type" && k !== "attrs" && k !== "content" && k !== "marks" && k !== "text") {
      throw badRequest(`Unsupported property "${k}" on node "${type}".`);
    }
  }

  if (type === "text") {
    if (typeof rawNode.text !== "string") {
      throw badRequest('Text nodes must include a string "text" property.');
    }
    if (rawNode.text.includes("\0")) {
      throw badRequest("Text nodes cannot contain NUL bytes.");
    }
    if (rawNode.content !== undefined || rawNode.attrs !== undefined) {
      throw badRequest("Text nodes cannot contain child content or attributes.");
    }
    const marks = validateMarks(rawNode.marks);
    return marks ? { type: "text", text: rawNode.text, marks } : { type: "text", text: rawNode.text };
  }

  if (rawNode.text !== undefined) {
    throw badRequest(`Only text nodes may specify "text" (found on "${type}").`);
  }
  if (rawNode.marks !== undefined) {
    throw badRequest(`Marks are only allowed on text nodes (found on "${type}").`);
  }

  const attrs = validateAttrs(type, rawNode.attrs);

  if (type === "horizontalRule" || type === "hardBreak" || type === "sceneBeat") {
    if (rawNode.content !== undefined) {
      throw badRequest(`Leaf node "${type}" cannot contain child content.`);
    }
    return attrs ? { type, attrs } : { type };
  }

  let content: TiptapNode[] | undefined;
  if (rawNode.content !== undefined) {
    if (!Array.isArray(rawNode.content)) {
      throw badRequest(`Node "${type}" content must be an array.`);
    }
    const childListItemsOnly = type === "bulletList" || type === "orderedList";
    content = rawNode.content.map((child) => validateNode(child, depth + 1, counter, childListItemsOnly));
  }

  return {
    type,
    ...(attrs ? { attrs } : {}),
    ...(content ? { content } : {}),
  };
}

export function validateTiptapDocument(raw: unknown): TiptapDocument {
  if (!isPlainObject(raw)) {
    throw badRequest("document must be a JSON object.");
  }
  if (raw.type !== "doc") {
    throw badRequest('document.type must be "doc".');
  }
  if (!Array.isArray(raw.content)) {
    throw badRequest("document.content must be an array.");
  }
  for (const k of Object.keys(raw)) {
    if (k !== "type" && k !== "content") {
      throw badRequest(`Unsupported top-level property "${k}" in document.`);
    }
  }
  const counter = { count: 1 };
  const content = raw.content.map((node) => validateNode(node, 1, counter, false));
  return { type: "doc", content };
}

export function deriveDocumentState(doc: TiptapDocument): {
  documentJson: string;
  proseText: string;
  wordCount: number;
  contentHash: string;
} {
  const { proseText, wordCount } = extractProseTextAndWordCount(doc);
  const contentHash = createHash("sha256").update(proseText, "utf8").digest("hex");
  return {
    documentJson: JSON.stringify(doc),
    proseText,
    wordCount,
    contentHash,
  };
}
