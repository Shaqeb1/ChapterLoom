export interface TiptapMark {
  type: string;
  attrs?: Record<string, unknown>;
}

export interface TiptapNode {
  type: string;
  attrs?: Record<string, unknown>;
  content?: TiptapNode[];
  marks?: TiptapMark[];
  text?: string;
}

export interface TiptapDocument {
  type: "doc";
  content: TiptapNode[];
}

export const INITIAL_TIPTAP_DOCUMENT: TiptapDocument = {
  type: "doc",
  content: [{ type: "paragraph" }],
};

const BLOCK_NODE_TYPES = new Set([
  "paragraph",
  "heading",
  "blockquote",
  "codeBlock",
  "listItem",
  "horizontalRule",
]);

function extractInlineText(node: TiptapNode): string {
  if (node.type === "text") {
    return typeof node.text === "string" ? node.text : "";
  }
  if (node.type === "hardBreak") {
    return "\n";
  }
  if (!Array.isArray(node.content)) {
    return "";
  }
  return node.content.map(extractInlineText).join("");
}

function collectBlocks(nodes: TiptapNode[], blocks: string[]): void {
  for (const node of nodes) {
    // Inline beat planning cards stay excluded from canonical prose text, word count, and UTF-16 offsets.
    if (node.type === "sceneBeat") {
      continue;
    }
    if (node.type === "bulletList" || node.type === "orderedList") {
      if (Array.isArray(node.content)) {
        collectBlocks(node.content, blocks);
      }
      continue;
    }
    if (node.type === "listItem" && Array.isArray(node.content)) {
      const inner: string[] = [];
      collectBlocks(node.content, inner);
      blocks.push(inner.join("\n"));
      continue;
    }
    if (BLOCK_NODE_TYPES.has(node.type)) {
      blocks.push(extractInlineText(node));
      continue;
    }
    if (Array.isArray(node.content)) {
      collectBlocks(node.content, blocks);
    } else if (typeof node.text === "string") {
      blocks.push(node.text);
    }
  }
}

export function extractProseTextAndWordCount(doc: TiptapDocument): {
  proseText: string;
  wordCount: number;
} {
  const blocks: string[] = [];
  collectBlocks(doc.content, blocks);
  const proseText = blocks.join("\n").replace(/\n+$/g, "");
  const trimmed = proseText.trim();
  const wordCount = trimmed.length === 0 ? 0 : trimmed.split(/\s+/).length;
  return { proseText, wordCount };
}
