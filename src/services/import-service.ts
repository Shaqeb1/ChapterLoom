import type Database from "better-sqlite3";
import { runImmediateTransaction } from "../db/connection.ts";
import { deriveDocumentState, validateTiptapDocument } from "../domain/document.ts";
import { badRequest, notFound } from "../domain/errors.ts";
import { assertValidOpaqueId, assertValidTitle, createOpaqueId } from "../domain/ids.ts";
import { extractProseTextAndWordCount, type TiptapDocument } from "../domain/tiptap.ts";
import { extractZipArchive } from "../domain/zip.ts";
import { createManuscriptRepository } from "../repositories/manuscript-repository.ts";
import { createManuscriptService } from "./manuscript-service.ts";

export type HeadingSplitMode = "h1_chapter_h2_scene" | "h1_scene";

export interface ImportedScenePreview {
  title: string;
  wordCount: number;
  excerpt: string;
  document: TiptapDocument;
}

export interface ImportedChapterPreview {
  title: string;
  scenes: ImportedScenePreview[];
}

export interface ManuscriptImportPreview {
  filename: string;
  format: "markdown" | "docx";
  headingMode: HeadingSplitMode;
  chapters: ImportedChapterPreview[];
  totalScenes: number;
  totalWords: number;
}

interface ParsedBlock {
  headingLevel: 0 | 1 | 2;
  text: string;
}

function decodeXmlEntities(raw: string): string {
  return raw
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)));
}

function parseDocxBlocks(buffer: Buffer): ParsedBlock[] {
  const entries = extractZipArchive(buffer, { maxEntries: 512, allowDirectories: true });
  const docData = entries.get("word/document.xml");
  if (!docData) {
    throw badRequest("DOCX archive is missing word/document.xml.");
  }
  const xml = docData.toString("utf8");
  const blocks: ParsedBlock[] = [];
  for (const pMatch of xml.matchAll(/<w:p\b[^>]*>([\s\S]*?)<\/w:p>/g)) {
    const inner = pMatch[1];
    const styleMatch = /<w:pStyle\b[^>]*w:val="([^"]+)"/i.exec(inner);
    const styleVal = styleMatch?.[1]?.toLowerCase() ?? "";
    const headingLevel: 0 | 1 | 2 =
      styleVal === "heading1" || styleVal === "heading 1" || styleVal === "title"
        ? 1
        : styleVal === "heading2" || styleVal === "heading 2"
          ? 2
          : 0;
    const runs: string[] = [];
    for (const tMatch of inner.matchAll(/<w:t\b[^>]*>([\s\S]*?)<\/w:t>/g)) {
      runs.push(decodeXmlEntities(tMatch[1]));
    }
    const text = runs.join("").trim();
    if (text) {
      blocks.push({ headingLevel, text });
    }
  }
  return blocks;
}

function parseMarkdownBlocks(raw: string): ParsedBlock[] {
  const lines = raw.replace(/\r\n/g, "\n").split("\n");
  const blocks: ParsedBlock[] = [];
  let paraBuffer: string[] = [];

  const flushPara = () => {
    const joined = paraBuffer.join(" ").trim();
    if (joined) blocks.push({ headingLevel: 0, text: joined });
    paraBuffer = [];
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) {
      flushPara();
      continue;
    }
    if (trimmed.startsWith("# ")) {
      flushPara();
      blocks.push({ headingLevel: 1, text: trimmed.slice(2).trim() });
    } else if (trimmed.startsWith("## ")) {
      flushPara();
      blocks.push({ headingLevel: 2, text: trimmed.slice(3).trim() });
    } else {
      paraBuffer.push(trimmed);
    }
  }
  flushPara();
  return blocks;
}

