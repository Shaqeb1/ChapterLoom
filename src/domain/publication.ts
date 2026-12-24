import type { TiptapDocument, TiptapNode } from "./tiptap.ts";
import { badRequest } from "./errors.ts";

export const defaults = {
  author: "", title: "", style: "submission", separator: "#", numbered: false, titlePage: true,
};
export type Format = typeof defaults;
export function parseFormat(input: Partial<Format>): Format {
  const {author, title, style, separator, numbered, titlePage} = {...defaults, ...input};
  if ([author,title].some(s => typeof s !== "string" || s.length > 200 || /[\x00-\x1f]/.test(s)) ||
      !["submission","reading"].includes(style) || !["#", "* * *", "◆"].includes(separator) ||
      typeof numbered !== "boolean" || typeof titlePage !== "boolean") throw badRequest("Invalid publication settings.");
  return {author:author.trim(), title:title.trim(), style, separator, numbered, titlePage};
}

export interface Run { text: string; marks: string[] }
export interface Block { kind: string; runs: Run[] }
export interface ProofScene {
  id: string; title: string; status: string; words: number; flags: string[]; blocks: Block[];
}
export interface Proof {
  title: string; version: string;
  chapters: { id: string; title: string; book: string; scenes: ProofScene[] }[];
}

// Only carry printable text and supported styles. Never pass marker attributes to renderers.
export function compileScene(doc: TiptapDocument) {
  const blocks: Block[] = [];
  const flags = new Set<string>();
  function walk(node: TiptapNode, quote = false, prefix = "") {
    const children = node.content ?? [];
    switch (node.type) {
      case "sceneBeat": return;
      case "horizontalRule": blocks.push({kind:"rule", runs:[]}); return;
      case "bulletList":
      case "orderedList":
        children.forEach((item,i) => walk(item, quote, node.type === "bulletList" ? "• " : (Number(node.attrs?.start ?? 1)+i) + ". "));
        return;
      case "listItem":
      case "blockquote":
        children.forEach((child,i) => walk(child, quote || node.type === "blockquote", i ? "" : prefix));
        return;
    }
    const runs: Run[] = prefix ? [{text: prefix, marks: []}] : [];
    for (const child of children) {
      const marks: string[] = [];
      for (const mark of child.marks ?? []) {
        if (mark.type === "authorMarker") flags.add(String(mark.attrs?.category).replaceAll("_"," "));
        else marks.push(mark.type);
      }
      runs.push({text: child.type === "hardBreak" ? "\n" : child.text ?? "", marks});
    }
    blocks.push({kind: quote ? "quote" : node.type, runs});
  }
  doc.content.forEach(node => walk(node));
  const printable = blocks.some(b => b.runs.some(r => r.text.trim()));
  return {blocks: printable ? blocks : [], flags: [...flags]};
}

export function chaptersForPrint(proof: Proof, format: Format) {
  return proof.chapters.map(ch => ({...ch, scenes:ch.scenes.filter(s => s.blocks.length)}))
    .filter(ch => ch.scenes.length)
    .map((ch,index) => ({...ch, title:format.numbered ? "Chapter " + (index + 1) : ch.title}));
}

export function escapeXml(text: string) {
  return text.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/g,"\uFFFD")
    .replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;").replaceAll('"',"&quot;");
}

export function htmlBlock(block: Block) {
  if (block.kind === "rule") return "<hr/>";
  const tag = block.kind === "heading" ? "h2" : block.kind === "quote" ? "blockquote" : block.kind === "codeBlock" ? "pre" : "p";
  const body = block.runs.map(run => {
    let text = escapeXml(run.text).replaceAll("\n","<br/>");
    for (const [mark,el] of Object.entries({bold:"strong",italic:"em",underline:"u",strike:"s",code:"code"})) {
      if (run.marks.includes(mark)) text = "<"+el+">"+text+"</"+el+">";
    }
    return text;
  }).join("");
  return "<"+tag+">"+(body || "<br/>")+"</"+tag+">";
}

export function wordParagraphs(proof: Proof, format: Format) {
  const submission = format.style === "submission";
  const font = submission ? "Times New Roman" : "Georgia";
  function paragraph(runs: Run[], type: string) {
    const center = ["title","author","chapter","break","heading"].includes(type);
    const heading = ["title","chapter","heading"].includes(type);
    const size = type === "title" ? 40 : heading ? 32 : 24;
    const parts = runs.map(({text,marks}) => {
      const face = marks.includes("code") || type === "codeBlock" ? "Courier New" : font;
      const props = '<w:rFonts w:ascii="'+face+'" w:hAnsi="'+face+'"/>' +
        (heading || marks.includes("bold") ? "<w:b/>" : "") + (marks.includes("italic") ? "<w:i/>" : "") +
        (marks.includes("strike") ? "<w:strike/>" : "") + '<w:sz w:val="'+size+'"/>' +
        (marks.includes("underline") ? '<w:u w:val="single"/>' : "");
      const body = escapeXml(text).replaceAll("\n",'</w:t><w:br/><w:t xml:space="preserve">');
      return '<w:r><w:rPr>'+props+'</w:rPr><w:t xml:space="preserve">'+body+'</w:t></w:r>';
    }).join("");
    const before = type === "title" ? 3600 : type === "chapter" ? 960 : 0;
    const props = (type === "chapter" && (format.titlePage || paragraphs.length) ? "<w:pageBreakBefore/>" : "") +
      '<w:spacing w:before="'+before+'" w:after="'+(heading ? 360 : 0)+'" w:line="'+(submission ? 480 : 348)+'" w:lineRule="auto"/>' +
      (center ? '<w:jc w:val="center"/>' : type === "quote" ? '<w:ind w:left="720" w:right="720"/>' :
        type === "paragraph" ? '<w:ind w:firstLine="'+(submission ? 720 : 360)+'"/>' : "") +
      (type === "chapter" ? '<w:outlineLvl w:val="0"/>' : "");
    return "<w:p><w:pPr>"+props+"</w:pPr>"+parts+"</w:p>";
  }
  const paragraphs: string[] = [];
  const line = (text:string, kind:string) => paragraphs.push(paragraph([{text,marks:[]}],kind));
  if (format.titlePage) {
    line(format.title || proof.title, "title");
    if (format.author) line(format.author,"author");
  }
  for (const ch of chaptersForPrint(proof,format)) {
    line(ch.title,"chapter");
    ch.scenes.forEach((scene,i) => {
      if (i) line(format.separator,"break");
      for (const block of scene.blocks) {
        if (block.kind === "rule") line("―","break");
        else paragraphs.push(paragraph(block.runs,block.kind));
      }
    });
  }
  return paragraphs;
}
