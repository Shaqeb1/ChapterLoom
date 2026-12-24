import type Database from "better-sqlite3";
import { runImmediateTransaction } from "../db/connection.ts";
import {
  readAppliedMigrationsLedger,
  readMigrationsFromDirectory,
  verifyDatabaseHealth,
} from "../db/sqlite-snapshot.ts";
import {
  deriveDocumentState,
  validateTiptapDocument,
  type TiptapDocument,
} from "../domain/document.ts";
import { renderProjectToMarkdown } from "../domain/export-markdown.ts";
import { createHash } from "node:crypto";
import { chaptersForPrint, compileScene, escapeXml, htmlBlock, parseFormat, wordParagraphs, type Format, type Proof } from "../domain/publication.ts";
import { createZipArchive } from "../domain/zip.ts";
import {
  badRequest,
  incompatibleSchema,
  notFound,
  stateConflict,
} from "../domain/errors.ts";
import {
  assertOptionalAttributeValue,
  assertOptionalColorTag,
  assertOptionalSynopsis,
  assertValidEntityKind,
  assertValidOpaqueId,
  assertValidSceneBeatStatus,
  assertValidSceneStatus,
  assertValidTitle,
  type EntityKind,
  type SceneBeatStatus,
  type SceneStatus,
} from "../domain/ids.ts";
import { createManuscriptRepository } from "../repositories/manuscript-repository.ts";

export const PORTABLE_EXPORT_FORMAT_VERSION = "novel-studio.export.v1";
export const EXPORT_APP_VERSION = "0.1.0";

export interface PortableProjectExportV1 {
  formatVersion: typeof PORTABLE_EXPORT_FORMAT_VERSION;
  exportedAt: string;
  appVersion: string;
  schemaMigrations: Array<{ version: string; checksum: string }>;
  project: {
    id: string;
    title: string;
    genre: string;
    authorStyleNotes: string;
    defaultContextMode: string;
    contextEpoch: number;
    canonRevision: number;
    createdAt: string;
    updatedAt: string;
    deletedAt: string | null;
  };
  projectStartBoundaryId: string;
  books: Array<{
    id: string;
    title: string;
    orderIndex: number;
    deletedAt: string | null;
  }>;
  chapters: Array<{
    id: string;
    bookId: string;
    title: string;
    orderIndex: number;
    authorNotes: string;
    deletedAt: string | null;
  }>;
  scenes: Array<{
    id: string;
    chapterId: string;
    title: string;
    orderIndex: number;
    seriesOrder: number | null;
    povEntityId: string | null;
    authorBeats: string;
    worldEntryId: string | null;
    worldExitId: string | null;
    currentRevisionId: string;
    entryBoundaryId: string;
    exitBoundaryId: string;
    status: SceneStatus;
    colorTag: string | null;
    synopsis?: string;
    updatedAt: string;
    deletedAt: string | null;
  }>;
  revisions: Array<{
    id: string;
    sceneId: string;
    parentRevisionId: string | null;
    document: TiptapDocument;
    proseText: string;
    contentHash: string;
    wordCount: number;
    reason: "initial" | "autosave" | "snapshot" | "restore" | "import" | "ai_accepted";
    createdAt: string;
  }>;
  entities: Array<{
    id: string;
    kind: EntityKind;
    authorLabel: string;
    authorNotes: string;
    deletedAt: string | null;
  }>;
  sceneEntities: Array<{
    sceneId: string;
    entityId: string;
    attachedBy: "author" | "detected";
  }>;
  worldTimePoints: Array<{
    id: string;
    ordinal: number;
    label: string;
  }>;
  entityAliases?: Array<{
    id: string;
    entityId: string;
    alias: string;
    createdAt: string;
  }>;
  entityAttributes?: Array<{
    id: string;
    entityId: string;
    attrKey: string;
    attrValue: string;
    sortOrder: number;
  }>;
  sceneBeats?: Array<{
    id: string;
    sceneId: string;
    ordinal: number;
    summary: string;
    status: SceneBeatStatus;
    worldTimePointId: string | null;
    createdAt: string;
  }>;
  writingSessions?: Array<{
    id: string;
    sessionDate: string;
    wordsAdded: number;
    wordsDeleted: number;
    durationSeconds: number;
    createdAt: string;
    updatedAt: string;
  }>;
  snippets?: Array<{
    id: string;
    title: string;
    contentMd: string;
    tagsJson: string;
    category?: string;
    source?: string;
    pinned?: boolean;
    createdAt: string;
    updatedAt: string;
  }>;
  promptTemplates?: Array<{
    id: string;
    name: string;
    defaultMode: string;
    targetOutput: string;
    systemPrompt: string;
    userTemplate: string;
    isBuiltin: boolean;
    sortOrder: number;
    createdAt: string;
    updatedAt: string;
  }>;
  canon: {
    commits: Array<{
      id: string;
      revision: number;
      action: string;
      message: string;
      idempotencyKey: string;
      createdAt: string;
    }>;
    versions: Array<{
      id: string;
      logicalId: string;
      versionNo: number;
      kind: string;
      subjectEntityId: string | null;
      predicate: string;
      objectEntityId: string | null;
      targetVersionId: string | null;
      valueJson: string;
      temporalMode: string;
      worldFromId: string | null;
      worldToId: string | null;
      revealBoundaryId: string;
      hideBoundaryId: string | null;
      audience: string;
      sourceRevisionId: string | null;
      commitId: string;
      createdAt: string;
    }>;
    heads: Array<{
      logicalId: string;
      versionId: string;
      lifecycle: string;
      freshness: string;
      updatedCommitId: string;
    }>;
    evidence: Array<{
      id: string;
      canonVersionId: string;
      sourceRevisionId: string;
      startUtf16: number;
      endUtf16: number;
      quote: string;
    }>;
    dependencies: Array<{
      versionId: string;
      dependsOnVersionId: string;
    }>;
    eventParticipants: Array<{
      eventVersionId: string;
      entityId: string;
      role: string;
    }>;
    contextPassages: Array<{
      id: string;
      sourceRevisionId: string;
      text: string;
      kind: string;
      audience: string;
      povEntityId: string | null;
      revealBoundaryId: string;
      coversThroughBoundaryId: string;
      worldThroughId: string | null;
      approval: string;
      freshness: string;
      createdAt: string;
    }>;
    passageDependencies: Array<{
      passageId: string;
      canonVersionId: string;
    }>;
    passageSources?: Array<{
      passageId: string;
      sceneId: string;
      sceneRevisionId: string;
    }>;
  };
  provenance: {
    extractionRuns: Array<{
      id: string;
      sourceRevisionId: string;
      sourceHash: string;
      contextEpoch: number;
      providerId: string;
      modelId: string;
      schemaVersion: string;
      promptVersion: string;
      idempotencyKey: string;
      status: string;
      coverageJson: string;
      createdAt: string;
    }>;
    extractionItems: Array<{
      id: string;
      runId: string;
      proposalKey: string;
      kind: string;
      payloadJson: string;
      status: string;
      reviewNote: string;
      approvedCommitId: string | null;
      reviewedAt: string | null;
    }>;
    extractionItemHistory?: Array<{ id: string; itemId: string; action: string; payloadJson: string; status: string; reviewNote: string; createdAt: string }>;
  };
}

export function toSafeDownloadFilename(title: string, suffix: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  return `${slug || "manuscript"}${suffix}`;
}

export function extractSemanticExportSignature(payload: PortableProjectExportV1): Omit<PortableProjectExportV1, "exportedAt"> {
  const { exportedAt: _ignored, ...semanticRest } = payload;
  return semanticRest;
}

function topologicallySortRevisions<
  T extends { id: string; sceneId: string; parentRevisionId: string | null },
>(revisions: T[]): T[] {
  const byScene = new Map<string, T[]>();
  for (const rev of revisions) {
    const arr = byScene.get(rev.sceneId) ?? [];
    arr.push(rev);
    byScene.set(rev.sceneId, arr);
  }

  const ordered: T[] = [];
  for (const [sceneId, sceneRevs] of byScene.entries()) {
    const byId = new Map(sceneRevs.map((r) => [r.id, r]));
    const visited = new Set<string>();
    const visiting = new Set<string>();

    const visit = (rev: T) => {
      if (visited.has(rev.id)) return;
      if (visiting.has(rev.id)) {
        throw badRequest(`Cycle detected in scene_revisions parentRevisionId chain for scene ${sceneId}.`);
      }
      visiting.add(rev.id);
      if (rev.parentRevisionId !== null) {
        const parent = byId.get(rev.parentRevisionId);
        if (!parent) {
          throw badRequest(
            `Revision "${rev.id}" references missing or cross-scene parent "${rev.parentRevisionId}".`,
          );
        }
        visit(parent);
      }
      visiting.delete(rev.id);
      visited.add(rev.id);
      ordered.push(rev);
    };

    for (const rev of sceneRevs) {
      visit(rev);
    }
  }
  return ordered;
}

function topologicallySortCanonVersions<
  T extends { id: string; targetVersionId: string | null },