function toScenePreview(title: string, paragraphs: string[]): ImportedScenePreview {
  const cleanParas = paragraphs.filter((p) => p.trim().length > 0);
  const document: TiptapDocument = {
    type: "doc",
    content:
      cleanParas.length > 0
        ? cleanParas.map((text) => ({ type: "paragraph", content: [{ type: "text", text }] }))
        : [{ type: "paragraph" }],
  };
  const { proseText, wordCount } = extractProseTextAndWordCount(document);
  return {
    title: title.slice(0, 180) || "Untitled Scene",
    wordCount,
    excerpt: proseText.slice(0, 160),
    document,
  };
}

function buildHierarchyFromBlocks(
  blocks: ParsedBlock[],
  headingMode: HeadingSplitMode,
): ImportedChapterPreview[] {
  const chapters: ImportedChapterPreview[] = [];
  let currentChapter: ImportedChapterPreview | null = null;
  let currentSceneTitle = "Opening Scene";
  let currentParagraphs: string[] = [];

  const flushScene = () => {
    if (currentParagraphs.length === 0) {
      return;
    }
    if (!currentChapter) {
      currentChapter = { title: "Imported Chapter 1", scenes: [] };
      chapters.push(currentChapter);
    }
    currentChapter.scenes.push(toScenePreview(currentSceneTitle, currentParagraphs));
    currentParagraphs = [];
  };

  for (const block of blocks) {
    if (block.headingLevel === 1) {
      flushScene();
      if (headingMode === "h1_chapter_h2_scene") {
        currentChapter = { title: block.text.slice(0, 180) || "Imported Chapter", scenes: [] };
        chapters.push(currentChapter);
        currentSceneTitle = "Scene 1";
      } else {
        if (!currentChapter) {
          currentChapter = { title: "Imported Manuscript", scenes: [] };
          chapters.push(currentChapter);
        }
        currentSceneTitle = block.text.slice(0, 180) || "Untitled Scene";
      }
    } else if (block.headingLevel === 2) {
      flushScene();
      if (!currentChapter) {
        currentChapter = { title: "Imported Chapter 1", scenes: [] };
        chapters.push(currentChapter);
      }
      currentSceneTitle = block.text.slice(0, 180) || "Untitled Scene";
    } else {
      currentParagraphs.push(block.text);
    }
  }
  flushScene();

  if (chapters.length === 0) {
    chapters.push({
      title: "Imported Chapter 1",
      scenes: [toScenePreview("Opening Scene", [])],
    });
  }
  return chapters.filter((ch) => ch.scenes.length > 0);
}

