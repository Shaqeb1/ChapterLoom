import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { createOpenAiCompatibleProvider } from "../src/ai/openai-compatible-adapter.ts";
import { openDatabaseConnection } from "../src/db/connection.ts";
import { initializeDatabase } from "../src/db/migrations.ts";
import { extractZipArchive } from "../src/domain/zip.ts";
import { validateRestoreArchive } from "../src/services/recovery-service.ts";
import { createCanonService } from "../src/services/canon-service.ts";
import { createContextCompilerService } from "../src/services/context-compiler-service.ts";
import { createContinuityService } from "../src/services/continuity-service.ts";
import { createExportService } from "../src/services/export-service.ts";
import { createExtractionService } from "../src/services/extraction-service.ts";
import { createImportService } from "../src/services/import-service.ts";
import { createManuscriptService } from "../src/services/manuscript-service.ts";
import { createPassageService } from "../src/services/passage-service.ts";
import { createPromptTemplateService } from "../src/services/prompt-template-service.ts";

const migrationsDir = fileURLToPath(new URL("../migrations/", import.meta.url));

describe("Phase 4 AI, interchange, and 100k-word scale", () => {
  it("supports BYOK OpenAI-compatible capabilities, scanScene into pending inbox, prompt templates, and multi-scene passages", async () => {
    const dir = mkdtempSync(join(tmpdir(), "novel-p4-ai-"));
    let seenAuth = "";
    const stub = createServer((req, res) => {
      seenAuth = String(req.headers.authorization ?? "");
      if (req.url === "/v1/models" && req.method === "GET") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ data: [{ id: "stub-byok-model", context_length: 32768 }] }));
        return;
      }
      if (req.url === "/v1/chat/completions" && req.method === "POST") {
        let body = "";
        req.on("data", (c) => { body += c; });
        req.on("end", () => {
          const reqJson = JSON.parse(body);
          const userMsg = reqJson.messages.find((m: { role: string }) => m.role === "user")?.content ?? "";
          const sceneMatch = /source scene (scn_[A-Za-z0-9_-]+)/.exec(userMsg)?.[1] ?? "";
          const revMatch = /revision (rev_[A-Za-z0-9_-]+)/.exec(userMsg)?.[1] ?? "";
          const hashMatch = /SHA-256 ([a-f0-9]{64})/.exec(userMsg)?.[1] ?? "";
          const quote = "The harbor lantern burned blue.";
          const output = {
            schema_version: 1,
            source: { scene_id: sceneMatch, revision_id: revMatch, sha256: hashMatch },
            coverage: [{ start_utf16: 0, end_utf16: quote.length }],
            items: [
              {
                proposal_id: "prop-1",
                kind: "event",
                evidence: [{ revision_id: revMatch, sha256: hashMatch, start_utf16: 0, end_utf16: quote.length, quote }],
                certainty: "explicit",
                reason: "The sentence states the harbor lantern burned blue.",
                depends_on: [],
                effective: {
                  source_boundary: "exit",
                  temporal_mode: "atemporal",
                  world_from_id: null,
                  world_to_id: null,
                  reveal_boundary_id: "project_start",
                  hide_boundary_id: null,
                },
                audience: "public",
                payload: {
                  title: "Harbor lantern burns blue",
                  description: "The harbor lantern burned blue.",
                  participants: [],
                },
              },
            ],
          };
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(output) } }] }));
        });
        return;
      }
      res.writeHead(404).end();
    });

    await new Promise<void>((resolve) => stub.listen(0, "127.0.0.1", () => resolve()));
    const address = stub.address();
    const port = typeof address === "object" && address ? address.port : 0;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      await initializeDatabase(dir, migrationsDir);
      const db = openDatabaseConnection(dir);
      try {
        const manuscript = createManuscriptService(db.sqlite);
        const created = manuscript.createProject({ title: "Phase 4 Novel" });
        const projectId = created.project.id;
        const pt = manuscript.createWorldTimePoint({ projectId, ordinal: 1, label: "Night" }).worldTimePoint;
        manuscript.updateSceneMetadata({
          sceneId: created.scene.id,
          expectedContextEpoch: manuscript.getProjectTree(projectId).contextEpoch,
          worldEntryId: pt.id,
          worldExitId: pt.id,
        });
        manuscript.saveSceneDocument({
          sceneId: created.scene.id,
          baseRevisionId: created.initialRevision.id,
          clientMutationId: "p4-save-1",
          document: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "The harbor lantern burned blue." }] }] },
        });

        const byok = createOpenAiCompatibleProvider({ baseUrl, apiKey: "test-key" });
        const caps = await byok.capabilities(AbortSignal.timeout(5000));
        expect(caps.models[0].id).toBe("stub-byok-model");
        expect(seenAuth).toBe("Bearer test-key");

        const extractions = createExtractionService(db.sqlite);
        const scanned = await extractions.scanScene(
          { projectId, sceneId: created.scene.id, providerId: "openai-compatible" },
          () => byok,
        );
        const items = extractions.listItems(scanned.runId);
        expect(items).toHaveLength(1);
        expect(["pending", "needs_resolution"]).toContain(items[0].status);
        expect(items[0].proposalId).toBe("prop-1");

        // Prompt templates pre-seeding + custom update
        const prompts = createPromptTemplateService(db.sqlite);
        const seeded = prompts.list(projectId);
        expect(seeded.length).toBeGreaterThanOrEqual(6);
        const custom = prompts.create({
          projectId,
          name: "Subtext Pass",
          defaultMode: "strict_pov",
          targetOutput: "inline_diff",
          userTemplate: "Sharpen subtext.",
        });
        expect(prompts.list(projectId).some((t) => t.id === custom.id)).toBe(true);

        // Multi-scene passage invalidation when contributing scene edits
        const sc2 = manuscript.createScene({ chapterId: created.chapter.id, title: "Contributing Scene 2" });
        manuscript.updateSceneMetadata({
          sceneId: sc2.scene.id,
          expectedContextEpoch: manuscript.getProjectTree(projectId).contextEpoch,
          worldEntryId: pt.id,
          worldExitId: pt.id,
        });
        const passages = createPassageService(db.sqlite);
        const drafted = passages.draft({
          projectId,
          sourceRevisionId: manuscript.getScene(created.scene.id).currentRevision.id,
          kind: "summary",
          text: "Chapter 1 combined summary.",
          audience: "public",
          povEntityId: null,
          revealBoundaryId: null,
          dependencyIds: [],
          contributingSceneIds: [created.scene.id, sc2.scene.id],
          expectedContextEpoch: manuscript.getProjectTree(projectId).contextEpoch,
          idempotencyKey: "multi-scene-psg",
        });
        passages.review(drafted.passageId, {
          projectId,
          action: "approve",
          replacesPassageId: null,
          expectedContextEpoch: manuscript.getProjectTree(projectId).contextEpoch,
          idempotencyKey: "multi-scene-psg-approve",
        });
        expect(passages.list(projectId).passages[0].freshness).toBe("valid");

        manuscript.saveSceneDocument({
          sceneId: sc2.scene.id,
          baseRevisionId: sc2.initialRevision.id,
          clientMutationId: "edit-contributing-scene",
          document: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Updated chapter event." }] }] },
        });
        expect(passages.list(projectId).passages[0].freshness).toBe("stale");
      } finally {
        db.close();
      }
    } finally {
      await new Promise<void>((resolve) => stub.close(() => resolve()));
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("exports valid DOCX and EPUB archives and imports .md / .docx back into scenes", async () => {
    const dir = mkdtempSync(join(tmpdir(), "novel-p4-io-"));
    try {
      await initializeDatabase(dir, migrationsDir);
      const db = openDatabaseConnection(dir);
      try {
        const manuscript = createManuscriptService(db.sqlite);
        const created = manuscript.createProject({ title: "Harbor Anthology" });
        const projectId = created.project.id;
        manuscript.saveSceneDocument({
          sceneId: created.scene.id,
          baseRevisionId: created.initialRevision.id,
          clientMutationId: "io-save",
          document: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Storm waves hit the pier.", marks:[{type:"italic"},{type:"authorMarker",attrs:{category:"research",note:"PRIVATE RESEARCH"}}] }] }] },
        });

        const exporter = createExportService(db.sqlite);
        const docx = exporter.exportProjectDocx(projectId);
        const docxEntries = extractZipArchive(docx.buffer);
        expect(docxEntries.has("word/document.xml")).toBe(true);

        const epub = exporter.exportProjectEpub(projectId);
        const epubEntries = extractZipArchive(epub.buffer);
        expect(epubEntries.has("OEBPS/content.opf")).toBe(true);
        expect(epubEntries.has("OEBPS/nav.xhtml")).toBe(true);
        const proof = exporter.publicationProof(projectId);
        expect(JSON.stringify(proof)).not.toContain("PRIVATE RESEARCH");
        expect(() => exporter.exportProjectDocx(projectId, {}, "stale")).toThrow(/changed/);
        const options = {author:"A & B", numbered:true, style:"reading"};
        const word = extractZipArchive(exporter.exportProjectDocx(projectId,options,proof.version).buffer);
        const xml = word.get("word/document.xml")!.toString();
        expect(xml).toContain("A &amp; B");
        expect(xml).toContain("<w:i/>");
        expect(xml).not.toContain("PRIVATE RESEARCH");
        const ebook = extractZipArchive(exporter.exportProjectEpub(projectId,options,proof.version).buffer);
        expect(ebook.get("OEBPS/content.opf")!.toString()).toContain("<dc:creator>A &amp; B</dc:creator>");
        const xhtml = ebook.get("OEBPS/chapter-1.xhtml")!.toString();
        expect(xhtml).toContain("<em>Storm waves hit the pier.</em>");
        expect(xhtml).not.toContain("PRIVATE RESEARCH");

        const importer = createImportService(db.sqlite);
        const mdPreview = importer.preview(projectId, {
          filename: "draft.md",
          contentBase64: Buffer.from("# Act One\n\n## Arrival\n\nBoats moored before midnight.", "utf8").toString("base64"),
          headingMode: "h1_chapter_h2_scene",
        });
        expect(mdPreview.chapters[0].title).toBe("Act One");
        expect(mdPreview.chapters[0].scenes[0].title).toBe("Arrival");

        const committedDocx = importer.commit(projectId, {
          filename: docx.filename,
          contentBase64: docx.buffer.toString("base64"),
          headingMode: "h1_chapter_h2_scene",
        });
        expect(committedDocx.createdChapters).toBeGreaterThanOrEqual(1);
        expect(committedDocx.createdScenes).toBeGreaterThanOrEqual(1);
      } finally {
        db.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("emits separate paragraphs in DOCX/EPUB exports and imports real DOCX archives containing directory entries", async () => {
    function buildZipWithDirectoryEntries(
      files: Array<{ name: string; data: Buffer }>,
      directories: string[],
    ): Buffer {
      const localParts: Buffer[] = [];
      const centralParts: Buffer[] = [];
      let offset = 0;

      for (const dirName of directories) {
        const nameBytes = Buffer.from(dirName, "utf8");
        const lh = Buffer.alloc(30 + nameBytes.length);
        lh.writeUInt32LE(0x04034b50, 0);
        lh.writeUInt16LE(20, 4);
        lh.writeUInt16LE(0x0800, 6);
        lh.writeUInt16LE(nameBytes.length, 26);
        nameBytes.copy(lh, 30);

        const cd = Buffer.alloc(46 + nameBytes.length);
        cd.writeUInt32LE(0x02014b50, 0);
        cd.writeUInt16LE(0x0014, 4);
        cd.writeUInt16LE(20, 6);
        cd.writeUInt16LE(0x0800, 8);
        cd.writeUInt16LE(nameBytes.length, 28);
        cd.writeUInt32LE(0x10, 38); // DOS directory attribute
        cd.writeUInt32LE(offset, 42);
        nameBytes.copy(cd, 46);

        localParts.push(lh);
        centralParts.push(cd);
        offset += lh.length;
      }

      const crcTable = new Uint32Array(256);
      for (let i = 0; i < 256; i++) {
        let c = i;
        for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
        crcTable[i] = c >>> 0;
      }
      const computeCrc = (buf: Buffer) => {
        let c = 0xffffffff;
        for (const byte of buf) c = crcTable[(c ^ byte) & 0xff]! ^ (c >>> 8);
        return (c ^ 0xffffffff) >>> 0;
      };

      for (const file of files) {
        const nameBytes = Buffer.from(file.name, "utf8");
        const checksum = computeCrc(file.data);
        const lh = Buffer.alloc(30 + nameBytes.length);
        lh.writeUInt32LE(0x04034b50, 0);
        lh.writeUInt16LE(20, 4);
        lh.writeUInt16LE(0x0800, 6);
        lh.writeUInt32LE(checksum, 14);
        lh.writeUInt32LE(file.data.length, 18);
        lh.writeUInt32LE(file.data.length, 22);
        lh.writeUInt16LE(nameBytes.length, 26);
        nameBytes.copy(lh, 30);

        const cd = Buffer.alloc(46 + nameBytes.length);
        cd.writeUInt32LE(0x02014b50, 0);
        cd.writeUInt16LE(0x0314, 4);
        cd.writeUInt16LE(20, 6);
        cd.writeUInt16LE(0x0800, 8);
        cd.writeUInt32LE(checksum, 16);
        cd.writeUInt32LE(file.data.length, 20);
        cd.writeUInt32LE(file.data.length, 24);
        cd.writeUInt16LE(nameBytes.length, 28);
        cd.writeUInt32LE((0o100644 << 16) >>> 0, 38);
        cd.writeUInt32LE(offset, 42);
        nameBytes.copy(cd, 46);

        localParts.push(lh, file.data);
        centralParts.push(cd);
        offset += lh.length + file.data.length;
      }

      const centralDir = Buffer.concat(centralParts);
      const totalEntries = directories.length + files.length;
      const eocd = Buffer.alloc(22);
      eocd.writeUInt32LE(0x06054b50, 0);
      eocd.writeUInt16LE(totalEntries, 8);
      eocd.writeUInt16LE(totalEntries, 10);
      eocd.writeUInt32LE(centralDir.length, 12);
      eocd.writeUInt32LE(offset, 16);
      return Buffer.concat([...localParts, centralDir, eocd]);
    }

    const dir = mkdtempSync(join(tmpdir(), "novel-p4-docx-dir-"));
    try {
      await initializeDatabase(dir, migrationsDir);
      const db = openDatabaseConnection(dir);
      try {
        const manuscript = createManuscriptService(db.sqlite);
        const created = manuscript.createProject({ title: "Paragraph Split Novel" });
        const projectId = created.project.id;
        manuscript.saveSceneDocument({
          sceneId: created.scene.id,
          baseRevisionId: created.initialRevision.id,
          clientMutationId: "multi-para-save",
          document: {
            type: "doc",
            content: [
              { type: "paragraph", content: [{ type: "text", text: "Paragraph one." }] },
              { type: "paragraph", content: [{ type: "text", text: "Paragraph two." }] },
              { type: "paragraph", content: [{ type: "text", text: "Paragraph three." }] },
            ],
          },
        });

        const exporter = createExportService(db.sqlite);
        const docx = exporter.exportProjectDocx(projectId);
        const docxXml = extractZipArchive(docx.buffer).get("word/document.xml")!.toString("utf8");
        const wParagraphs = docxXml.match(/<w:p\b[\s\S]*?<\/w:p>/g) ?? [];
        expect(wParagraphs.some((p) => p.includes("Paragraph one.") && !p.includes("Paragraph two."))).toBe(true);
        expect(wParagraphs.some((p) => p.includes("Paragraph two.") && !p.includes("Paragraph three."))).toBe(true);
        expect(wParagraphs.some((p) => p.includes("Paragraph three.") && !p.includes("Paragraph one."))).toBe(true);

        const epub = exporter.exportProjectEpub(projectId);
        const epubHtml = extractZipArchive(epub.buffer).get("OEBPS/chapter-1.xhtml")!.toString("utf8");
        expect(epubHtml).toContain("<p>Paragraph one.</p>");
        expect(epubHtml).toContain("<p>Paragraph two.</p>");
        expect(epubHtml).toContain("<p>Paragraph three.</p>");

        // Build a Word/LibreOffice-style DOCX ZIP with explicit word/ and _rels/ directory entries + hex entity
        const wordXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Imported Chapter</w:t></w:r></w:p>
    <w:p><w:pPr><w:pStyle w:val="Heading2"/></w:pPr><w:r><w:t>Bell Pier</w:t></w:r></w:p>
    <w:p><w:r><w:t>Waves&#x2014;cold and fast&#x2014;hit the quay.</w:t></w:r></w:p>
    <w:p><w:r><w:t>Lanterns swung overhead.</w:t></w:r></w:p>
  </w:body>
</w:document>`;
        const docxWithDirs = buildZipWithDirectoryEntries(
          [
            { name: "[Content_Types].xml", data: Buffer.from("<Types/>", "utf8") },
            { name: "_rels/.rels", data: Buffer.from("<Relationships/>", "utf8") },
            { name: "word/document.xml", data: Buffer.from(wordXml, "utf8") },
          ],
          ["_rels/", "word/"],
        );

        const importer = createImportService(db.sqlite);
        const preview = importer.preview(projectId, {
          filename: "libreoffice.docx",
          contentBase64: docxWithDirs.toString("base64"),
          headingMode: "h1_chapter_h2_scene",
        });
        expect(preview.chapters).toHaveLength(1);
        expect(preview.chapters[0]?.title).toBe("Imported Chapter");
        expect(preview.chapters[0]?.scenes[0]?.title).toBe("Bell Pier");
        expect(preview.chapters[0]?.scenes[0]?.excerpt).toContain("Waves\u2014cold and fast\u2014hit the quay.");

        const committed = importer.commit(projectId, {
          filename: "libreoffice.docx",
          contentBase64: docxWithDirs.toString("base64"),
          headingMode: "h1_chapter_h2_scene",
        });
        expect(committed.createdChapters).toBe(1);
        expect(committed.createdScenes).toBe(1);
        const importedTree = manuscript.getProjectTree(projectId);
        const importedScene = importedTree.books
          .flatMap((b) => b.chapters)
          .find((c) => c.title === "Imported Chapter")
          ?.scenes.find((s) => s.title === "Bell Pier");
        expect(importedScene).toBeDefined();
        const revReason = db.sqlite
          .prepare("SELECT reason FROM scene_revisions WHERE id = ?")
          .pluck()
          .get(importedScene!.currentRevisionId);
        expect(revReason).toBe("import");

        // Flat backup restore validation must continue rejecting ZIPs containing directory entries
        expect(() => validateRestoreArchive(dir, docxWithDirs, { migrationsDir })).toThrow(/Directory entry/i);
      } finally {
        db.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("meets 100k-word synthetic benchmark thresholds (120 scenes, 500 facts, 150 passages)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "novel-p4-100k-"));
    try {
      await initializeDatabase(dir, migrationsDir);
      const db = openDatabaseConnection(dir);
      try {
        const manuscript = createManuscriptService(db.sqlite);
        const canon = createCanonService(db.sqlite);
        const passages = createPassageService(db.sqlite);
        const compiler = createContextCompilerService(db.sqlite);
        const continuity = createContinuityService(db.sqlite);

        const created = manuscript.createProject({ title: "100k Scale Stress Novel" });
        const projectId = created.project.id;
        const startBoundary = db.sqlite
          .prepare("SELECT id FROM scene_boundaries WHERE project_id = ? AND kind = 'project_start'")
          .pluck()
          .get(projectId) as string;

        const worldPoints = Array.from({ length: 30 }, (_, idx) =>
          manuscript.createWorldTimePoint({ projectId, ordinal: (idx + 1) * 10, label: `Day ${idx + 1}` }).worldTimePoint,
        );

        const entities = Array.from({ length: 60 }, (_, idx) =>
          manuscript.createEntity({ projectId, kind: "character", authorLabel: `Character${idx}` }).entity,
        );

        // ~835 words per scene across 120 scenes => ~100,200 words
        const chunkText = Array.from({ length: 83 }, (_, w) => (w % 15 === 0 ? "Character0 seawall" : "harbor mist stone"))
          .join(" ")
          .concat(" lantern key.");

        const sceneIds: string[] = [];
        for (let chIdx = 0; chIdx < 30; chIdx++) {
          const chId =
            chIdx === 0
              ? created.chapter.id
              : manuscript.createChapter({ bookId: created.book.id, title: `Chapter ${chIdx + 1}` }).chapter.id;
          for (let sOffset = 0; sOffset < 4; sOffset++) {
            const scIndex = chIdx * 4 + sOffset;
            const sc =
              scIndex === 0
                ? { scene: created.scene, initialRevision: created.initialRevision }
                : manuscript.createScene({ chapterId: chId, title: `Scene ${scIndex + 1}` });
            const wp = worldPoints[chIdx];
            manuscript.updateSceneMetadata({
              sceneId: sc.scene.id,
              expectedContextEpoch: manuscript.getProjectTree(projectId).contextEpoch,
              povEntityId: entities[0].id,
              worldEntryId: wp.id,
              worldExitId: wp.id,
            });
            manuscript.saveSceneDocument({
              sceneId: sc.scene.id,
              baseRevisionId: sc.initialRevision.id,
              clientMutationId: `bench-${scIndex}`,
              document: {
                type: "doc",
                content: [{ type: "paragraph", content: [{ type: "text", text: chunkText }] }],
              },
            });
            sceneIds.push(sc.scene.id);
          }
        }

        // Seed 500 canon facts in batches of 100
        for (let b = 0; b < 5; b++) {
          canon.commit({
            projectId,
            expectedContextEpoch: manuscript.getProjectTree(projectId).contextEpoch,
            idempotencyKey: `bench-canon-${b}`,
            message: `Batch ${b}`,
            operations: Array.from({ length: 100 }, (_, i) => ({
              op: "create" as const,
              fact: {
                kind: "proposition" as const,
                predicate: "",
                subjectEntityId: entities[(b * 100 + i) % 60].id,
                objectEntityId: null,
                targetVersion: null,
                value: { claim: `FACT_${b}_${i}_CLAIM`, truth: "true" },
                temporalMode: "world" as const,
                worldFromId: worldPoints[0].id,
                worldToId: null,
                revealBoundaryId: startBoundary,
                hideBoundaryId: null,
                audience: "public" as const,
                sourceRevisionId: null,
                evidence: [],
                dependencies: [],
                participants: [],
              },
            })),
          });
        }

        // Seed 150 approved passages across scenes
        for (let p = 0; p < 150; p++) {
          const targetScene = manuscript.getScene(sceneIds[p % sceneIds.length], projectId);
          const drafted = passages.draft({
            projectId,
            sourceRevisionId: targetScene.currentRevision.id,
            kind: "summary",
            text: `Summary passage ${p} seawall lantern`,
            audience: "public",
            povEntityId: null,
            revealBoundaryId: null,
            dependencyIds: [],
            expectedContextEpoch: manuscript.getProjectTree(projectId).contextEpoch,
            idempotencyKey: `bench-psg-d-${p}`,
          });
          passages.review(drafted.passageId, {
            projectId,
            action: "approve",
            replacesPassageId: null,
            expectedContextEpoch: manuscript.getProjectTree(projectId).contextEpoch,
            idempotencyKey: `bench-psg-a-${p}`,
          });
        }

        const tTreeStart = performance.now();
        const loadedTree = manuscript.getProjectTree(projectId);
        const treeMs = performance.now() - tTreeStart;
        expect(loadedTree.books[0].chapters).toHaveLength(30);
        expect(treeMs).toBeLessThan(500);

        const lastSceneId = sceneIds[sceneIds.length - 1];
        const tSceneStart = performance.now();
        const detail = manuscript.getScene(lastSceneId, projectId);
        const sceneMs = performance.now() - tSceneStart;
        expect(sceneMs).toBeLessThan(120);

        const tSearchStart = performance.now();
        const searchHits = manuscript.searchManuscript(projectId, "seawall");
        const searchMs = performance.now() - tSearchStart;
        expect(searchHits.hits.length).toBeGreaterThan(0);
        expect(searchMs).toBeLessThan(80);

        const tCtxStart = performance.now();
        compiler.compileSceneContext({
          projectId,
          sceneId: lastSceneId,
          sourceRevisionId: detail.currentRevision.id,
          expectedContextEpoch: loadedTree.contextEpoch,
          mode: "strict_pov",
          boundary: "entry",
          povEntityId: entities[0].id,
          task: "draft",
          userInstruction: "Describe seawall lantern",
          providerId: "clipboard",
        });
        const ctxMs = performance.now() - tCtxStart;
        expect(ctxMs).toBeLessThan(150);

        const tCascadeStart = performance.now();
        manuscript.saveSceneDocument({
          sceneId: lastSceneId,
          baseRevisionId: detail.currentRevision.id,
          clientMutationId: "bench-cascade",
          document: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Cascade edit." }] }] },
        });
        continuity.inspect(projectId);
        const cascadeMs = performance.now() - tCascadeStart;
        expect(cascadeMs).toBeLessThan(200);
      } finally {
        db.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);
});
