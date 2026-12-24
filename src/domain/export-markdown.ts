import type { TiptapDocument, TiptapMark, TiptapNode } from "./tiptap.ts";

export interface MarkdownExportOptions {
  includeAuthorNotes?: boolean;
}

const MARKER_LABELS: Record<string, string> = {
  plot_hole: "Plot Hole",
  research: "Research",
  dialogue_pass: "Dialogue Pass",
  cut_candidate: "Cut Candidate",
};

function applyTextMarks(text: string, marks?: TiptapMark[], options?: MarkdownExportOptions): string {
  if (!marks || marks.length === 0 || text.length === 0) {
    return text;
  }

  let output = text;
  const markTypes = new Set(marks.map((m) => m.type));

  if (markTypes.has("code")) {
    const backtickRuns = output.match(/`+/g) ?? [];
    const maxRun = backtickRuns.reduce((max, run) => Math.max(max, run.length), 0);
    const fence = "`".repeat(maxRun + 1);
    const needsPad = output.startsWith("`") || output.endsWith("`");
    output = needsPad ? `${fence} ${output} ${fence}` : `${fence}${output}${fence}`;
  }
  if (markTypes.has("underline")) {
    output = `<u>${output}</u>`;
  }
  if (markTypes.has("strike")) {
    output = `~~${output}~~`;
  }
  if (markTypes.has("italic")) {
    output = `*${output}*`;
  }
  if (markTypes.has("bold")) {
    output = `**${output}**`;
  }
  if (options?.includeAuthorNotes) {
    const marker = marks.find((m) => m.type === "authorMarker");
    if (marker) {
      const catKey = typeof marker.attrs?.category === "string" ? marker.attrs.category : "plot_hole";
      const label = MARKER_LABELS[catKey] ?? catKey;
      const note = typeof marker.attrs?.note === "string" ? marker.attrs.note.trim() : "";
      output = `${output} *([${label}${note ? `: ${note}` : ""}])*`;
    }
  }
  return output;
}

function renderInlineNodes(nodes?: TiptapNode[], options?: MarkdownExportOptions): string {
  if (!nodes || nodes.length === 0) {
    return "";
  }
  const parts: string[] = [];
  for (const node of nodes) {
    if (node.type === "text") {
      parts.push(applyTextMarks(typeof node.text === "string" ? node.text : "", node.marks, options));
    } else if (node.type === "hardBreak") {
      parts.push("  \n");
    } else if (Array.isArray(node.content)) {
      parts.push(renderInlineNodes(node.content, options));
    }
  }
  return parts.join("");
}

function renderListItem(
  item: TiptapNode,
  marker: string,
  indentLevel: number,
  options?: MarkdownExportOptions,
): string {
  const indent = "  ".repeat(indentLevel);
  const children = item.content ?? [];
  if (children.length === 0) {
    return `${indent}${marker}`;
  }

  const lines: string[] = [];
  children.forEach((child, idx) => {
    if (child.type === "bulletList" || child.type === "orderedList") {
      lines.push(renderList(child, indentLevel + 1, options));
    } else {
      const rendered = renderBlockNode(child, indentLevel, options).trimEnd();
      if (idx === 0) {
        lines.push(`${indent}${marker}${rendered}`);
      } else if (rendered.length > 0) {
        lines.push(`${indent}  ${rendered}`);
      }
    }
  });
  return lines.join("\n");
}

function renderList(listNode: TiptapNode, indentLevel = 0, options?: MarkdownExportOptions): string {
  const items = (listNode.content ?? []).filter((c) => c.type === "listItem");
  const isOrdered = listNode.type === "orderedList";
  const rawStart = listNode.attrs?.start;
  const start = typeof rawStart === "number" && Number.isInteger(rawStart) && rawStart >= 1 ? rawStart : 1;

  return items
    .map((item, index) => {
      const marker = isOrdered ? `${start + index}. ` : "- ";
      return renderListItem(item, marker, indentLevel, options);
    })
    .join("\n");
}

function renderBlockNode(node: TiptapNode, indentLevel = 0, options?: MarkdownExportOptions): string {
  switch (node.type) {
    case "sceneBeat": {
      if (!options?.includeAuthorNotes) return "";
      const summary = typeof node.attrs?.summary === "string" ? node.attrs.summary.trim() : "";
      if (!summary) return "";
      const status = typeof node.attrs?.status === "string" ? node.attrs.status : "planned";
      return `> *[Beat · ${status}] ${summary}*`;
    }
    case "paragraph":
      return renderInlineNodes(node.content, options);
    case "heading": {
      const rawLevel = node.attrs?.level;
      const level = typeof rawLevel === "number" && rawLevel >= 1 && rawLevel <= 6 ? rawLevel : 1;
      const text = renderInlineNodes(node.content, options);
      return `${"#".repeat(level)} ${text}`.trimEnd();
    }
    case "blockquote": {
      const inner = (node.content ?? []).map((child) => renderBlockNode(child, indentLevel, options)).join("\n\n");
      return inner
        .split("\n")
        .map((line) => (line.length > 0 ? `> ${line}` : ">"))
        .join("\n");
    }
    case "codeBlock": {
      const lang = typeof node.attrs?.language === "string" ? node.attrs.language.trim() : "";
      const rawCode = (node.content ?? [])
        .map((c) => (typeof c.text === "string" ? c.text : ""))
        .join("");
      const fence = rawCode.includes("```") ? "````" : "```";
      return `${fence}${lang}\n${rawCode}\n${fence}`;
    }
    case "bulletList":
    case "orderedList":
      return renderList(node, indentLevel, options);
    case "horizontalRule":
      return "* * *";
    default:
      if (Array.isArray(node.content)) {
        return node.content.map((child) => renderBlockNode(child, indentLevel, options)).join("\n\n");
      }
      return typeof node.text === "string" ? node.text : "";
  }
}

export function renderTiptapDocumentToMarkdown(doc: TiptapDocument, options?: MarkdownExportOptions): string {
  const renderedBlocks = doc.content
    .map((node) => renderBlockNode(node, 0, options))
    .filter((block) => block.trim().length > 0);
  return renderedBlocks.join("\n\n").trimEnd();
}

export interface MarkdownExportSceneInput {
  id: string;
  title: string;
  seriesOrder: number | null;
  document: TiptapDocument;
}

export interface MarkdownExportChapterInput {
  id: string;
  title: string;
  scenes: MarkdownExportSceneInput[];
}

export interface MarkdownExportBookInput {
  id: string;
  title: string;
  chapters: MarkdownExportChapterInput[];
}

export function renderProjectToMarkdown(input: {
  title: string;
  genre: string;
  books: MarkdownExportBookInput[];
  includeAuthorNotes?: boolean;
}): string {
  const lines: string[] = [`# ${input.title}`];
  if (input.genre.trim().length > 0) {
    lines.push("");
    lines.push(`*Genre: ${input.genre.trim()}*`);
  }

  let renderedSceneCount = 0;

  for (const book of input.books) {
    lines.push("");
    lines.push(`## ${book.title}`);

    for (const chapter of book.chapters) {
      lines.push("");
      lines.push(`### ${chapter.title}`);

      for (const scene of chapter.scenes) {
        if (renderedSceneCount > 0) {
          lines.push("");
          lines.push("---");
        }
        renderedSceneCount += 1;
        lines.push("");
        lines.push(`#### ${scene.title}`);

        const body = renderTiptapDocumentToMarkdown(scene.document, {
          includeAuthorNotes: input.includeAuthorNotes,
        });
        if (body.length > 0) {
          lines.push("");
          lines.push(body);
        }
      }
    }
  }

  lines.push("");
  return lines.join("\n");
}