export function createImportService(sqlite: Database.Database) {
  const repo = createManuscriptRepository(sqlite);
  const manuscript = createManuscriptService(sqlite);

  function parseFile(input: {
    filename: unknown;
    contentBase64: unknown;
    headingMode?: unknown;
  }): ManuscriptImportPreview {
    if (typeof input.filename !== "string" || !input.filename.trim()) {
      throw badRequest("filename is required.");
    }
    if (typeof input.contentBase64 !== "string" || !input.contentBase64) {
      throw badRequest("contentBase64 is required.");
    }
    const headingMode: HeadingSplitMode =
      input.headingMode === "h1_scene" ? "h1_scene" : "h1_chapter_h2_scene";
    const lower = input.filename.trim().toLowerCase();
    const buffer = Buffer.from(input.contentBase64, "base64");
    if (buffer.byteLength > 20 * 1024 * 1024) {
      throw badRequest("Import file exceeds 20MB limit.");
    }

    const format: "markdown" | "docx" = lower.endsWith(".docx") ? "docx" : "markdown";
    const blocks =
      format === "docx" ? parseDocxBlocks(buffer) : parseMarkdownBlocks(buffer.toString("utf8"));
    const chapters = buildHierarchyFromBlocks(blocks, headingMode);
    const totalScenes = chapters.reduce((sum, c) => sum + c.scenes.length, 0);
    const totalWords = chapters.reduce(
      (sum, c) => sum + c.scenes.reduce((sSum, sc) => sSum + sc.wordCount, 0),
      0,
    );
    return {
      filename: input.filename.trim(),
      format,
      headingMode,
      chapters,
      totalScenes,
      totalWords,
    };
  }

  return {
    preview(projectIdInput: unknown, input: { filename: unknown; contentBase64: unknown; headingMode?: unknown }) {
      const projectId = assertValidOpaqueId(projectIdInput, "projectId");
      if (!repo.getActiveProject(projectId)) {
        throw notFound("Project was not found.", { projectId });
      }
      return parseFile(input);
    },

    commit(
      projectIdInput: unknown,
      input: { filename: unknown; contentBase64: unknown; headingMode?: unknown; bookTitle?: unknown },
    ) {
      const projectId = assertValidOpaqueId(projectIdInput, "projectId");
      const preview = parseFile(input);
      const rawBookTitle =
        typeof input.bookTitle === "string" && input.bookTitle.trim()
          ? input.bookTitle.trim().slice(0, 180)
          : preview.filename.replace(/\.(md|markdown|txt|docx)$/i, "") || "Imported Book";
      const bookTitle = assertValidTitle(rawBookTitle, "bookTitle");

      const preparedChapters = preview.chapters.map((ch) => ({
        title: assertValidTitle(ch.title, "chapterTitle"),
        scenes: ch.scenes.map((sc) => ({
          title: assertValidTitle(sc.title, "sceneTitle"),
          docState: deriveDocumentState(validateTiptapDocument(sc.document)),
        })),
      }));

      let createdBookId = "";
      let createdChapters = 0;
      let createdScenes = 0;
      let firstSceneId: string | null = null;

      runImmediateTransaction(sqlite, () => {
        if (!repo.getActiveProject(projectId)) {
          throw notFound("Project was not found.", { projectId });
        }

        const now = new Date().toISOString();
        const createdBook = repo.insertBook({
          id: createOpaqueId("bk"),
          projectId,
          title: bookTitle,
          orderIndex: repo.getNextBookOrderIndex(projectId),
        });
        createdBookId = createdBook.id;

        preparedChapters.forEach((ch, chapterIdx) => {
          const chapter = repo.insertChapter({
            id: createOpaqueId("ch"),
            projectId,
            bookId: createdBook.id,
            title: ch.title,
            orderIndex: chapterIdx,
          });
          createdChapters += 1;

          ch.scenes.forEach((sc, sceneIdx) => {
            const sceneId = createOpaqueId("scn");
            const entryBoundaryId = createOpaqueId("bnd");
            const exitBoundaryId = createOpaqueId("bnd");
            const revisionId = createOpaqueId("rev");

            repo.insertSceneWithoutCurrentRevision({
              id: sceneId,
              projectId,
              chapterId: chapter.id,
              title: sc.title,
              orderIndex: sceneIdx,
              seriesOrder: null,
              updatedAt: now,
            });
            repo.insertSceneBoundary({
              id: entryBoundaryId,
              projectId,
              sceneId,
              kind: "entry",
            });
            repo.insertSceneBoundary({
              id: exitBoundaryId,
              projectId,
              sceneId,
              kind: "exit",
            });
            repo.insertInitialSceneRevision({
              id: revisionId,
              projectId,
              sceneId,
              documentJson: sc.docState.documentJson,
              proseText: sc.docState.proseText,
              contentHash: sc.docState.contentHash,
              wordCount: sc.docState.wordCount,
              reason: "import",
              createdAt: now,
            });
            repo.setSceneCurrentRevision(projectId, sceneId, revisionId, now);

            if (!firstSceneId) firstSceneId = sceneId;
            createdScenes += 1;
          });
        });

        repo.recomputeActiveSeriesOrder(projectId, now);
        repo.incrementProjectContextEpoch(projectId, now);
      });

      return {
        projectId,
        bookId: createdBookId,
        createdChapters,
        createdScenes,
        totalWords: preview.totalWords,
        firstSceneId,
        tree: manuscript.getProjectTree(projectId),
      };
    },
  };
}