>(versions: T[]): T[] {
  const byId = new Map(versions.map((v) => [v.id, v]));
  const visited = new Set<string>();
  const visiting = new Set<string>();
  const ordered: T[] = [];

  const visit = (ver: T) => {
    if (visited.has(ver.id)) return;
    if (visiting.has(ver.id)) {
      throw badRequest(`Cycle detected in canon_versions targetVersionId chain at "${ver.id}".`);
    }
    visiting.add(ver.id);
    if (ver.targetVersionId !== null) {
      const target = byId.get(ver.targetVersionId);
      if (!target) {
        throw badRequest(
          `Canon version "${ver.id}" references missing targetVersionId "${ver.targetVersionId}".`,
        );
      }
      visit(target);
    }
    visiting.delete(ver.id);
    visited.add(ver.id);
    ordered.push(ver);
  };

  for (const ver of versions) {
    visit(ver);
  }
  return ordered;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function createExportService(sqlite: Database.Database) {
  const repo = createManuscriptRepository(sqlite);

  function publicationProof(projectIdInput: unknown, expectedVersion?: string): Proof {
    const projectId = assertValidOpaqueId(projectIdInput,"projectId");
    return sqlite.transaction(() => {
      const project = repo.getActiveProject(projectId);
      if (!project) throw notFound("Project was not found.");
      const rows = sqlite.prepare(`
        SELECT b.title AS book, c.id AS chapterId, c.title AS chapterTitle,
               s.id, s.title, s.status, r.id AS revision, r.document_json AS doc, r.word_count AS words
        FROM books b JOIN chapters c ON c.book_id=b.id AND c.project_id=b.project_id
        JOIN scenes s ON s.chapter_id=c.id AND s.project_id=c.project_id
        LEFT JOIN scene_revisions r ON r.id=s.current_revision_id AND r.project_id=s.project_id AND r.scene_id=s.id
        WHERE b.project_id=? AND b.deleted_at IS NULL AND c.deleted_at IS NULL AND s.deleted_at IS NULL
        ORDER BY b.order_index, c.order_index, s.order_index`).all(projectId) as Array<{
          book:string; chapterId:string; chapterTitle:string; id:string; title:string;
          status:string; revision:string; doc:string; words:number;
        }>;
      const version = createHash("sha256").update(JSON.stringify([projectId,project.title,
        rows.map(r => [r.chapterId,r.chapterTitle,r.id,r.revision,r.status,r.title])])).digest("hex");
      if (expectedVersion !== undefined && expectedVersion !== version)
        throw stateConflict("The manuscript changed. Refresh the preview before exporting.");
      const chapters: Proof["chapters"] = [];
      for (const row of rows) {
        if (!row.revision) throw stateConflict("A scene has no saved revision.");
        let chapter = chapters.at(-1);
        if (chapter?.id !== row.chapterId) {
          chapter = {id: row.chapterId, title: row.chapterTitle, book: row.book, scenes:[]};
          chapters.push(chapter);
        }
        chapter.scenes.push({id:row.id,title:row.title,status:row.status,words:row.words,
          ...compileScene(validateTiptapDocument(JSON.parse(row.doc)))});
      }
      return {title:project.title,version,chapters};
    })();
  }

  return {
    publicationProof,
    exportProjectMarkdown(
      projectIdInput: unknown,
      options: { includeAuthorNotes?: boolean } = {},
    ): {
      projectId: string;
      title: string;
      filename: string;
      contentType: string;
      markdown: string;
    } {
      const projectId = assertValidOpaqueId(projectIdInput, "projectId");
      const project = repo.getActiveProject(projectId);
      if (!project) {
        throw notFound("Project was not found.", { projectId });
      }

      const books = repo
        .listProjectBooks(project.id)
        .filter((b) => b.deletedAt === null)
        .sort((a, b) => a.orderIndex - b.orderIndex || a.id.localeCompare(b.id, "en"));
      const activeBookIds = new Set(books.map((b) => b.id));

      const chapters = repo
        .listProjectChapters(project.id)
        .filter((c) => c.deletedAt === null && activeBookIds.has(c.bookId))
        .sort((a, b) => a.orderIndex - b.orderIndex || a.id.localeCompare(b.id, "en"));
      const activeChapterIds = new Set(chapters.map((c) => c.id));

      const scenes = repo
        .listProjectScenes(project.id)
        .filter((s) => s.deletedAt === null && activeChapterIds.has(s.chapterId))
        .sort(
          (a, b) =>
            (a.seriesOrder ?? Number.MAX_SAFE_INTEGER) - (b.seriesOrder ?? Number.MAX_SAFE_INTEGER) ||
            a.orderIndex - b.orderIndex ||
            a.id.localeCompare(b.id, "en"),
        );

      const scenesByChapter = new Map<string, typeof scenes>();
      for (const sc of scenes) {
        const list = scenesByChapter.get(sc.chapterId) ?? [];
        list.push(sc);
        scenesByChapter.set(sc.chapterId, list);
      }

      const chaptersByBook = new Map<string, typeof chapters>();
      for (const ch of chapters) {
        const list = chaptersByBook.get(ch.bookId) ?? [];
        list.push(ch);
        chaptersByBook.set(ch.bookId, list);
      }

      const markdown = renderProjectToMarkdown({
        title: project.title,
        genre: project.genre,
        includeAuthorNotes: options.includeAuthorNotes,
        books: books.map((book) => ({
          id: book.id,
          title: book.title,
          chapters: (chaptersByBook.get(book.id) ?? []).map((chapter) => ({
            id: chapter.id,
            title: chapter.title,
            scenes: (scenesByChapter.get(chapter.id) ?? [])
              .slice()
              .sort((a, b) => a.orderIndex - b.orderIndex || a.id.localeCompare(b.id, "en"))
              .map((scene) => {
                if (!scene.currentRevisionId) {
                  throw notFound("Scene has no current revision for Markdown export.", { sceneId: scene.id });
                }
                const rev = repo.getSceneRevision(project.id, scene.id, scene.currentRevisionId);
                if (!rev) {
                  throw notFound("Current scene revision is missing.", {
                    sceneId: scene.id,
                    revisionId: scene.currentRevisionId,
                  });
                }
                const parsedDoc = validateTiptapDocument(JSON.parse(rev.documentJson));
                return {
                  id: scene.id,
                  title: scene.title,
                  seriesOrder: scene.seriesOrder,
                  document: parsedDoc,
                };
              }),
          })),
        })),
      });

      return {
        projectId: project.id,
        title: project.title,
        filename: toSafeDownloadFilename(project.title, ".md"),
        contentType: "text/markdown; charset=utf-8",
        markdown,
      };
    },

    exportProjectDocx(projectIdInput: unknown, options: Partial<Format> = {}, expectedVersion?: string) {
      const proof = publicationProof(projectIdInput, expectedVersion);
      const format = parseFormat(options);
      const title = format.title || proof.title;
      const projectId = assertValidOpaqueId(projectIdInput, "projectId");
      const paragraphs = wordParagraphs(proof,format);
      const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`;
      const rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;
      const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    ${paragraphs.join("\n    ")}
    <w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr>
  </w:body>
</w:document>`;

      const buffer = createZipArchive([
        { name: "[Content_Types].xml", data: Buffer.from(contentTypes, "utf8") },
        { name: "_rels/.rels", data: Buffer.from(rels, "utf8") },
        { name: "word/document.xml", data: Buffer.from(documentXml, "utf8") },
      ]);
      return {
        projectId,
        title,
        filename: toSafeDownloadFilename(title, ".docx"),
        contentType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        buffer,
      };
    },

    exportProjectEpub(projectIdInput: unknown, options: Partial<Format> = {}, expectedVersion?: string) {
      const proof = publicationProof(projectIdInput, expectedVersion);
      const format = parseFormat(options);
      const title = format.title || proof.title;
      const projectId = assertValidOpaqueId(projectIdInput, "projectId");
      const xhtmlEscape = escapeXml;
      const entries: Array<{ name: string; data: Buffer }> = [
        { name: "mimetype", data: Buffer.from("application/epub+zip", "utf8") },
        {
          name: "META-INF/container.xml",
          data: Buffer.from(
            `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>`,
            "utf8",
          ),
        },
      ];

      const chapterFiles: Array<{ id: string; href: string; title: string }> = [];
      function addPage(id:string, label:string, content:string) {
        const href = id+".xhtml";
        chapterFiles.push({id,href,title:label});
        const style = format.style === "reading" ? "1.45" : "2";
        const page = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml"><head><title>${xhtmlEscape(label)}</title>
<style>body{line-height:${style}}h1,.center{text-align:center;text-indent:0}p{margin:0;text-indent:1.5em}pre{white-space:pre-wrap}</style>
</head><body>${content}</body></html>`;
        entries.push({name:"OEBPS/"+href,data:Buffer.from(page,"utf8")});
      }
      if (format.titlePage) addPage("title", title, "<h1>"+xhtmlEscape(title)+"</h1>"+
        (format.author ? '<p class="center">'+xhtmlEscape(format.author)+"</p>" : ""));
      chaptersForPrint(proof, format).forEach((chapter,i) => {
        const body = chapter.scenes.map(scene => scene.blocks.map(htmlBlock).join("\n"))
          .join('<div class="center">'+xhtmlEscape(format.separator)+'</div>');
        addPage("chapter-"+(i+1), chapter.title, "<h1>"+xhtmlEscape(chapter.title)+"</h1>"+body);
      });

      const navItems = chapterFiles.map((f) => `<li><a href="${f.href}">${xhtmlEscape(f.title)}</a></li>`).join("\n");
      entries.push({
        name: "OEBPS/nav.xhtml",
        data: Buffer.from(
          `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">
<head><title>Table of Contents</title></head>
<body><nav epub:type="toc"><h1>${xhtmlEscape(title)}</h1><ol>${navItems}</ol></nav></body></html>`,
          "utf8",
        ),
      });

      const manifestItems = [
        `<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>`,
        ...chapterFiles.map((f) => `<item id="${f.id}" href="${f.href}" media-type="application/xhtml+xml"/>`),
      ].join("\n    ");
      const spineItems = chapterFiles.map((f) => `<itemref idref="${f.id}"/>`).join("\n    ");
      entries.push({
        name: "OEBPS/content.opf",
        data: Buffer.from(
          `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/opf/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">${xhtmlEscape(projectId)}</dc:identifier>
    <dc:title>${xhtmlEscape(title)}</dc:title>
    <dc:language>en</dc:language>
    ${format.author ? "<dc:creator>"+xhtmlEscape(format.author)+"</dc:creator>" : ""}
    <meta property="dcterms:modified">${new Date().toISOString().slice(0,19)}Z</meta>
  </metadata>
  <manifest>
    ${manifestItems}
  </manifest>
  <spine>
    ${spineItems}
  </spine>
</package>`,
          "utf8",
        ),
      });

      return {
        projectId,
        title,
        filename: toSafeDownloadFilename(title, ".epub"),
        contentType: "application/epub+zip",
        buffer: createZipArchive(entries),
      };
    },

    exportProjectPortableJson(projectIdInput: unknown): {
      projectId: string;
      title: string;
      filename: string;
      contentType: string;
      payload: PortableProjectExportV1;
    } {
      const projectId = assertValidOpaqueId(projectIdInput, "projectId");

      const readSnapshot = sqlite.transaction(() => {
        const project = repo.getActiveProject(projectId);
        if (!project) {
          throw notFound("Project was not found.", { projectId });
        }

        const startBoundary = repo.getProjectStartBoundary(project.id);
        if (!startBoundary) {
          throw notFound("Project start anchor is missing.", { projectId: project.id });
        }

        const schemaMigrations = readAppliedMigrationsLedger(sqlite).map((m) => ({
          version: m.version,
          checksum: m.checksum,
        }));

        const allBoundaries = repo.listProjectBoundaries(project.id);
        const boundaryByScene = new Map<string, { entry?: string; exit?: string }>();
        for (const b of allBoundaries) {
          if (!b.sceneId) continue;
          const pair = boundaryByScene.get(b.sceneId) ?? {};
          if (b.kind === "entry") pair.entry = b.id;
          else if (b.kind === "exit") pair.exit = b.id;
          boundaryByScene.set(b.sceneId, pair);
        }

        const bookRows = repo
          .listProjectBooks(project.id)
          .slice()
          .sort((a, b) => a.orderIndex - b.orderIndex || a.id.localeCompare(b.id, "en"));

        const chapterRows = repo
          .listProjectChapters(project.id)
          .slice()
          .sort(
            (a, b) =>
              a.bookId.localeCompare(b.bookId, "en") ||
              a.orderIndex - b.orderIndex ||
              a.id.localeCompare(b.id, "en"),
          );

        const sceneRows = repo
          .listProjectScenes(project.id)
          .slice()
          .sort(
            (a, b) =>
              (a.seriesOrder ?? Number.MAX_SAFE_INTEGER) - (b.seriesOrder ?? Number.MAX_SAFE_INTEGER) ||
              a.chapterId.localeCompare(b.chapterId, "en") ||
              a.orderIndex - b.orderIndex ||
              a.id.localeCompare(b.id, "en"),
          );

        const rawRevisions = sqlite
          .prepare(
            `SELECT id, scene_id, parent_revision_id, document_json, prose_text, content_hash, word_count, reason, created_at
             FROM scene_revisions
             WHERE project_id = ?
             ORDER BY created_at ASC, rowid ASC, id ASC`,
          )
          .all(project.id) as Array<{
          id: string;
          scene_id: string;
          parent_revision_id: string | null;
          document_json: string;
          prose_text: string;
          content_hash: string;
          word_count: number;
          reason: string;
          created_at: string;
        }>;

        const entityRows = sqlite
          .prepare(
            `SELECT id, kind, author_label, author_notes, deleted_at
             FROM entities
             WHERE project_id = ?
             ORDER BY kind ASC, author_label COLLATE NOCASE ASC, id ASC`,
          )
          .all(project.id) as Array<{
          id: string;
          kind: string;
          author_label: string;
          author_notes: string;
          deleted_at: string | null;
        }>;

        const sceneEntityRows = sqlite
          .prepare(
            `SELECT scene_id, entity_id, attached_by
             FROM scene_entities
             WHERE project_id = ?
             ORDER BY scene_id ASC, entity_id ASC`,
          )
          .all(project.id) as Array<{
          scene_id: string;
          entity_id: string;
          attached_by: string;
        }>;

        const worldTimePoints = sqlite
          .prepare(
            `SELECT id, ordinal, label
             FROM world_time_points
             WHERE project_id = ?
             ORDER BY ordinal ASC, id ASC`,
          )
          .all(project.id) as Array<{ id: string; ordinal: number; label: string }>;

        const entityAliases = repo.listProjectEntityAliases(project.id);
        const entityAttributes = repo.listProjectEntityAttributes(project.id);
        const sceneBeats = repo.listProjectSceneBeats(project.id);

        const canonCommits = sqlite
          .prepare(
            `SELECT id, revision, action, message, idempotency_key, created_at
             FROM canon_commits WHERE project_id = ? ORDER BY revision ASC, id ASC`,
          )
          .all(project.id) as Array<{
          id: string;
          revision: number;
          action: string;
          message: string;
          idempotency_key: string;
          created_at: string;
        }>;

        const canonVersions = sqlite
          .prepare(
            `SELECT id, logical_id, version_no, kind, subject_entity_id, predicate, object_entity_id,
                    target_version_id, value_json, temporal_mode, world_from_id, world_to_id,
                    reveal_boundary_id, hide_boundary_id, audience, source_revision_id, commit_id, created_at
             FROM canon_versions WHERE project_id = ? ORDER BY created_at ASC, rowid ASC, id ASC`,
          )
          .all(project.id) as Array<{
          id: string;
          logical_id: string;
          version_no: number;
          kind: string;
          subject_entity_id: string | null;
          predicate: string;
          object_entity_id: string | null;
          target_version_id: string | null;
          value_json: string;
          temporal_mode: string;
          world_from_id: string | null;
          world_to_id: string | null;
          reveal_boundary_id: string;
          hide_boundary_id: string | null;
          audience: string;
          source_revision_id: string | null;
          commit_id: string;
          created_at: string;
        }>;

        const canonHeads = sqlite
          .prepare(
            `SELECT logical_id, version_id, lifecycle, freshness, updated_commit_id
             FROM canon_heads WHERE project_id = ? ORDER BY logical_id ASC`,
          )
          .all(project.id) as Array<{
          logical_id: string;
          version_id: string;
          lifecycle: string;
          freshness: string;
          updated_commit_id: string;
        }>;

        const canonEvidence = sqlite
          .prepare(
            `SELECT id, canon_version_id, source_revision_id, start_utf16, end_utf16, quote
             FROM canon_evidence WHERE project_id = ? ORDER BY canon_version_id ASC, id ASC`,
          )
          .all(project.id) as Array<{
          id: string;
          canon_version_id: string;
          source_revision_id: string;
          start_utf16: number;
          end_utf16: number;
          quote: string;
        }>;

        const canonDependencies = sqlite
          .prepare(
            `SELECT version_id, depends_on_version_id
             FROM canon_dependencies WHERE project_id = ? ORDER BY version_id ASC, depends_on_version_id ASC`,
          )
          .all(project.id) as Array<{ version_id: string; depends_on_version_id: string }>;

        const eventParticipants = sqlite
          .prepare(
            `SELECT event_version_id, entity_id, role
             FROM event_participants WHERE project_id = ? ORDER BY event_version_id ASC, entity_id ASC, role ASC`,
          )
          .all(project.id) as Array<{ event_version_id: string; entity_id: string; role: string }>;

        const contextPassages = sqlite
          .prepare(
            `SELECT id, source_revision_id, text, kind, audience, pov_entity_id, reveal_boundary_id,
                    covers_through_boundary_id, world_through_id, approval, freshness, created_at
             FROM context_passages WHERE project_id = ? ORDER BY created_at ASC, id ASC`,
          )
          .all(project.id) as Array<{
          id: string;
          source_revision_id: string;
          text: string;
          kind: string;
          audience: string;
          pov_entity_id: string | null;
          reveal_boundary_id: string;
          covers_through_boundary_id: string;
          world_through_id: string | null;
          approval: string;
          freshness: string;
          created_at: string;
        }>;

        const passageDependencies = sqlite
          .prepare(
            `SELECT passage_id, canon_version_id
             FROM passage_dependencies WHERE project_id = ? ORDER BY passage_id ASC, canon_version_id ASC`,
          )
          .all(project.id) as Array<{ passage_id: string; canon_version_id: string }>;

        const passageSources = sqlite
          .prepare(
            `SELECT passage_id, scene_id, scene_revision_id
             FROM passage_sources WHERE project_id = ? ORDER BY passage_id ASC, scene_id ASC`,
          )
          .all(project.id) as Array<{ passage_id: string; scene_id: string; scene_revision_id: string }>;

        const writingSessions = sqlite
          .prepare(
            `SELECT id, session_date, words_added, words_deleted, duration_seconds, created_at, updated_at
             FROM writing_sessions WHERE project_id = ? ORDER BY session_date ASC, id ASC`,
          )
          .all(project.id) as Array<{
          id: string;
          session_date: string;
          words_added: number;
          words_deleted: number;
          duration_seconds: number;
          created_at: string;
          updated_at: string;
        }>;

        const snippetRows = sqlite
          .prepare(
            `SELECT id, title, content_md, tags_json, category, source, pinned, created_at, updated_at
             FROM snippets WHERE project_id = ? ORDER BY created_at ASC, id ASC`,
          )
          .all(project.id) as Array<{
          id: string;
          title: string;
          content_md: string;
          tags_json: string;
          category: string;
          source: string;
          pinned: number;
          created_at: string;
          updated_at: string;
        }>;

        const promptTemplateRows = sqlite
          .prepare(
            `SELECT id, name, default_mode, target_output, system_prompt, user_template, is_builtin, sort_order, created_at, updated_at
             FROM prompt_templates WHERE project_id = ? ORDER BY sort_order ASC, id ASC`,
          )
          .all(project.id) as Array<{
          id: string;
          name: string;
          default_mode: string;
          target_output: string;
          system_prompt: string;
          user_template: string;
          is_builtin: number;
          sort_order: number;
          created_at: string;
          updated_at: string;
        }>;

        const extractionRuns = sqlite
          .prepare(
            `SELECT id, source_revision_id, source_hash, context_epoch, provider_id, model_id,
                    schema_version, prompt_version, idempotency_key, status, coverage_json, created_at
             FROM extraction_runs WHERE project_id = ? ORDER BY created_at ASC, id ASC`,
          )
          .all(project.id) as Array<{
          id: string;
          source_revision_id: string;
          source_hash: string;
          context_epoch: number;
          provider_id: string;
          model_id: string;
          schema_version: string;
          prompt_version: string;
          idempotency_key: string;
          status: string;
          coverage_json: string;
          created_at: string;
        }>;

        const extractionItems = sqlite
          .prepare(
            `SELECT id, run_id, proposal_key, kind, payload_json, status, review_note, approved_commit_id, reviewed_at
             FROM extraction_items WHERE project_id = ? ORDER BY run_id ASC, proposal_key ASC, id ASC`,
          )
          .all(project.id) as Array<{
          id: string;
          run_id: string;
          proposal_key: string;
          kind: string;
          payload_json: string;
          status: string;
          review_note: string;
          approved_commit_id: string | null;
          reviewed_at: string | null;
        }>;

        const extractionHistory = sqlite.prepare(`SELECT id, item_id AS itemId, action, payload_json AS payloadJson, status,
          review_note AS reviewNote, created_at AS createdAt FROM extraction_item_history WHERE project_id = ? ORDER BY rowid`)
          .all(project.id) as NonNullable<PortableProjectExportV1["provenance"]["extractionItemHistory"]>;

        const payload: PortableProjectExportV1 = {
          formatVersion: PORTABLE_EXPORT_FORMAT_VERSION,
          exportedAt: new Date().toISOString(),
          appVersion: EXPORT_APP_VERSION,
          schemaMigrations,
          project: {
            id: project.id,
            title: project.title,
            genre: project.genre,
            authorStyleNotes: project.authorStyleNotes,
            defaultContextMode: project.defaultContextMode,
            contextEpoch: project.contextEpoch,
            canonRevision: project.canonRevision,
            createdAt: project.createdAt,
            updatedAt: project.updatedAt,
            deletedAt: project.deletedAt,
          },
          projectStartBoundaryId: startBoundary.id,
          books: bookRows.map((b) => ({
            id: b.id,
            title: b.title,
            orderIndex: b.orderIndex,
            deletedAt: b.deletedAt,
          })),
          chapters: chapterRows.map((c) => ({
            id: c.id,
            bookId: c.bookId,
            title: c.title,
            orderIndex: c.orderIndex,
            authorNotes: c.authorNotes,
            deletedAt: c.deletedAt,
          })),
          scenes: sceneRows.map((s) => {
            const pair = boundaryByScene.get(s.id);
            if (!pair?.entry || !pair?.exit || !s.currentRevisionId) {
              throw notFound("Scene is missing required boundaries or current revision.", { sceneId: s.id });
            }
            return {
              id: s.id,
              chapterId: s.chapterId,
              title: s.title,
              orderIndex: s.orderIndex,
              seriesOrder: s.seriesOrder,
              povEntityId: s.povEntityId,
              authorBeats: s.authorBeats,
              worldEntryId: s.worldEntryId,
              worldExitId: s.worldExitId,
              currentRevisionId: s.currentRevisionId,
              entryBoundaryId: pair.entry,
              exitBoundaryId: pair.exit,
              status: assertValidSceneStatus(s.status),
              colorTag: s.colorTag ?? null,
              synopsis: s.synopsis ?? "",
              updatedAt: s.updatedAt,
              deletedAt: s.deletedAt,
            };
          }),
          revisions: topologicallySortRevisions(
            rawRevisions.map((r) => ({
              id: r.id,
              sceneId: r.scene_id,
              parentRevisionId: r.parent_revision_id,
              document: validateTiptapDocument(JSON.parse(r.document_json)),
              proseText: r.prose_text,
              contentHash: r.content_hash,
              wordCount: r.word_count,
              reason: r.reason as PortableProjectExportV1["revisions"][number]["reason"],
              createdAt: r.created_at,
            })),
          ),
          entities: entityRows.map((e) => ({
            id: e.id,
            kind: assertValidEntityKind(e.kind),
            authorLabel: e.author_label,
            authorNotes: e.author_notes,
            deletedAt: e.deleted_at,
          })),
          sceneEntities: sceneEntityRows.map((se) => ({
            sceneId: se.scene_id,
            entityId: se.entity_id,
            attachedBy: se.attached_by as "author" | "detected",
          })),
          worldTimePoints,
          entityAliases: entityAliases.map((a) => ({
            id: a.id,
            entityId: a.entityId,
            alias: a.alias,
            createdAt: a.createdAt,
          })),
          entityAttributes: entityAttributes.map((attr) => ({
            id: attr.id,
            entityId: attr.entityId,
            attrKey: attr.attrKey,
            attrValue: attr.attrValue,
            sortOrder: attr.sortOrder,
          })),
          sceneBeats: sceneBeats.map((beat) => ({
            id: beat.id,
            sceneId: beat.sceneId,
            ordinal: beat.ordinal,
            summary: beat.summary,
            status: assertValidSceneBeatStatus(beat.status),
            worldTimePointId: beat.worldTimePointId,
            createdAt: beat.createdAt,
          })),
          writingSessions: writingSessions.map((ws) => ({
            id: ws.id,
            sessionDate: ws.session_date,
            wordsAdded: ws.words_added,
            wordsDeleted: ws.words_deleted,
            durationSeconds: ws.duration_seconds,
            createdAt: ws.created_at,
            updatedAt: ws.updated_at,
          })),
          snippets: snippetRows.map((sn) => ({
            id: sn.id,
            title: sn.title,
            contentMd: sn.content_md,
            tagsJson: sn.tags_json,
            category: sn.category,
            source: sn.source,
            pinned: Boolean(sn.pinned),
            createdAt: sn.created_at,
            updatedAt: sn.updated_at,
          })),
          promptTemplates: promptTemplateRows.map((pt) => ({
            id: pt.id,
            name: pt.name,
            defaultMode: pt.default_mode,
            targetOutput: pt.target_output,
            systemPrompt: pt.system_prompt,
            userTemplate: pt.user_template,
            isBuiltin: Boolean(pt.is_builtin),
            sortOrder: pt.sort_order,
            createdAt: pt.created_at,
            updatedAt: pt.updated_at,
          })),
          canon: {
            commits: canonCommits.map((c) => ({
              id: c.id,
              revision: c.revision,
              action: c.action,
              message: c.message,
              idempotencyKey: c.idempotency_key,
              createdAt: c.created_at,
            })),
            versions: topologicallySortCanonVersions(
              canonVersions.map((v) => ({
                id: v.id,
                logicalId: v.logical_id,
                versionNo: v.version_no,
                kind: v.kind,
                subjectEntityId: v.subject_entity_id,
                predicate: v.predicate,
                objectEntityId: v.object_entity_id,
                targetVersionId: v.target_version_id,
                valueJson: v.value_json,
                temporalMode: v.temporal_mode,
                worldFromId: v.world_from_id,
                worldToId: v.world_to_id,
                revealBoundaryId: v.reveal_boundary_id,
                hideBoundaryId: v.hide_boundary_id,
                audience: v.audience,
                sourceRevisionId: v.source_revision_id,
                commitId: v.commit_id,
                createdAt: v.created_at,
              })),
            ),
            heads: canonHeads.map((h) => ({
              logicalId: h.logical_id,
              versionId: h.version_id,
              lifecycle: h.lifecycle,
              freshness: h.freshness,
              updatedCommitId: h.updated_commit_id,
            })),
            evidence: canonEvidence.map((ev) => ({
              id: ev.id,
              canonVersionId: ev.canon_version_id,
              sourceRevisionId: ev.source_revision_id,
              startUtf16: ev.start_utf16,
              endUtf16: ev.end_utf16,
              quote: ev.quote,
            })),
            dependencies: canonDependencies.map((d) => ({
              versionId: d.version_id,
              dependsOnVersionId: d.depends_on_version_id,
            })),
            eventParticipants: eventParticipants.map((ep) => ({
              eventVersionId: ep.event_version_id,
              entityId: ep.entity_id,
              role: ep.role,
            })),
            contextPassages: contextPassages.map((cp) => ({
              id: cp.id,
              sourceRevisionId: cp.source_revision_id,
              text: cp.text,
              kind: cp.kind,
              audience: cp.audience,
              povEntityId: cp.pov_entity_id,
              revealBoundaryId: cp.reveal_boundary_id,
              coversThroughBoundaryId: cp.covers_through_boundary_id,
              worldThroughId: cp.world_through_id,
              approval: cp.approval,
              freshness: cp.freshness,
              createdAt: cp.created_at,
            })),
            passageDependencies: passageDependencies.map((pd) => ({
              passageId: pd.passage_id,
              canonVersionId: pd.canon_version_id,
            })),
            passageSources: passageSources.map((ps) => ({
              passageId: ps.passage_id,
              sceneId: ps.scene_id,
              sceneRevisionId: ps.scene_revision_id,
            })),
          },
          provenance: {
            extractionRuns: extractionRuns.map((er) => ({
              id: er.id,
              sourceRevisionId: er.source_revision_id,
              sourceHash: er.source_hash,
              contextEpoch: er.context_epoch,
              providerId: er.provider_id,
              modelId: er.model_id,
              schemaVersion: er.schema_version,
              promptVersion: er.prompt_version,
              idempotencyKey: er.idempotency_key,
              status: er.status,
              coverageJson: er.coverage_json,
              createdAt: er.created_at,
            })),
            extractionItems: extractionItems.map((ei) => ({
              id: ei.id,
              runId: ei.run_id,
              proposalKey: ei.proposal_key,
              kind: ei.kind,
              payloadJson: ei.payload_json,
              status: ei.status,
              reviewNote: ei.review_note,
              approvedCommitId: ei.approved_commit_id,
              reviewedAt: ei.reviewed_at,
            })),
            extractionItemHistory: extractionHistory,
          },
        };

        return {
          projectId: project.id,
          title: project.title,
          filename: toSafeDownloadFilename(project.title, ".novel-studio.json"),
          contentType: "application/json; charset=utf-8",
          payload,
        };
      });

      return readSnapshot();
    },

    importPortableJson(
      rawPayload: unknown,
      options: { migrationsDir?: string } = {},
    ): {
      projectId: string;
      importedScenes: number;
      importedRevisions: number;
      importedEntities: number;
      importedAttachments: number;
    } {
      if (!isPlainObject(rawPayload)) {
        throw badRequest("Portable JSON payload must be an object.");
      }
      if (rawPayload.formatVersion !== PORTABLE_EXPORT_FORMAT_VERSION) {
        throw incompatibleSchema(
          `Unsupported export formatVersion "${String(rawPayload.formatVersion ?? "")}".`,
        );
      }

      if (!Array.isArray(rawPayload.schemaMigrations) || rawPayload.schemaMigrations.length === 0) {
        throw incompatibleSchema("Export payload is missing schemaMigrations metadata.");
      }

      const targetLedger = readAppliedMigrationsLedger(sqlite);
      const localMigrations = options.migrationsDir
        ? readMigrationsFromDirectory(options.migrationsDir)
        : targetLedger;
      const localByVersion = new Map(localMigrations.map((m) => [m.version, m.checksum]));

      for (const item of rawPayload.schemaMigrations) {
        if (!isPlainObject(item) || typeof item.version !== "string" || typeof item.checksum !== "string") {
          throw incompatibleSchema("Export schemaMigrations entry is malformed.");
        }
        const expectedChecksum = localByVersion.get(item.version);
        if (!expectedChecksum || expectedChecksum !== item.checksum) {
          throw incompatibleSchema(`Incompatible schema migration "${item.version}" in portable export.`);
        }
      }

      if (!isPlainObject(rawPayload.project)) {
        throw badRequest("Export payload is missing project object.");
      }
      const p = rawPayload.project;
      const projectId = assertValidOpaqueId(p.id, "project.id");
      const projectTitle = assertValidTitle(p.title, "project.title");
      const projectStartBoundaryId = assertValidOpaqueId(
        rawPayload.projectStartBoundaryId,
        "projectStartBoundaryId",
      );

      if (
        !Array.isArray(rawPayload.books) ||
        !Array.isArray(rawPayload.chapters) ||
        !Array.isArray(rawPayload.scenes) ||
        !Array.isArray(rawPayload.revisions) ||
        !Array.isArray(rawPayload.entities) ||
        !Array.isArray(rawPayload.sceneEntities)
      ) {
        throw badRequest("Export payload is missing required manuscript or Bible arrays.");
      }

      const parsedBooks = rawPayload.books.map((raw, i) => {
        if (!isPlainObject(raw)) throw badRequest(`books[${i}] must be an object.`);
        const id = assertValidOpaqueId(raw.id, `books[${i}].id`);
        const title = assertValidTitle(raw.title, `books[${i}].title`);
        if (typeof raw.orderIndex !== "number" || !Number.isInteger(raw.orderIndex)) {
          throw badRequest(`books[${i}].orderIndex must be an integer.`);
        }
        return {
          id,
          title,
          orderIndex: raw.orderIndex,
          deletedAt: typeof raw.deletedAt === "string" ? raw.deletedAt : null,
        };
      });
      const bookIds = new Set(parsedBooks.map((b) => b.id));

      const parsedChapters = rawPayload.chapters.map((raw, i) => {
        if (!isPlainObject(raw)) throw badRequest(`chapters[${i}] must be an object.`);
        const id = assertValidOpaqueId(raw.id, `chapters[${i}].id`);
        const bookId = assertValidOpaqueId(raw.bookId, `chapters[${i}].bookId`);
        if (!bookIds.has(bookId)) {
          throw badRequest(`chapters[${i}] references unknown bookId "${bookId}".`);
        }
        const title = assertValidTitle(raw.title, `chapters[${i}].title`);
        if (typeof raw.orderIndex !== "number" || !Number.isInteger(raw.orderIndex)) {
          throw badRequest(`chapters[${i}].orderIndex must be an integer.`);
        }
        return {
          id,
          bookId,
          title,
          orderIndex: raw.orderIndex,
          authorNotes: typeof raw.authorNotes === "string" ? raw.authorNotes : "",
          deletedAt: typeof raw.deletedAt === "string" ? raw.deletedAt : null,
        };
      });
      const chapterIds = new Set(parsedChapters.map((c) => c.id));

      const parsedEntities = rawPayload.entities.map((raw, i) => {
        if (!isPlainObject(raw)) throw badRequest(`entities[${i}] must be an object.`);
        return {
          id: assertValidOpaqueId(raw.id, `entities[${i}].id`),
          kind: assertValidEntityKind(raw.kind),
          authorLabel: assertValidTitle(raw.authorLabel, `entities[${i}].authorLabel`, 160),
          authorNotes: typeof raw.authorNotes === "string" ? raw.authorNotes : "",
          deletedAt: typeof raw.deletedAt === "string" ? raw.deletedAt : null,
        };
      });
      const entityIds = new Set(parsedEntities.map((e) => e.id));

      const parsedWorldPoints = Array.isArray(rawPayload.worldTimePoints)
        ? rawPayload.worldTimePoints.map((raw, i) => {
            if (!isPlainObject(raw)) throw badRequest(`worldTimePoints[${i}] must be an object.`);
            const id = assertValidOpaqueId(raw.id, `worldTimePoints[${i}].id`);
            if (typeof raw.ordinal !== "number" || !Number.isInteger(raw.ordinal)) {
              throw badRequest(`worldTimePoints[${i}].ordinal must be an integer.`);
            }
            const label = assertValidTitle(raw.label, `worldTimePoints[${i}].label`);
            return { id, ordinal: raw.ordinal, label };
          })
        : [];
      const worldPointIds = new Set(parsedWorldPoints.map((w) => w.id));

      const boundaryIds = new Set<string>([projectStartBoundaryId]);
      const parsedScenes = rawPayload.scenes.map((raw, i) => {
        if (!isPlainObject(raw)) throw badRequest(`scenes[${i}] must be an object.`);
        const id = assertValidOpaqueId(raw.id, `scenes[${i}].id`);
        const chapterId = assertValidOpaqueId(raw.chapterId, `scenes[${i}].chapterId`);
        if (!chapterIds.has(chapterId)) {
          throw badRequest(`scenes[${i}] references unknown chapterId "${chapterId}".`);
        }
        const title = assertValidTitle(raw.title, `scenes[${i}].title`);
        if (typeof raw.orderIndex !== "number" || !Number.isInteger(raw.orderIndex)) {
          throw badRequest(`scenes[${i}].orderIndex must be an integer.`);
        }
        const seriesOrder = raw.seriesOrder === null ? null : Number(raw.seriesOrder);
        if (seriesOrder !== null && (!Number.isInteger(seriesOrder) || seriesOrder <= 0)) {
          throw badRequest(`scenes[${i}].seriesOrder must be null or a positive integer.`);
        }
        const currentRevisionId = assertValidOpaqueId(raw.currentRevisionId, `scenes[${i}].currentRevisionId`);
        const entryBoundaryId = assertValidOpaqueId(raw.entryBoundaryId, `scenes[${i}].entryBoundaryId`);
        const exitBoundaryId = assertValidOpaqueId(raw.exitBoundaryId, `scenes[${i}].exitBoundaryId`);
        if (entryBoundaryId === exitBoundaryId || boundaryIds.has(entryBoundaryId) || boundaryIds.has(exitBoundaryId)) {
          throw badRequest(`scenes[${i}] has duplicate boundary IDs.`);
        }
        boundaryIds.add(entryBoundaryId);
        boundaryIds.add(exitBoundaryId);

        const povEntityId = raw.povEntityId === null || raw.povEntityId === undefined
          ? null
          : assertValidOpaqueId(raw.povEntityId, `scenes[${i}].povEntityId`);
        if (povEntityId && !entityIds.has(povEntityId)) {
          throw badRequest(`scenes[${i}] references unknown povEntityId "${povEntityId}".`);
        }
        const worldEntryId = raw.worldEntryId === null || raw.worldEntryId === undefined
          ? null
          : assertValidOpaqueId(raw.worldEntryId, `scenes[${i}].worldEntryId`);
        const worldExitId = raw.worldExitId === null || raw.worldExitId === undefined
          ? null
          : assertValidOpaqueId(raw.worldExitId, `scenes[${i}].worldExitId`);
        if ((worldEntryId && !worldPointIds.has(worldEntryId)) || (worldExitId && !worldPointIds.has(worldExitId))) {
          throw badRequest(`scenes[${i}] references unknown world time point.`);
        }

        const status = raw.status === undefined ? "drafting" : assertValidSceneStatus(raw.status);
        const colorTag = raw.colorTag === undefined ? null : assertOptionalColorTag(raw.colorTag);
        const synopsis = raw.synopsis === undefined ? "" : assertOptionalSynopsis(raw.synopsis);

        return {
          id,
          chapterId,
          title,
          orderIndex: raw.orderIndex,
          seriesOrder,
          povEntityId,
          authorBeats: typeof raw.authorBeats === "string" ? raw.authorBeats : "",
          worldEntryId,
          worldExitId,
          currentRevisionId,
          entryBoundaryId,
          exitBoundaryId,
          status,
          colorTag,
          synopsis,
          updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : new Date().toISOString(),
          deletedAt: typeof raw.deletedAt === "string" ? raw.deletedAt : null,
        };
      });
      const sceneIds = new Set(parsedScenes.map((s) => s.id));

      const rawRevisionsValidated = rawPayload.revisions.map((raw, i) => {
        if (!isPlainObject(raw)) throw badRequest(`revisions[${i}] must be an object.`);
        const id = assertValidOpaqueId(raw.id, `revisions[${i}].id`);
        const sceneId = assertValidOpaqueId(raw.sceneId, `revisions[${i}].sceneId`);
        if (!sceneIds.has(sceneId)) {
          throw badRequest(`revisions[${i}] references unknown sceneId "${sceneId}".`);
        }
        const parentRevisionId =
          raw.parentRevisionId === null || raw.parentRevisionId === undefined
            ? null
            : assertValidOpaqueId(raw.parentRevisionId, `revisions[${i}].parentRevisionId`);
        const validatedDoc = validateTiptapDocument(raw.document);
        const derived = deriveDocumentState(validatedDoc);

        if (typeof raw.contentHash === "string" && raw.contentHash !== derived.contentHash) {
          throw badRequest(`Revision "${id}" contentHash does not match canonical derived prose.`);
        }
        if (typeof raw.proseText === "string" && raw.proseText !== derived.proseText) {
          throw badRequest(`Revision "${id}" proseText does not match canonical derived prose.`);
        }

        const reason = typeof raw.reason === "string" ? raw.reason : "import";
        if (!["initial", "autosave", "snapshot", "restore", "import", "ai_accepted"].includes(reason)) {
          throw badRequest(`revisions[${i}] has invalid reason "${reason}".`);
        }

        return {
          id,
          sceneId,
          parentRevisionId,
          documentJson: derived.documentJson,
          proseText: derived.proseText,
          contentHash: derived.contentHash,
          wordCount: derived.wordCount,
          reason,
          createdAt: typeof raw.createdAt === "string" ? raw.createdAt : new Date().toISOString(),
        };
      });

      const orderedRevisions = topologicallySortRevisions(rawRevisionsValidated);
      const revSceneMap = new Map(orderedRevisions.map((r) => [r.id, r.sceneId]));
      for (const sc of parsedScenes) {
        if (revSceneMap.get(sc.currentRevisionId) !== sc.id) {
          throw badRequest(
            `Scene "${sc.id}" currentRevisionId "${sc.currentRevisionId}" does not belong to that scene.`,
          );
        }
      }

      const parsedSceneEntities = rawPayload.sceneEntities.map((raw, i) => {
        if (!isPlainObject(raw)) throw badRequest(`sceneEntities[${i}] must be an object.`);
        const sceneId = assertValidOpaqueId(raw.sceneId, `sceneEntities[${i}].sceneId`);
        const entityId = assertValidOpaqueId(raw.entityId, `sceneEntities[${i}].entityId`);
        if (!sceneIds.has(sceneId) || !entityIds.has(entityId)) {
          throw badRequest(`sceneEntities[${i}] references missing scene or entity.`);
        }
        const attachedBy = raw.attachedBy === "detected" ? "detected" : "author";
        return { sceneId, entityId, attachedBy };
      });

      const parsedAliases = Array.isArray(rawPayload.entityAliases)
        ? rawPayload.entityAliases.map((raw, i) => {
            if (!isPlainObject(raw)) throw badRequest(`entityAliases[${i}] must be an object.`);
            const id = assertValidOpaqueId(raw.id, `entityAliases[${i}].id`);
            const entityId = assertValidOpaqueId(raw.entityId, `entityAliases[${i}].entityId`);
            if (!entityIds.has(entityId)) {
              throw badRequest(`entityAliases[${i}] references missing entity "${entityId}".`);
            }
            const alias = assertValidTitle(raw.alias, `entityAliases[${i}].alias`, 120);
            const createdAt = typeof raw.createdAt === "string" ? raw.createdAt : new Date().toISOString();
            return { id, entityId, alias, createdAt };
          })
        : [];

      const parsedAttributes = Array.isArray(rawPayload.entityAttributes)
        ? rawPayload.entityAttributes.map((raw, i) => {
            if (!isPlainObject(raw)) throw badRequest(`entityAttributes[${i}] must be an object.`);
            const id = assertValidOpaqueId(raw.id, `entityAttributes[${i}].id`);
            const entityId = assertValidOpaqueId(raw.entityId, `entityAttributes[${i}].entityId`);
            if (!entityIds.has(entityId)) {
              throw badRequest(`entityAttributes[${i}] references missing entity "${entityId}".`);
            }
            const attrKey = assertValidTitle(raw.attrKey, `entityAttributes[${i}].attrKey`, 80);
            const attrValue = assertOptionalAttributeValue(raw.attrValue);
            const sortOrder =
              typeof raw.sortOrder === "number" && Number.isInteger(raw.sortOrder) && raw.sortOrder >= 0
                ? raw.sortOrder
                : i;
            return { id, entityId, attrKey, attrValue, sortOrder };
          })
        : [];

      const parsedBeats = Array.isArray(rawPayload.sceneBeats)
        ? rawPayload.sceneBeats.map((raw, i) => {
            if (!isPlainObject(raw)) throw badRequest(`sceneBeats[${i}] must be an object.`);
            const id = assertValidOpaqueId(raw.id, `sceneBeats[${i}].id`);
            const sceneId = assertValidOpaqueId(raw.sceneId, `sceneBeats[${i}].sceneId`);
            if (!sceneIds.has(sceneId)) {
              throw badRequest(`sceneBeats[${i}] references missing scene "${sceneId}".`);
            }
            const ordinal =
              typeof raw.ordinal === "number" && Number.isInteger(raw.ordinal) && raw.ordinal > 0
                ? raw.ordinal
                : i + 1;
            const summary =
              typeof raw.summary === "string" && raw.summary.trim().length > 0 && raw.summary.length <= 2000
                ? raw.summary.trim()
                : "";
            if (!summary) {
              throw badRequest(`sceneBeats[${i}].summary must be a non-empty string.`);
            }
            const status = raw.status === undefined ? "planned" : assertValidSceneBeatStatus(raw.status);
            const worldTimePointId =
              raw.worldTimePointId === null || raw.worldTimePointId === undefined
                ? null
                : assertValidOpaqueId(raw.worldTimePointId, `sceneBeats[${i}].worldTimePointId`);
            if (worldTimePointId && !worldPointIds.has(worldTimePointId)) {
              throw badRequest(`sceneBeats[${i}] references unknown worldTimePointId "${worldTimePointId}".`);
            }
            const createdAt = typeof raw.createdAt === "string" ? raw.createdAt : new Date().toISOString();
            return { id, sceneId, ordinal, summary, status, worldTimePointId, createdAt };
          })
        : [];

      const parsedWritingSessions = Array.isArray(rawPayload.writingSessions)
        ? rawPayload.writingSessions.map((raw, i) => {
            if (!isPlainObject(raw)) throw badRequest(`writingSessions[${i}] must be an object.`);
            const id = assertValidOpaqueId(raw.id, `writingSessions[${i}].id`);
            if (typeof raw.sessionDate !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(raw.sessionDate)) {
              throw badRequest(`writingSessions[${i}].sessionDate must be YYYY-MM-DD.`);
            }
            for (const field of ["wordsAdded", "wordsDeleted", "durationSeconds"] as const) {
              if (typeof raw[field] !== "number" || !Number.isInteger(raw[field]) || (raw[field] as number) < 0) {
                throw badRequest(`writingSessions[${i}].${field} must be a non-negative integer.`);
              }
            }
            const nowIso = new Date().toISOString();
            return {
              id,
              sessionDate: raw.sessionDate,
              wordsAdded: raw.wordsAdded as number,
              wordsDeleted: raw.wordsDeleted as number,
              durationSeconds: raw.durationSeconds as number,
              createdAt: typeof raw.createdAt === "string" ? raw.createdAt : nowIso,
              updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : nowIso,
            };
          })
        : [];

      const parsedSnippets = Array.isArray(rawPayload.snippets)
        ? rawPayload.snippets.map((raw, i) => {
            if (!isPlainObject(raw)) throw badRequest(`snippets[${i}] must be an object.`);
            const id = assertValidOpaqueId(raw.id, `snippets[${i}].id`);
            const title = assertValidTitle(raw.title, `snippets[${i}].title`, 200);
            const contentMd = typeof raw.contentMd === "string" && !raw.contentMd.includes("\0") ? raw.contentMd : "";
            let tagsJson = "[]";
            if (typeof raw.tagsJson === "string") {
              try {
                const parsedTags = JSON.parse(raw.tagsJson);
                if (!Array.isArray(parsedTags)) throw new Error();
                tagsJson = JSON.stringify(parsedTags.filter((t): t is string => typeof t === "string"));
              } catch {
                throw badRequest(`snippets[${i}].tagsJson must be a JSON array.`);
              }
            }
            const category = raw.category === undefined ? "note" : raw.category;
            if (category !== "note" && category !== "idea" && category !== "research" && category !== "cut") {
              throw badRequest(`snippets[${i}].category is invalid.`);
            }
            const source = raw.source === undefined ? "" : raw.source;
            if (typeof source !== "string" || source.length > 2048 || /[\x00-\x1f]/.test(source)) {
              throw badRequest(`snippets[${i}].source is invalid.`);
            }
            const pinned = raw.pinned === undefined ? false : raw.pinned;
            if (typeof pinned !== "boolean") {
              throw badRequest(`snippets[${i}].pinned must be a boolean.`);
            }
            const nowIso = new Date().toISOString();
            return {
              id,
              title,
              contentMd,
              tagsJson,
              category,
              source,
              pinned: pinned ? 1 : 0,
              createdAt: typeof raw.createdAt === "string" ? raw.createdAt : nowIso,
              updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : nowIso,
            };
          })
        : [];

      const parsedPromptTemplates = Array.isArray(rawPayload.promptTemplates)
        ? rawPayload.promptTemplates.map((raw, i) => {
            if (!isPlainObject(raw)) throw badRequest(`promptTemplates[${i}] must be an object.`);
            const id = assertValidOpaqueId(raw.id, `promptTemplates[${i}].id`);
            const name = assertValidTitle(raw.name, `promptTemplates[${i}].name`, 120);
            if (raw.defaultMode !== "strict_pov" && raw.defaultMode !== "reader_safe" && raw.defaultMode !== "author_planning") {
              throw badRequest(`promptTemplates[${i}].defaultMode is invalid.`);
            }
            if (raw.targetOutput !== "inline_diff" && raw.targetOutput !== "critique_drawer" && raw.targetOutput !== "snippet") {
              throw badRequest(`promptTemplates[${i}].targetOutput is invalid.`);
            }
            const systemPrompt = typeof raw.systemPrompt === "string" && !raw.systemPrompt.includes("\0") ? raw.systemPrompt : "";
            const userTemplate = typeof raw.userTemplate === "string" && !raw.userTemplate.includes("\0") ? raw.userTemplate : "";
            const isBuiltin = raw.isBuiltin === true || raw.isBuiltin === 1 ? 1 : 0;
            const sortOrder =
              typeof raw.sortOrder === "number" && Number.isInteger(raw.sortOrder) ? raw.sortOrder : i + 1;
            const nowIso = new Date().toISOString();
            return {
              id,
              name,
              defaultMode: raw.defaultMode,
              targetOutput: raw.targetOutput,
              systemPrompt,
              userTemplate,
              isBuiltin,
              sortOrder,
              createdAt: typeof raw.createdAt === "string" ? raw.createdAt : nowIso,
              updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : nowIso,
            };
          })
        : [];

      const rawCanon = isPlainObject(rawPayload.canon) ? rawPayload.canon : {};
      const assertObjectList = <T>(rawList: unknown, label: string): T[] => {
        if (rawList === undefined) return [];
        if (!Array.isArray(rawList)) throw badRequest(`${label} must be an array.`);
        for (let i = 0; i < rawList.length; i++) {
          if (!isPlainObject(rawList[i])) throw badRequest(`${label}[${i}] must be an object.`);
        }
        return rawList as T[];
      };
      const canonCommits = assertObjectList<PortableProjectExportV1["canon"]["commits"][number]>(
        rawCanon.commits,
        "canon.commits",
      );
      const canonVersions = topologicallySortCanonVersions(
        assertObjectList<PortableProjectExportV1["canon"]["versions"][number]>(rawCanon.versions, "canon.versions").map(
          (v, i) => {
            if (typeof v.id !== "string" || (v.targetVersionId !== null && v.targetVersionId !== undefined && typeof v.targetVersionId !== "string")) {
              throw badRequest(`canon.versions[${i}] is malformed.`);
            }
            return v;
          },
        ),
      );
      const canonHeads = assertObjectList<PortableProjectExportV1["canon"]["heads"][number]>(
        rawCanon.heads,
        "canon.heads",
      );
      const canonEvidence = assertObjectList<PortableProjectExportV1["canon"]["evidence"][number]>(
        rawCanon.evidence,
        "canon.evidence",
      );
      const canonDependencies = assertObjectList<PortableProjectExportV1["canon"]["dependencies"][number]>(
        rawCanon.dependencies,
        "canon.dependencies",
      );
      const eventParticipants = assertObjectList<PortableProjectExportV1["canon"]["eventParticipants"][number]>(
        rawCanon.eventParticipants,
        "canon.eventParticipants",
      );
      const contextPassages = assertObjectList<PortableProjectExportV1["canon"]["contextPassages"][number]>(
        rawCanon.contextPassages,
        "canon.contextPassages",
      );
      const passageDependencies = assertObjectList<PortableProjectExportV1["canon"]["passageDependencies"][number]>(
        rawCanon.passageDependencies,
        "canon.passageDependencies",
      );
      const passageSources = assertObjectList<NonNullable<PortableProjectExportV1["canon"]["passageSources"]>[number]>(
        rawCanon.passageSources,
        "canon.passageSources",
      ).map((ps, i) => ({
        passageId: assertValidOpaqueId(ps.passageId, `canon.passageSources[${i}].passageId`),
        sceneId: assertValidOpaqueId(ps.sceneId, `canon.passageSources[${i}].sceneId`),
        sceneRevisionId: assertValidOpaqueId(ps.sceneRevisionId, `canon.passageSources[${i}].sceneRevisionId`),
      }));

      const rawProvenance = isPlainObject(rawPayload.provenance) ? rawPayload.provenance : {};
      const extractionRuns = assertObjectList<PortableProjectExportV1["provenance"]["extractionRuns"][number]>(
        rawProvenance.extractionRuns,
        "provenance.extractionRuns",
      );
      const extractionItems = assertObjectList<PortableProjectExportV1["provenance"]["extractionItems"][number]>(
        rawProvenance.extractionItems,
        "provenance.extractionItems",
      );
      const extractionHistory = assertObjectList<
        NonNullable<PortableProjectExportV1["provenance"]["extractionItemHistory"]>[number]
      >(rawProvenance.extractionItemHistory, "provenance.extractionItemHistory");

      return runImmediateTransaction(sqlite, () => {
        if (repo.getAnyProject(projectId)) {
          throw stateConflict(`Project "${projectId}" already exists in target database.`, { projectId });
        }

        sqlite
          .prepare(
            `INSERT INTO projects (
              id, title, genre, author_style_notes, default_context_mode, context_epoch, canon_revision, created_at, updated_at, deleted_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            projectId,
            projectTitle,
            typeof p.genre === "string" ? p.genre : "",
            typeof p.authorStyleNotes === "string" ? p.authorStyleNotes : "",
            typeof p.defaultContextMode === "string" ? p.defaultContextMode : "strict_pov",
            typeof p.contextEpoch === "number" ? p.contextEpoch : 0,
            typeof p.canonRevision === "number" ? p.canonRevision : 0,
            typeof p.createdAt === "string" ? p.createdAt : new Date().toISOString(),
            typeof p.updatedAt === "string" ? p.updatedAt : new Date().toISOString(),
            typeof p.deletedAt === "string" ? p.deletedAt : null,
          );

        sqlite
          .prepare(
            "INSERT INTO scene_boundaries (id, project_id, scene_id, kind) VALUES (?, ?, NULL, 'project_start')",
          )
          .run(projectStartBoundaryId, projectId);

        const insertBookStmt = sqlite.prepare(
          "INSERT INTO books (id, project_id, title, order_index, deleted_at) VALUES (?, ?, ?, ?, ?)",
        );
        for (const b of parsedBooks) {
          insertBookStmt.run(b.id, projectId, b.title, b.orderIndex, b.deletedAt);
        }

        const insertChapterStmt = sqlite.prepare(
          "INSERT INTO chapters (id, project_id, book_id, title, order_index, author_notes, deleted_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        );
        for (const c of parsedChapters) {
          insertChapterStmt.run(c.id, projectId, c.bookId, c.title, c.orderIndex, c.authorNotes, c.deletedAt);
        }

        const insertEntityStmt = sqlite.prepare(
          "INSERT INTO entities (id, project_id, kind, author_label, author_notes, deleted_at) VALUES (?, ?, ?, ?, ?, ?)",
        );
        for (const e of parsedEntities) {
          insertEntityStmt.run(e.id, projectId, e.kind, e.authorLabel, e.authorNotes, e.deletedAt);
        }

        const insertWorldStmt = sqlite.prepare(
          "INSERT INTO world_time_points (id, project_id, ordinal, label) VALUES (?, ?, ?, ?)",
        );
        for (const w of parsedWorldPoints) {
          insertWorldStmt.run(w.id, projectId, w.ordinal, w.label);
        }

        const insertSceneStmt = sqlite.prepare(
          `INSERT INTO scenes (
            id, project_id, chapter_id, title, order_index, series_order, pov_entity_id, author_beats,
            world_entry_id, world_exit_id, current_revision_id, updated_at, deleted_at, status, color_tag, synopsis
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?)`,
        );
        const insertBoundaryStmt = sqlite.prepare(
          "INSERT INTO scene_boundaries (id, project_id, scene_id, kind) VALUES (?, ?, ?, ?)",
        );
        for (const s of parsedScenes) {
          insertSceneStmt.run(
            s.id,
            projectId,
            s.chapterId,
            s.title,
            s.orderIndex,
            s.seriesOrder,
            s.povEntityId,
            s.authorBeats,
            s.worldEntryId,
            s.worldExitId,
            s.updatedAt,
            s.deletedAt,
            s.status,
            s.colorTag,
            s.synopsis,
          );
          insertBoundaryStmt.run(s.entryBoundaryId, projectId, s.id, "entry");
          insertBoundaryStmt.run(s.exitBoundaryId, projectId, s.id, "exit");
        }

        const insertRevStmt = sqlite.prepare(
          `INSERT INTO scene_revisions (
            id, project_id, scene_id, parent_revision_id, document_json, prose_text, content_hash, word_count, reason, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        );
        for (const r of orderedRevisions) {
          insertRevStmt.run(
            r.id,
            projectId,
            r.sceneId,
            r.parentRevisionId,
            r.documentJson,
            r.proseText,
            r.contentHash,
            r.wordCount,
            r.reason,
            r.createdAt,
          );
        }

        const setCurrentRevStmt = sqlite.prepare(
          "UPDATE scenes SET current_revision_id = ? WHERE id = ? AND project_id = ?",
        );
        for (const s of parsedScenes) {
          setCurrentRevStmt.run(s.currentRevisionId, s.id, projectId);
        }

        const insertSceneEntityStmt = sqlite.prepare(
          "INSERT INTO scene_entities (project_id, scene_id, entity_id, attached_by) VALUES (?, ?, ?, ?)",
        );
        for (const se of parsedSceneEntities) {
          insertSceneEntityStmt.run(projectId, se.sceneId, se.entityId, se.attachedBy);
        }

        const insertAliasStmt = sqlite.prepare(
          "INSERT INTO entity_aliases (id, project_id, entity_id, alias, created_at) VALUES (?, ?, ?, ?, ?)",
        );
        for (const a of parsedAliases) {
          insertAliasStmt.run(a.id, projectId, a.entityId, a.alias, a.createdAt);
        }

        const insertAttrStmt = sqlite.prepare(
          "INSERT INTO entity_attributes (id, project_id, entity_id, attr_key, attr_value, sort_order) VALUES (?, ?, ?, ?, ?, ?)",
        );
        for (const attr of parsedAttributes) {
          insertAttrStmt.run(attr.id, projectId, attr.entityId, attr.attrKey, attr.attrValue, attr.sortOrder);
        }

        const insertBeatStmt = sqlite.prepare(
          "INSERT INTO scene_beats (id, project_id, scene_id, ordinal, summary, status, world_time_point_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        );
        for (const beat of parsedBeats) {
          insertBeatStmt.run(
            beat.id,
            projectId,
            beat.sceneId,
            beat.ordinal,
            beat.summary,
            beat.status,
            beat.worldTimePointId,
            beat.createdAt,
          );
        }

        const insertCommitStmt = sqlite.prepare(
          "INSERT INTO canon_commits (id, project_id, revision, action, message, idempotency_key, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        );
        for (const c of canonCommits) {
          insertCommitStmt.run(c.id, projectId, c.revision, c.action, c.message, c.idempotencyKey, c.createdAt);
        }

        const insertVersionStmt = sqlite.prepare(
          `INSERT INTO canon_versions (
            id, project_id, logical_id, version_no, kind, subject_entity_id, predicate, object_entity_id,
            target_version_id, value_json, temporal_mode, world_from_id, world_to_id,
            reveal_boundary_id, hide_boundary_id, audience, source_revision_id, commit_id, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        );
        for (const v of canonVersions) {
          insertVersionStmt.run(
            v.id,
            projectId,
            v.logicalId,
            v.versionNo,
            v.kind,
            v.subjectEntityId,
            v.predicate,
            v.objectEntityId,
            v.targetVersionId,
            v.valueJson,
            v.temporalMode,
            v.worldFromId,
            v.worldToId,
            v.revealBoundaryId,
            v.hideBoundaryId,
            v.audience,
            v.sourceRevisionId,
            v.commitId,
            v.createdAt,
          );
        }

        const insertHeadStmt = sqlite.prepare(
          "INSERT INTO canon_heads (project_id, logical_id, version_id, lifecycle, freshness, updated_commit_id) VALUES (?, ?, ?, ?, ?, ?)",
        );
        for (const h of canonHeads) {
          insertHeadStmt.run(projectId, h.logicalId, h.versionId, h.lifecycle, h.freshness, h.updatedCommitId);
        }

        const insertEvidenceStmt = sqlite.prepare(
          "INSERT INTO canon_evidence (id, project_id, canon_version_id, source_revision_id, start_utf16, end_utf16, quote) VALUES (?, ?, ?, ?, ?, ?, ?)",
        );
        for (const ev of canonEvidence) {
          insertEvidenceStmt.run(
            ev.id,
            projectId,
            ev.canonVersionId,
            ev.sourceRevisionId,
            ev.startUtf16,
            ev.endUtf16,
            ev.quote,
          );
        }

        const insertDepStmt = sqlite.prepare(
          "INSERT INTO canon_dependencies (project_id, version_id, depends_on_version_id) VALUES (?, ?, ?)",
        );
        for (const d of canonDependencies) {
          insertDepStmt.run(projectId, d.versionId, d.dependsOnVersionId);
        }

        const insertEventPartStmt = sqlite.prepare(
          "INSERT INTO event_participants (project_id, event_version_id, entity_id, role) VALUES (?, ?, ?, ?)",
        );
        for (const ep of eventParticipants) {
          insertEventPartStmt.run(projectId, ep.eventVersionId, ep.entityId, ep.role);
        }

        const insertExtractionRunStmt = sqlite.prepare(
          `INSERT INTO extraction_runs (
            id, project_id, source_revision_id, source_hash, context_epoch, provider_id, model_id,
            schema_version, prompt_version, idempotency_key, status, coverage_json, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        );
        for (const er of extractionRuns) {
          insertExtractionRunStmt.run(
            er.id,
            projectId,
            er.sourceRevisionId,
            er.sourceHash,
            er.contextEpoch,
            er.providerId,
            er.modelId,
            er.schemaVersion,
            er.promptVersion,
            er.idempotencyKey,
            er.status,
            er.coverageJson,
            er.createdAt,
          );
        }

        const insertExtractionItemStmt = sqlite.prepare(
          `INSERT INTO extraction_items (
            id, project_id, run_id, proposal_key, kind, payload_json, status, review_note, approved_commit_id, reviewed_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        );
        for (const ei of extractionItems) {
          insertExtractionItemStmt.run(
            ei.id,
            projectId,
            ei.runId,
            ei.proposalKey,
            ei.kind,
            ei.payloadJson,
            ei.status,
            ei.reviewNote,
            ei.approvedCommitId,
            ei.reviewedAt,
          );
        }

        const insertHistory = sqlite.prepare(`INSERT INTO extraction_item_history
          (id,project_id,item_id,action,payload_json,status,review_note,created_at) VALUES (?,?,?,?,?,?,?,?)`);
        for (const history of extractionHistory) insertHistory.run(history.id, projectId, history.itemId, history.action, history.payloadJson, history.status, history.reviewNote, history.createdAt);
        sqlite.prepare(`INSERT INTO extraction_item_history (id,project_id,item_id,action,payload_json,status,review_note)
          SELECT 'hist_' || lower(hex(randomblob(16))), i.project_id, i.id, 'submitted', i.payload_json, i.status, i.review_note
          FROM extraction_items i WHERE i.project_id = ? AND NOT EXISTS (SELECT 1 FROM extraction_item_history h WHERE h.item_id = i.id AND h.project_id = i.project_id)`).run(projectId);

        const insertPassageStmt = sqlite.prepare(
          `INSERT INTO context_passages (
            id, project_id, source_revision_id, text, kind, audience, pov_entity_id,
            reveal_boundary_id, covers_through_boundary_id, world_through_id, approval, freshness, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        );
        for (const cp of contextPassages) {
          insertPassageStmt.run(
            cp.id,
            projectId,
            cp.sourceRevisionId,
            cp.text,
            cp.kind,
            cp.audience,
            cp.povEntityId,
            cp.revealBoundaryId,
            cp.coversThroughBoundaryId,
            cp.worldThroughId,
            cp.approval === "approved" ? "pending" : cp.approval,
            cp.freshness,
            cp.createdAt,
          );
        }

        const insertPassageDepStmt = sqlite.prepare(
          "INSERT INTO passage_dependencies (project_id, passage_id, canon_version_id) VALUES (?, ?, ?)",
        );
        for (const pd of passageDependencies) {
          insertPassageDepStmt.run(projectId, pd.passageId, pd.canonVersionId);
        }

        const insertPassageSourceStmt = sqlite.prepare(
          "INSERT INTO passage_sources (passage_id, project_id, scene_id, scene_revision_id) VALUES (?, ?, ?, ?)",
        );
        for (const ps of passageSources) {
          insertPassageSourceStmt.run(ps.passageId, projectId, ps.sceneId, ps.sceneRevisionId);
        }

        const approvePassageStmt = sqlite.prepare(
          "UPDATE context_passages SET approval = 'approved' WHERE project_id = ? AND id = ?",
        );
        for (const cp of contextPassages) {
          if (cp.approval === "approved") approvePassageStmt.run(projectId, cp.id);
        }

        const insertWritingSessionStmt = sqlite.prepare(
          `INSERT INTO writing_sessions (id, project_id, session_date, words_added, words_deleted, duration_seconds, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        );
        for (const ws of parsedWritingSessions) {
          insertWritingSessionStmt.run(
            ws.id,
            projectId,
            ws.sessionDate,
            ws.wordsAdded,
            ws.wordsDeleted,
            ws.durationSeconds,
            ws.createdAt,
            ws.updatedAt,
          );
        }

        const insertSnippetStmt = sqlite.prepare(
          `INSERT INTO snippets (id, project_id, title, content_md, tags_json, category, source, pinned, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        );
        for (const sn of parsedSnippets) {
          insertSnippetStmt.run(
            sn.id,
            projectId,
            sn.title,
            sn.contentMd,
            sn.tagsJson,
            sn.category,
            sn.source,
            sn.pinned,
            sn.createdAt,
            sn.updatedAt,
          );
        }

        const insertPromptTemplateStmt = sqlite.prepare(
          `INSERT INTO prompt_templates (id, project_id, name, default_mode, target_output, system_prompt, user_template, is_builtin, sort_order, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        );
        for (const pt of parsedPromptTemplates) {
          insertPromptTemplateStmt.run(
            pt.id,
            projectId,
            pt.name,
            pt.defaultMode,
            pt.targetOutput,
            pt.systemPrompt,
            pt.userTemplate,
            pt.isBuiltin,
            pt.sortOrder,
            pt.createdAt,
            pt.updatedAt,
          );
        }

        verifyDatabaseHealth(sqlite, "Portable JSON import");

        return {
          projectId,
          importedScenes: parsedScenes.length,
          importedRevisions: orderedRevisions.length,
          importedEntities: parsedEntities.length,
          importedAttachments: parsedSceneEntities.length,
        };
      });
    },
  };
}
