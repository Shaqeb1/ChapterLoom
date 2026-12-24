import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it, vi } from "vitest";
import { openDatabaseConnection } from "../src/db/connection.ts";
import { initializeDatabase } from "../src/db/migrations.ts";
import { closeRuntimeDatabase, getRuntimeDatabase } from "../src/db/runtime.ts";
import { RESTORE_JOURNAL_FILENAME, verifyDatabaseHealth } from "../src/db/sqlite-snapshot.ts";
import { AppServiceError } from "../src/domain/errors.ts";
import { createZipArchive, extractZipArchive } from "../src/domain/zip.ts";
import {
  createExportService,
  extractSemanticExportSignature,
} from "../src/services/export-service.ts";
import { createManuscriptService } from "../src/services/manuscript-service.ts";
import {
  commitStagedRestore,
  createBackupArchive,
  listBackups,
  readBackupArchiveFile,
  selectBackupIdsToPrune,
  validateRestoreArchive,
} from "../src/services/recovery-service.ts";

const migrationsDir = fileURLToPath(new URL("../migrations/", import.meta.url));

function makeDoc(paragraphs: Array<{ text: string; marks?: Array<{ type: string }> }>) {
  return {
    type: "doc" as const,
    content: paragraphs.map((p) => ({
      type: "paragraph" as const,
      content: [{ type: "text" as const, text: p.text, ...(p.marks ? { marks: p.marks } : {}) }],
    })),
  };
}

describe("P1.6 export, backup, rotation, and recoverable restore", () => {
  const tempDirs: string[] = [];
  let origDataDir: string | undefined;

  function makeTempDir(prefix: string): string {
    const dir = mkdtempSync(join(tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(() => {
    closeRuntimeDatabase();
    if (origDataDir === undefined) delete process.env.NOVEL_STUDIO_DATA_DIR;
    else process.env.NOVEL_STUDIO_DATA_DIR = origDataDir;
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("exports Markdown in manuscript reading order and completes a lossless semantic JSON round trip", async () => {
    const srcDir = makeTempDir("novel-studio-p16-src-");
    const dstDir = makeTempDir("novel-studio-p16-dst-");

    await initializeDatabase(srcDir, migrationsDir);
    await initializeDatabase(dstDir, migrationsDir);

    const srcConn = openDatabaseConnection(srcDir);
    const dstConn = openDatabaseConnection(dstDir);
    try {
      const svc = createManuscriptService(srcConn.sqlite);
      const created = svc.createProject({ title: "The Glass Archipelago", genre: "Maritime Mystery" });
      const projectId = created.project.id;

      // Write prose + snapshot + second edit on Scene 1
      const s1Save1 = svc.saveSceneDocument({
        sceneId: created.scene.id,
        projectId,
        baseRevisionId: created.initialRevision.id,
        clientMutationId: "exp-1",
        reason: "snapshot",
        document: makeDoc([{ text: "Lanterns flickered along Pier Nine.", marks: [{ type: "italic" }] }]),
      });
      const s1Save2 = svc.saveSceneDocument({
        sceneId: created.scene.id,
        projectId,
        baseRevisionId: s1Save1.revisionId,
        clientMutationId: "exp-2",
        document: {
          type: "doc",
          content: [
            { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "Dawn Watch" }] },
            {
              type: "paragraph",
              content: [
                { type: "text", text: "Mara checked the " },
                { type: "text", text: "chronometer", marks: [{ type: "bold" }] },
                { type: "text", text: " twice." },
              ],
            },
          ],
        },
      });

      // Second book + second chapter + scene 2, plus archived scene 3
      const book2 = svc.createBook({ projectId, title: "Book Two: Ebb Tide" });
      const ch2 = svc.createChapter({ bookId: book2.book.id, title: "Channel Fog" });
      const scene2 = svc.createScene({ chapterId: ch2.chapter.id, title: "Harbor Bells" });
      svc.saveSceneDocument({
        sceneId: scene2.scene.id,
        projectId,
        baseRevisionId: scene2.initialRevision.id,
        clientMutationId: "exp-3",
        document: makeDoc([{ text: "The bell buoy tolled in the fog." }]),
      });

      const archivedScene = svc.createScene({ chapterId: created.chapter.id, title: "Cut Prologue" });
      svc.saveSceneDocument({
        sceneId: archivedScene.scene.id,
        projectId,
        baseRevisionId: archivedScene.initialRevision.id,
        clientMutationId: "exp-4",
        document: makeDoc([{ text: "SHOULD_NOT_APPEAR_IN_MARKDOWN_PROLOGUE" }]),
      });
      const treeBeforeArchive = svc.getProjectTree(projectId);
      svc.archiveScene({
        sceneId: archivedScene.scene.id,
        projectId,
        expectedContextEpoch: treeBeforeArchive.contextEpoch,
      });

      // Reorder Book Two ahead of Book 1 to prove Markdown follows seriesOrder
      const treeNow = svc.getProjectTree(projectId);
      svc.reorderHierarchy({
        projectId,
        expectedContextEpoch: treeNow.contextEpoch,
        moves: [{ id: book2.book.id, parentId: projectId, position: 0 }],
      });

      // Story Bible entities + attachments + one soft-removed entity
      const mara = svc.createEntity({
        projectId,
        kind: "character",
        authorLabel: "Mara Vale",
        authorNotes: "PRIVATE_AUTHOR_NOTE_DO_NOT_LEAK",
      });
      const astrolabe = svc.createEntity({
        projectId,
        kind: "item",
        authorLabel: "Brass Astrolabe",
        authorNotes: "Missing sapphire lens",
      });
      const cutEntity = svc.createEntity({
        projectId,
        kind: "location",
        authorLabel: "Removed Cove",
      });
      svc.attachEntityToScene({ sceneId: created.scene.id, entityId: mara.entity.id });
      svc.attachEntityToScene({ sceneId: scene2.scene.id, entityId: astrolabe.entity.id });
      svc.removeEntity({ entityId: cutEntity.entity.id });

      const expSvc = createExportService(srcConn.sqlite);
      const md = expSvc.exportProjectMarkdown(projectId);

      // Reading order: Book Two ("Harbor Bells") precedes Book 1 ("Dawn Watch"), separated by ---
      const bellIdx = md.markdown.indexOf("#### Harbor Bells");
      const scene1Idx = md.markdown.indexOf("#### Scene 1");
      const sepIdx = md.markdown.indexOf("\n---\n");
      expect(bellIdx).toBeGreaterThan(0);
      expect(sepIdx).toBeGreaterThan(bellIdx);
      expect(scene1Idx).toBeGreaterThan(sepIdx);
      expect(md.markdown).toContain("**chronometer**");
      expect(md.markdown).toContain("## Dawn Watch");
      expect(md.markdown).not.toContain("Cut Prologue");
      expect(md.markdown).not.toContain("SHOULD_NOT_APPEAR_IN_MARKDOWN_PROLOGUE");
      expect(md.markdown).not.toContain("PRIVATE_AUTHOR_NOTE_DO_NOT_LEAK");

      // Portable JSON round trip into isolated fresh database
      const jsonExport = expSvc.exportProjectPortableJson(projectId);
      expect(jsonExport.payload.formatVersion).toBe("novel-studio.export.v1");

      const dstExportSvc = createExportService(dstConn.sqlite);
      const imported = dstExportSvc.importPortableJson(JSON.parse(JSON.stringify(jsonExport.payload)), {
        migrationsDir,
      });
      expect(imported.projectId).toBe(projectId);
      expect(imported.importedScenes).toBe(3); // 2 active + 1 archived
      expect(imported.importedEntities).toBe(3); // 2 active + 1 soft-removed
      expect(imported.importedAttachments).toBe(2);

      // Re-export from target DB and compare semantic payload completely
      const roundTripped = dstExportSvc.exportProjectPortableJson(projectId);
      expect(extractSemanticExportSignature(roundTripped.payload)).toEqual(
        extractSemanticExportSignature(jsonExport.payload),
      );

      // Verify restored reading order, prose, revision history, and scene attachments through manuscript service
      const dstManuscript = createManuscriptService(dstConn.sqlite);
      const dstTree = dstManuscript.getProjectTree(projectId);
      expect(dstTree.books.map((b) => b.title)).toEqual(["Book Two: Ebb Tide", "Book 1"]);
      expect(dstTree.archived.scenes.map((s) => s.id)).toEqual([archivedScene.scene.id]);

      const dstScene1 = dstManuscript.getScene(created.scene.id, projectId);
      expect(dstScene1.scene.seriesOrder).toBe(2);
      expect(dstScene1.currentRevision.id).toBe(s1Save2.revisionId);
      expect(dstScene1.currentRevision.proseText).toContain("Mara checked the chronometer twice.");
      expect(dstScene1.attachments.map((a) => a.entityId)).toEqual([mara.entity.id]);
      expect(dstManuscript.listSceneRevisions({ sceneId: created.scene.id, projectId }).total).toBe(3);

      const sceneEntitiesAfterImport = extractSemanticExportSignature(roundTripped.payload).sceneEntities;
      expect(sceneEntitiesAfterImport).toHaveLength(2);
      expect(sceneEntitiesAfterImport).toContainEqual({
        sceneId: created.scene.id,
        entityId: mara.entity.id,
        attachedBy: "author",
      });
      expect(sceneEntitiesAfterImport).toContainEqual({
        sceneId: scene2.scene.id,
        entityId: astrolabe.entity.id,
        attachedBy: "author",
      });

      // Reject tampered contentHash on JSON import
      const tampered = structuredClone(jsonExport.payload);
      tampered.revisions[0].contentHash = "0".repeat(64);
      expect(() => dstExportSvc.importPortableJson(tampered, { migrationsDir })).toThrowError(AppServiceError);
    } finally {
      srcConn.close();
      dstConn.close();
    }
  });

  it("preserves canon provenance and world points in portable JSON round trips and rejects unsafe ZIP entries", async () => {
    const srcDir = makeTempDir("novel-studio-p16-canon-src-");
    const dstDir = makeTempDir("novel-studio-p16-canon-dst-");
    await initializeDatabase(srcDir, migrationsDir);
    await initializeDatabase(dstDir, migrationsDir);

    const srcConn = openDatabaseConnection(srcDir);
    const dstConn = openDatabaseConnection(dstDir);
    try {
      const svc = createManuscriptService(srcConn.sqlite);
      const created = svc.createProject({ title: "Canon Provenance Novel" });
      const projectId = created.project.id;
      const entity = svc.createEntity({ projectId, kind: "character", authorLabel: "Elias" });

      // Seed valid world point + canon commit + version + head + evidence to verify round trip provenance preservation
      srcConn.sqlite
        .prepare("INSERT INTO world_time_points (id, project_id, ordinal, label) VALUES (?, ?, ?, ?)")
        .run("wtp_1", projectId, 10, "Chapter 10");
      srcConn.sqlite
        .prepare(
          "INSERT INTO canon_commits (id, project_id, revision, action, message, idempotency_key) VALUES (?, ?, ?, ?, ?, ?)",
        )
        .run("cmt_1", projectId, 1, "approve", "Approved test state", "idem_canon_1");
      srcConn.sqlite
        .prepare(
          `INSERT INTO canon_versions (
            id, project_id, logical_id, version_no, kind, subject_entity_id, predicate, object_entity_id,
            target_version_id, value_json, temporal_mode, world_from_id, world_to_id,
            reveal_boundary_id, hide_boundary_id, audience, source_revision_id, commit_id
          ) VALUES (?, ?, ?, ?, 'state', ?, 'hand_injury', NULL, NULL, '{"value":"NONE"}', 'world', ?, NULL, ?, NULL, 'public', ?, ?)`,
        )
        .run(
          "cv_1",
          projectId,
          "log_1",
          1,
          entity.entity.id,
          "wtp_1",
          created.boundaries.entry.id,
          created.initialRevision.id,
          "cmt_1",
        );
      srcConn.sqlite
        .prepare(
          "INSERT INTO canon_heads (project_id, logical_id, version_id, lifecycle, freshness, updated_commit_id) VALUES (?, ?, ?, 'active', 'valid', ?)",
        )
        .run(projectId, "log_1", "cv_1", "cmt_1");

      const insertPassage = srcConn.sqlite.prepare(`INSERT INTO context_passages
        (id, project_id, source_revision_id, text, kind, audience, reveal_boundary_id,
         covers_through_boundary_id, world_through_id, approval, freshness)
        VALUES (?, ?, ?, ?, 'summary', 'public', ?, ?, ?, 'pending', ?)`);
      for (const [id, freshness] of [["passage_approved", "stale"], ["passage_pending", "valid"], ["passage_rejected", "valid"]]) {
        insertPassage.run(id, projectId, created.initialRevision.id, id, created.boundaries.entry.id, created.boundaries.exit.id, "wtp_1", freshness);
        srcConn.sqlite.prepare("INSERT INTO passage_dependencies (project_id, passage_id, canon_version_id) VALUES (?, ?, ?)")
          .run(projectId, id, "cv_1");
      }
      srcConn.sqlite.prepare("UPDATE context_passages SET approval = 'approved' WHERE id = ?").run("passage_approved");
      srcConn.sqlite.prepare("UPDATE context_passages SET approval = 'rejected' WHERE id = ?").run("passage_rejected");

      const exported = createExportService(srcConn.sqlite).exportProjectPortableJson(projectId).payload;
      const dstExport = createExportService(dstConn.sqlite);
      const invalidExport = structuredClone(exported);
      invalidExport.canon.passageDependencies[0].canonVersionId = "missing_version";
      expect(() => dstExport.importPortableJson(invalidExport, { migrationsDir })).toThrow();
      expect(dstConn.sqlite.prepare("SELECT COUNT(*) AS count FROM projects").get()).toEqual({ count: 0 });
      dstExport.importPortableJson(exported, { migrationsDir });
      const reExported = dstExport.exportProjectPortableJson(projectId).payload;
      expect(extractSemanticExportSignature(reExported)).toEqual(extractSemanticExportSignature(exported));
      expect(reExported.canon.versions).toHaveLength(1);
      expect(reExported.canon.heads).toHaveLength(1);
      expect(reExported.canon.contextPassages).toHaveLength(3);
      expect(reExported.canon.passageDependencies).toHaveLength(3);
      expect(() => dstConn.sqlite.prepare("DELETE FROM passage_dependencies WHERE passage_id = ?").run("passage_approved")).toThrow();

      // ZIP safety: traversal names and oversized archives must be rejected cleanly
      expect(() => createZipArchive([{ name: "../escape.txt", data: Buffer.from("x") }])).toThrowError(AppServiceError);
      expect(() => createZipArchive([{ name: "sub\\evil.txt", data: Buffer.from("x") }])).toThrowError(AppServiceError);

      const largeArchive = createZipArchive([
        { name: "manifest.json", data: Buffer.alloc(1024, 65) },
      ]);
      expect(() =>
        extractZipArchive(largeArchive, { maxEntryBytes: 512, maxTotalUncompressedBytes: 512 }),
      ).toThrowError(AppServiceError);
    } finally {
      srcConn.close();
      dstConn.close();
    }
  });

  it("rejects backups exceeding restore limits without rotating an existing backup", async () => {
    const dir = makeTempDir("novel-studio-backup-limits-");
    await initializeDatabase(dir, migrationsDir);
    const conn = await getRuntimeDatabase(dir);
    createManuscriptService(conn.sqlite).createProject({ title: "Synthetic" });
    const { backup } = await createBackupArchive(dir, { migrationsDir, existingSqlite: conn.sqlite });
    conn.sqlite.exec("CREATE TABLE synthetic_payload (data BLOB)");
    conn.sqlite.prepare("INSERT INTO synthetic_payload VALUES (randomblob(?))").run(52 * 1024 * 1024);
    await expect(createBackupArchive(dir, { migrationsDir, existingSqlite: conn.sqlite })).rejects.toThrow("too large to restore");
    expect(readBackupArchiveFile(dir, backup.backupId).buffer.length).toBeGreaterThan(0);
    conn.sqlite.exec("DELETE FROM synthetic_payload");
    conn.sqlite.exec("VACUUM");
    conn.sqlite.prepare("INSERT INTO synthetic_payload VALUES (zeroblob(?))").run(129 * 1024 * 1024);
    await expect(createBackupArchive(dir, { migrationsDir, existingSqlite: conn.sqlite })).rejects.toThrow("too large to restore");
    expect(listBackups(dir).backups.map(item => item.backupId)).toContain(backup.backupId);
  }, 60000);

  it("uses snapshot metadata when a save occurs during backup and restores the archive", async () => {
    const srcDir = makeTempDir("novel-studio-backup-race-src-");
    const dstDir = makeTempDir("novel-studio-backup-race-dst-");
    await initializeDatabase(srcDir, migrationsDir);
    await initializeDatabase(dstDir, migrationsDir);
    const conn = await getRuntimeDatabase(srcDir);
    const writer = openDatabaseConnection(srcDir);
    try {
      const manuscript = createManuscriptService(conn.sqlite);
      const created = manuscript.createProject({ title: "Concurrent backup" });
      const originalBackup = conn.sqlite.backup.bind(conn.sqlite);
      const spy = vi.spyOn(conn.sqlite, "backup").mockImplementation((...args) => {
        createManuscriptService(writer.sqlite).saveSceneDocument({
          projectId: created.project.id,
          sceneId: created.scene.id,
          baseRevisionId: created.initialRevision.id,
          clientMutationId: "backup-race-save",
          document: makeDoc([{ text: "Saved while backup starts." }]),
        });
        return originalBackup(...args);
      });
      try {
        const { backup } = await createBackupArchive(srcDir, { migrationsDir, existingSqlite: conn.sqlite });
        const { buffer } = readBackupArchiveFile(srcDir, backup.backupId);
        const validated = validateRestoreArchive(dstDir, buffer, { migrationsDir });
        expect(backup.manifest.recordCounts.sceneRevisions).toBe(2);
        expect(validated.preview.counts.sceneRevisions).toBe(2);
        await commitStagedRestore(dstDir, {
          validationId: validated.validationId,
          archiveSha256: validated.archiveSha256,
          confirm: true,
        }, { migrationsDir });
        const restored = await getRuntimeDatabase(dstDir);
        expect(createManuscriptService(restored.sqlite).getScene(created.scene.id, created.project.id).currentRevision.proseText)
          .toBe("Saved while backup starts.");
      } finally {
        spy.mockRestore();
      }
    } finally {
      writer.close();
    }
  });

  it("creates a consistent WAL backup archive, rejects corrupt/incompatible archives, and restores into a separate DB", async () => {
    const srcDir = makeTempDir("novel-studio-p16-bkp-src-");
    const restoreDir = makeTempDir("novel-studio-p16-bkp-dst-");

    await initializeDatabase(srcDir, migrationsDir);
    await initializeDatabase(restoreDir, migrationsDir);

    origDataDir = process.env.NOVEL_STUDIO_DATA_DIR;
    process.env.NOVEL_STUDIO_DATA_DIR = srcDir;

    const srcConn = await getRuntimeDatabase(srcDir);
    const svc = createManuscriptService(srcConn.sqlite);
    const seeded = svc.ensureFirstManuscriptSeed();
    const projectId = seeded.projectId!;
    const sceneId = svc.getProjectTree(projectId).books[0].chapters[0].scenes[0].id;
    const initialRevId = svc.getScene(sceneId, projectId).currentRevision.id;

    // Put a secret row in app_settings to verify backups strip secret keys cleanly
    srcConn.sqlite
      .prepare("INSERT INTO app_settings (key, value_json) VALUES (?, ?)")
      .run("provider_api_secret", JSON.stringify({ key: "DO_NOT_BACKUP_THIS" }));

    const rev1 = svc.saveSceneDocument({
      sceneId,
      projectId,
      baseRevisionId: initialRevId,
      clientMutationId: "bkp-1",
      document: makeDoc([{ text: "Harbor mist settled over the docks." }]),
    });
    const rev2 = svc.saveSceneDocument({
      sceneId,
      projectId,
      baseRevisionId: rev1.revisionId,
      clientMutationId: "bkp-2",
      document: makeDoc([{ text: "Harbor mist settled over the silent docks." }]),
    });
    const entity = svc.createEntity({
      projectId,
      kind: "location",
      authorLabel: "North Breakwater",
      authorNotes: "Sea wall note",
    });
    svc.attachEntityToScene({ sceneId, entityId: entity.entity.id });

    // Create verified consistent backup archive while WAL connection is open
    const { backup } = await createBackupArchive(srcDir, {
      label: "Before restore test",
      migrationsDir,
      existingSqlite: srcConn.sqlite,
    });
    const { buffer: archiveBytes } = readBackupArchiveFile(srcDir, backup.backupId);

    // Ensure zip contents exclude secrets and pass ZIP verification
    const zipEntries = extractZipArchive(archiveBytes);
    expect(Array.from(zipEntries.keys()).sort()).toEqual(["checksums.sha256", "manifest.json", "novel-studio.sqlite"]);
    const manifestJson = JSON.parse(zipEntries.get("manifest.json")!.toString("utf8")) as {
      excludesSecretsAndCaches: boolean;
      recordCounts: { sceneRevisions: number; activeEntities: number; sceneEntities: number };
    };
    expect(manifestJson.excludesSecretsAndCaches).toBe(true);
    expect(manifestJson.recordCounts.sceneRevisions).toBe(3);
    expect(manifestJson.recordCounts.activeEntities).toBe(1);
    expect(manifestJson.recordCounts.sceneEntities).toBe(1);

    // Inspect backed-up sqlite directly to ensure secret row is absent
    const inspectPath = join(makeTempDir("novel-studio-p16-inspect-"), "snapshot.sqlite");
    writeFileSync(inspectPath, zipEntries.get("novel-studio.sqlite")!);
    const inspectDb = new Database(inspectPath, { readonly: true, fileMustExist: true });
    try {
      expect(inspectDb.prepare("SELECT * FROM app_settings WHERE key = 'provider_api_secret'").all()).toEqual([]);
    } finally {
      inspectDb.close();
    }

    // Seed different state inside restoreDir first so we prove pre-restore backup + overwrite
    const dstConnInitial = await getRuntimeDatabase(restoreDir);
    const dstSvcInitial = createManuscriptService(dstConnInitial.sqlite);
    const tempDstProj = dstSvcInitial.createProject({ title: "Temporary Placeholder" });
    expect(tempDstProj.project.title).toBe("Temporary Placeholder");

    // 1. Corrupt archive & traversal & incompatible schema must reject while preserving restoreDir
    expect(() => validateRestoreArchive(restoreDir, Buffer.from("not a zip"), { migrationsDir })).toThrowError(
      AppServiceError,
    );

    const badZipWithTraversal = (() => {
      const buf = createZipArchive([
        { name: "manifest.json", data: zipEntries.get("manifest.json")! },
        { name: "novel-studio.sqlite", data: zipEntries.get("novel-studio.sqlite")! },
        { name: "checksums.sha256", data: zipEntries.get("checksums.sha256")! },
      ]);
      // Corrupt a byte inside ZIP payload
      const corrupted = Buffer.from(buf);
      corrupted[Math.floor(corrupted.length / 2)] ^= 0xff;
      return corrupted;
    })();
    expect(() => validateRestoreArchive(restoreDir, badZipWithTraversal, { migrationsDir })).toThrowError(
      AppServiceError,
    );

    // Newer/unknown schema version rejected (422)
    const futureManifest = JSON.parse(zipEntries.get("manifest.json")!.toString("utf8")) as Record<string, unknown>;
    futureManifest.schemaMigrations = [
      ...(futureManifest.schemaMigrations as Array<{ version: string; checksum: string }>),
      { version: "0999_future.sql", checksum: "a".repeat(64) },
    ];
    const futureManifestBuf = Buffer.from(JSON.stringify(futureManifest), "utf8");
    const { createHash } = await import("node:crypto");
    const futureChecksums = Buffer.from(
      `${createHash("sha256").update(futureManifestBuf).digest("hex")} *manifest.json\n${
        createHash("sha256").update(zipEntries.get("novel-studio.sqlite")!).digest("hex")
      } *novel-studio.sqlite\n`,
      "utf8",
    );
    const incompatibleArchive = createZipArchive([
      { name: "manifest.json", data: futureManifestBuf },
      { name: "novel-studio.sqlite", data: zipEntries.get("novel-studio.sqlite")! },
      { name: "checksums.sha256", data: futureChecksums },
    ]);
    try {
      validateRestoreArchive(restoreDir, incompatibleArchive, { migrationsDir });
      throw new Error("Expected incompatible schema rejection");
    } catch (err) {
      expect(err).toBeInstanceOf(AppServiceError);
      expect((err as AppServiceError).status).toBe(422);
    }

    // Confirm restoreDir was untouched by rejected validations
    expect(dstSvcInitial.listProjects().map((p) => p.title)).toEqual(["Temporary Placeholder"]);

    // 2. Valid staged restore into separate database restoreDir
    const validated = validateRestoreArchive(restoreDir, archiveBytes, { migrationsDir });
    expect(validated.preview.compatible).toBe(true);
    expect(validated.preview.ftsRebuilt).toBe(true);
    expect(validated.preview.temporalCheckPassed).toBe(true);
    expect(validated.preview.counts.sceneRevisions).toBe(3);

    const committed = await commitStagedRestore(
      restoreDir,
      {
        validationId: validated.validationId,
        archiveSha256: validated.archiveSha256,
        confirm: true,
      },
      { migrationsDir },
    );
    expect(committed.restored).toBe(true);
    expect(committed.preRestoreBackup.kind).toBe("pre-restore");

    // Reopen restored DB and verify integrity, FKs, prose, revisions, order, and attachments
    const restoredConn = await getRuntimeDatabase(restoreDir);
    verifyDatabaseHealth(restoredConn.sqlite, "Restored target DB");
    const restoredSvc = createManuscriptService(restoredConn.sqlite);
    const restoredProjects = restoredSvc.listProjects();
    expect(restoredProjects.map((p) => p.id)).toEqual([projectId]);

    const restoredScene = restoredSvc.getScene(sceneId, projectId);
    expect(restoredScene.currentRevision.id).toBe(rev2.revisionId);
    expect(restoredScene.currentRevision.proseText).toBe("Harbor mist settled over the silent docks.");
    expect(restoredScene.attachments.map((a) => a.entityId)).toEqual([entity.entity.id]);
    expect(restoredSvc.listSceneRevisions({ sceneId, projectId }).total).toBe(3);

    // Pre-restore backup in restoreDir still preserves "Temporary Placeholder"
    const dstBackups = listBackups(restoreDir);
    expect(dstBackups.backups.some((b) => b.backupId === committed.preRestoreBackup.backupId)).toBe(true);
  });

  it("rolls back failed database replacement and recovers interrupted restore journals on reopen", async () => {
    const dir = makeTempDir("novel-studio-p16-rollback-");
    await initializeDatabase(dir, migrationsDir);

    const conn1 = await getRuntimeDatabase(dir);
    const svc1 = createManuscriptService(conn1.sqlite);
    const pOriginal = svc1.createProject({ title: "Original Live Novel" });
    const sceneId = pOriginal.scene.id;
    svc1.saveSceneDocument({
      sceneId,
      projectId: pOriginal.project.id,
      baseRevisionId: pOriginal.initialRevision.id,
      clientMutationId: "live-1",
      document: makeDoc([{ text: "Original prose that must never be lost." }]),
    });

    // Take backup V1
    const { backup: b1 } = await createBackupArchive(dir, {
      label: "Baseline V1",
      migrationsDir,
      existingSqlite: conn1.sqlite,
    });
    const { buffer: b1Bytes } = readBackupArchiveFile(dir, b1.backupId);

    // Mutate live DB to state V2
    const currentAfterV1 = svc1.getScene(sceneId, pOriginal.project.id).currentRevision.id;
    svc1.saveSceneDocument({
      sceneId,
      projectId: pOriginal.project.id,
      baseRevisionId: currentAfterV1,
      clientMutationId: "live-2",
      document: makeDoc([{ text: "V2 newer prose before failed restore." }]),
    });

    // Stage V1 and inject failure right after displacing live DB
    const staged = validateRestoreArchive(dir, b1Bytes, { migrationsDir });
    await expect(
      commitStagedRestore(
        dir,
        { validationId: staged.validationId, archiveSha256: staged.archiveSha256, confirm: true },
        {
          migrationsDir,
          simulateFailureAfterDisplace: () => {
            throw new Error("Simulated disk write failure mid-swap");
          },
        },
      ),
    ).rejects.toThrow(/rolled back to the preserved original database/);

    // Original V2 live data must still be completely usable!
    const afterRollbackConn = await getRuntimeDatabase(dir);
    verifyDatabaseHealth(afterRollbackConn.sqlite, "Original after simulated restore failure");
    const afterSvc = createManuscriptService(afterRollbackConn.sqlite);
    expect(afterSvc.getScene(sceneId, pOriginal.project.id).currentRevision.proseText).toBe(
      "V2 newer prose before failed restore.",
    );

    // Simulate process exit between moving live DB out and moving candidate in via restore-journal.json
    closeRuntimeDatabase(dir);
    const liveDbPath = join(dir, "novel-studio.sqlite");
    const interruptedDir = join(dir, "restore-staging", staged.validationId);
    const displacedPath = join(interruptedDir, "previous-live.sqlite");
    const { renameSync } = await import("node:fs");
    renameSync(liveDbPath, displacedPath);
    expect(existsSync(liveDbPath)).toBe(false);

    writeFileSync(
      join(dir, RESTORE_JOURNAL_FILENAME),
      JSON.stringify({
        validationId: staged.validationId,
        status: "replacing",
        startedAt: new Date().toISOString(),
        liveDbPath,
        candidateDbPath: join(interruptedDir, "candidate.sqlite"),
        displacedOldPath: displacedPath,
        preRestoreBackupId: b1.backupId,
        preRestoreArchivePath: join(dir, "backups", b1.filename),
        expectedDatabaseSha256: b1.databaseSha256,
      }),
    );

    // Reopening database automatically recovers original DB and records recovery notice
    const initRecovery = await initializeDatabase(dir, migrationsDir);
    expect(initRecovery.recovery.recovered).toBe(true);
    expect(initRecovery.recovery.action).toBe("rolled_back_to_previous_live");
    expect(existsSync(liveDbPath)).toBe(true);
    expect(existsSync(join(dir, RESTORE_JOURNAL_FILENAME))).toBe(false);

    const recoveredConn = await getRuntimeDatabase(dir);
    expect(createManuscriptService(recoveredConn.sqlite).getScene(sceneId, pOriginal.project.id).currentRevision.proseText).toBe(
      "V2 newer prose before failed restore.",
    );
  });

  it("applies daily and weekly backup retention pruning cleanly", () => {
    const refNow = new Date("2026-12-20T12:00:00.000Z");
    const entries = [
      // Today (same day): keep up to 2 recent
      { backupId: "b_today_1", createdAt: "2026-12-20T11:00:00.000Z" },
      { backupId: "b_today_2", createdAt: "2026-12-20T10:00:00.000Z" },
      { backupId: "b_today_3", createdAt: "2026-12-20T09:00:00.000Z" },
      // Previous days
      { backupId: "b_day_prev1", createdAt: "2026-12-19T12:00:00.000Z" },
      { backupId: "b_day_prev1_dup", createdAt: "2026-12-19T08:00:00.000Z" },
      { backupId: "b_week_prev1", createdAt: "2026-12-10T12:00:00.000Z" },
      { backupId: "b_week_prev2_old", createdAt: "2026-11-20T12:00:00.000Z" },
    ];
    const toDelete = selectBackupIdsToPrune(
      entries,
      { keepDaily: 2, keepWeekly: 2, keepRecentSameDay: 2 },
      new Set(),
      refNow,
    );
    expect(toDelete).toContain("b_today_3");
    expect(toDelete).toContain("b_day_prev1_dup");
    expect(toDelete).toContain("b_week_prev2_old");
    expect(toDelete).not.toContain("b_today_1");
    expect(toDelete).not.toContain("b_today_2");
    expect(toDelete).not.toContain("b_day_prev1");
    expect(toDelete).not.toContain("b_week_prev1");
  });
});


describe("portable JSON export/import preserves scene status and colorTag", () => {
  it("round-trips status and colorTag and defaults legacy v1 imports to drafting/null", async () => {
    const { mkdtempSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join, resolve } = await import("node:path");
    const { initializeDatabase } = await import("../src/db/migrations.ts");
    const { openDatabaseConnection } = await import("../src/db/connection.ts");
    const { createManuscriptService } = await import("../src/services/manuscript-service.ts");
    const { createExportService } = await import("../src/services/export-service.ts");

    const sourceDir = mkdtempSync(join(tmpdir(), "ns-exp-src-"));
    const targetDir = mkdtempSync(join(tmpdir(), "ns-exp-dst-"));
    try {
      const migrationsDir = resolve(process.cwd(), "migrations");
      await initializeDatabase(sourceDir, migrationsDir);
      await initializeDatabase(targetDir, migrationsDir);

      const srcConn = openDatabaseConnection(sourceDir);
      const dstConn = openDatabaseConnection(targetDir);
      try {
        const srcSvc = createManuscriptService(srcConn.sqlite);
        const srcExport = createExportService(srcConn.sqlite);
        const dstSvc = createManuscriptService(dstConn.sqlite);
        const dstExport = createExportService(dstConn.sqlite);

        const created = srcSvc.createProject({ title: "Status Export Novel" });
        srcSvc.updateSceneMetadata({
          sceneId: created.scene.id,
          projectId: created.project.id,
          expectedContextEpoch: created.project.contextEpoch,
          status: "revision",
          colorTag: "#b08930",
        });

        const exported = srcExport.exportProjectPortableJson(created.project.id);
        expect(exported.payload.scenes[0]?.status).toBe("revision");
        expect(exported.payload.scenes[0]?.colorTag).toBe("#b08930");

        const imported = dstExport.importPortableJson(exported.payload, { migrationsDir });
        const importedDetail = dstSvc.getScene(created.scene.id, imported.projectId);
        expect(importedDetail.scene.status).toBe("revision");
        expect(importedDetail.scene.colorTag).toBe("#b08930");

        // Legacy v1 export (pre-0004, missing status & colorTag) imports safely with defaults
        const legacyPayload = structuredClone(exported.payload) as unknown as {
          project: { id: string; title: string };
          schemaMigrations: Array<{ version: string; checksum: string }>;
          scenes: Array<Record<string, unknown>>;
        };
        legacyPayload.schemaMigrations = legacyPayload.schemaMigrations.filter(
          (m) => m.version !== "0004_scene_status_and_preferences.sql",
        );
        delete legacyPayload.scenes[0].status;
        delete legacyPayload.scenes[0].colorTag;

        const legacyDir = mkdtempSync(join(tmpdir(), "ns-exp-leg-"));
        try {
          await initializeDatabase(legacyDir, migrationsDir);
          const legConn = openDatabaseConnection(legacyDir);
          try {
            const legExport = createExportService(legConn.sqlite);
            const legSvc = createManuscriptService(legConn.sqlite);
            legExport.importPortableJson(legacyPayload, { migrationsDir });
            const legDetail = legSvc.getScene(created.scene.id, legacyPayload.project.id);
            expect(legDetail.scene.status).toBe("drafting");
            expect(legDetail.scene.colorTag).toBeNull();
          } finally {
            legConn.close();
          }
        } finally {
          rmSync(legacyDir, { recursive: true, force: true });
        }
      } finally {
        srcConn.close();
        dstConn.close();
      }
    } finally {
      rmSync(sourceDir, { recursive: true, force: true });
      rmSync(targetDir, { recursive: true, force: true });
    }
  });
});


describe("Phase 2 Markdown note exclusion/inclusion and 0005 portable export/import", async () => {
  const { mkdtempSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join, resolve } = await import("node:path");
  const { openDatabaseConnection } = await import("../src/db/connection.ts");
  const { initializeDatabase } = await import("../src/db/migrations.ts");
  const { createExportService, extractSemanticExportSignature } = await import("../src/services/export-service.ts");
  const { createInsightsService } = await import("../src/services/insights-service.ts");
  const { createManuscriptService } = await import("../src/services/manuscript-service.ts");
  const { createPassageService } = await import("../src/services/passage-service.ts");
  const { createPromptTemplateService } = await import("../src/services/prompt-template-service.ts");

  it("strips beats and markers from clean Markdown export by default and round-trips Phase 2 records cleanly", async () => {
    const srcDir = mkdtempSync(join(tmpdir(), "ns-p2-exp-src-"));
    const dstDir = mkdtempSync(join(tmpdir(), "ns-p2-exp-dst-"));
    const legDir = mkdtempSync(join(tmpdir(), "ns-p2-exp-leg-"));
    const migrationsDir = resolve(process.cwd(), "migrations");

    try {
      await initializeDatabase(srcDir, migrationsDir);
      await initializeDatabase(dstDir, migrationsDir);
      await initializeDatabase(legDir, migrationsDir);

      const srcConn = openDatabaseConnection(srcDir);
      const dstConn = openDatabaseConnection(dstDir);
      const legConn = openDatabaseConnection(legDir);
      try {
        const srcSvc = createManuscriptService(srcConn.sqlite);
        const srcExport = createExportService(srcConn.sqlite);
        const dstSvc = createManuscriptService(dstConn.sqlite);
        const dstExport = createExportService(dstConn.sqlite);
        const legExport = createExportService(legConn.sqlite);
        const legSvc = createManuscriptService(legConn.sqlite);

        const created = srcSvc.createProject({ title: "Phase Two Archive" });
        const pt = srcSvc.createWorldTimePoint({
          projectId: created.project.id,
          ordinal: 1,
          label: "Dusk Gate",
        }).worldTimePoint;

        const mara = srcSvc.createEntity({
          projectId: created.project.id,
          kind: "character",
          authorLabel: "Mara Chen",
          authorNotes: "PRIVATE_CODEX_NOTES",
        }).entity;
        srcSvc.addEntityAlias({ projectId: created.project.id, entityId: mara.id, alias: "The Wren" });
        srcSvc.upsertEntityAttribute({
          projectId: created.project.id,
          entityId: mara.id,
          attrKey: "Vessel",
          attrValue: "Northern Star",
        });
        srcSvc.createSceneBeat({
          projectId: created.project.id,
          sceneId: created.scene.id,
          summary: "STRUCTURED_BEAT_SUMMARY",
          status: "planned",
          worldTimePointId: pt.id,
        });

        srcSvc.saveSceneDocument({
          sceneId: created.scene.id,
          projectId: created.project.id,
          baseRevisionId: created.initialRevision.id,
          clientMutationId: "exp-p2-doc",
          document: {
            type: "doc",
            content: [
              {
                type: "sceneBeat",
                attrs: {
                  beatId: "bt_inline_1",
                  summary: "INLINE_BEAT_CARD_NOTE",
                  status: "drafting",
                  worldTimePointId: pt.id,
                },
              },
              {
                type: "paragraph",
                content: [
                  {
                    type: "text",
                    text: "The harbor mist closed in.",
                    marks: [
                      {
                        type: "authorMarker",
                        attrs: { category: "research", markerId: "mk_1", note: "INLINE_MARKER_NOTE" },
                      },
                    ],
                  },
                ],
              },
            ],
          },
        });

        const cleanMd = srcExport.exportProjectMarkdown(created.project.id);
        expect(cleanMd.markdown).toContain("The harbor mist closed in.");
        expect(cleanMd.markdown).not.toContain("INLINE_BEAT_CARD_NOTE");
        expect(cleanMd.markdown).not.toContain("INLINE_MARKER_NOTE");
        expect(cleanMd.markdown).not.toContain("PRIVATE_CODEX_NOTES");

        const optInMd = srcExport.exportProjectMarkdown(created.project.id, { includeAuthorNotes: true });
        expect(optInMd.markdown).toContain("INLINE_BEAT_CARD_NOTE");
        expect(optInMd.markdown).toContain("INLINE_MARKER_NOTE");

        // Portable JSON round-trip preserves aliases, attributes, and sceneBeats
        const exported = srcExport.exportProjectPortableJson(created.project.id);
        expect(exported.payload.entityAliases).toHaveLength(1);
        expect(exported.payload.entityAttributes).toHaveLength(1);
        expect(exported.payload.sceneBeats).toHaveLength(1);

        dstExport.importPortableJson(JSON.parse(JSON.stringify(exported.payload)), { migrationsDir });
        const dstEntities = dstSvc.listEntities({ projectId: created.project.id });
        expect(dstEntities[0]?.aliases.map((a) => a.alias)).toEqual(["The Wren"]);
        expect(dstEntities[0]?.attributes.map((a) => `${a.attrKey}:${a.attrValue}`)).toEqual(["Vessel:Northern Star"]);
        expect(dstSvc.listSceneBeats({ sceneId: created.scene.id, projectId: created.project.id })[0]?.summary).toBe("STRUCTURED_BEAT_SUMMARY");
        expect(extractSemanticExportSignature(dstExport.exportProjectPortableJson(created.project.id).payload)).toEqual(
          extractSemanticExportSignature(exported.payload),
        );

        // Pre-0005 legacy export (omitting entityAliases, entityAttributes, sceneBeats) imports safely
        const legacy = JSON.parse(JSON.stringify(exported.payload)) as Record<string, unknown> & {
          schemaMigrations: Array<{ version: string; checksum: string }>;
        };
        legacy.schemaMigrations = legacy.schemaMigrations.filter(
          (m) => m.version !== "0005_codex_aliases_and_beats.sql",
        );
        delete legacy.entityAliases;
        delete legacy.entityAttributes;
        delete legacy.sceneBeats;

        legExport.importPortableJson(legacy, { migrationsDir });
        expect(legSvc.listEntities({ projectId: created.project.id })[0]?.aliases).toEqual([]);
        expect(legSvc.listSceneBeats({ sceneId: created.scene.id, projectId: created.project.id })).toEqual([]);
      } finally {
        srcConn.close();
        dstConn.close();
        legConn.close();
      }
    } finally {
      rmSync(srcDir, { recursive: true, force: true });
      rmSync(dstDir, { recursive: true, force: true });
      rmSync(legDir, { recursive: true, force: true });
    }
  });

  it("round-trips 0006/0007/0008 tables (writingSessions, snippets, promptTemplates, passageSources) and keeps pre-0006 compatibility", async () => {
    const srcDir = mkdtempSync(join(tmpdir(), "ns-p34-exp-src-"));
    const dstDir = mkdtempSync(join(tmpdir(), "ns-p34-exp-dst-"));
    const legDir = mkdtempSync(join(tmpdir(), "ns-p34-exp-leg-"));
    const migrationsDir = resolve(process.cwd(), "migrations");

    try {
      await initializeDatabase(srcDir, migrationsDir);
      await initializeDatabase(dstDir, migrationsDir);
      await initializeDatabase(legDir, migrationsDir);

      const srcConn = openDatabaseConnection(srcDir);
      const dstConn = openDatabaseConnection(dstDir);
      const legConn = openDatabaseConnection(legDir);
      try {
        const srcSvc = createManuscriptService(srcConn.sqlite);
        const srcInsights = createInsightsService(srcConn.sqlite);
        const srcPrompts = createPromptTemplateService(srcConn.sqlite);
        const srcPassages = createPassageService(srcConn.sqlite);
        const srcExport = createExportService(srcConn.sqlite);

        const dstInsights = createInsightsService(dstConn.sqlite);
        const dstPrompts = createPromptTemplateService(dstConn.sqlite);
        const dstPassages = createPassageService(dstConn.sqlite);
        const dstExport = createExportService(dstConn.sqlite);

        const legExport = createExportService(legConn.sqlite);
        const legInsights = createInsightsService(legConn.sqlite);

        const created = srcSvc.createProject({ title: "Phase 3/4 Portable Archive" });
        const projectId = created.project.id;
        const pt = srcSvc.createWorldTimePoint({ projectId, ordinal: 10, label: "Harbor Watch" }).worldTimePoint;
        const sc2 = srcSvc.createScene({ chapterId: created.chapter.id, title: "Scene Two" });
        srcSvc.updateSceneMetadata({
          sceneId: created.scene.id,
          expectedContextEpoch: srcSvc.getProjectTree(projectId).contextEpoch,
          worldEntryId: pt.id,
          worldExitId: pt.id,
        });
        srcSvc.updateSceneMetadata({
          sceneId: sc2.scene.id,
          expectedContextEpoch: srcSvc.getProjectTree(projectId).contextEpoch,
          worldEntryId: pt.id,
          worldExitId: pt.id,
        });

        srcInsights.logWritingSession({ projectId, sessionDate: "2026-12-10", wordsAdded: 420, wordsDeleted: 15, durationSeconds: 900 });
        srcInsights.logWritingSession({ projectId, sessionDate: "2026-12-11", wordsAdded: 610, wordsDeleted: 30, durationSeconds: 1200 });
        srcInsights.createSnippet({
          projectId,
          title: "Harbor Tide Chart",
          contentMd: "High tide hits at 04:15.",
          tags: ["tide", "research"],
          category: "research",
          source: "Harbor logbook",
          pinned: true,
        });
        srcPrompts.create({
          projectId,
          name: "Custom Subtext",
          defaultMode: "strict_pov",
          targetOutput: "inline_diff",
          systemPrompt: "Favor unspoken tension.",
          userTemplate: "Sharpen the subtext.",
        });

        const drafted = srcPassages.draft({
          projectId,
          sourceRevisionId: srcSvc.getScene(created.scene.id, projectId).currentRevision.id,
          kind: "summary",
          text: "Combined two-scene harbor watch summary.",
          audience: "public",
          povEntityId: null,
          revealBoundaryId: null,
          dependencyIds: [],
          contributingSceneIds: [created.scene.id, sc2.scene.id],
          expectedContextEpoch: srcSvc.getProjectTree(projectId).contextEpoch,
          idempotencyKey: "p34-exp-psg-draft",
        });
        srcPassages.review(drafted.passageId, {
          projectId,
          action: "approve",
          replacesPassageId: null,
          expectedContextEpoch: srcSvc.getProjectTree(projectId).contextEpoch,
          idempotencyKey: "p34-exp-psg-approve",
        });

        const exported = srcExport.exportProjectPortableJson(projectId);
        expect(exported.payload.writingSessions).toHaveLength(2);
        expect(exported.payload.snippets).toHaveLength(1);
        expect(exported.payload.promptTemplates?.length).toBeGreaterThanOrEqual(7);
        expect(exported.payload.canon.passageSources).toHaveLength(2);

        dstExport.importPortableJson(JSON.parse(JSON.stringify(exported.payload)), { migrationsDir });
        expect(extractSemanticExportSignature(dstExport.exportProjectPortableJson(projectId).payload)).toEqual(
          extractSemanticExportSignature(exported.payload),
        );
        expect(dstInsights.listWritingSessions(projectId).sessions).toHaveLength(2);
        expect(dstInsights.listSnippets(projectId)[0]).toMatchObject({
          title: "Harbor Tide Chart",
          category: "research",
          source: "Harbor logbook",
          pinned: true,
          tags: ["tide", "research"],
        });
        expect(dstPrompts.list(projectId).some((t) => t.name === "Custom Subtext")).toBe(true);
        expect(dstPassages.list(projectId).passages[0]?.freshness).toBe("valid");
        expect(
          dstConn.sqlite
            .prepare("SELECT scene_id FROM passage_sources WHERE project_id = ? AND passage_id = ? ORDER BY scene_id")
            .pluck()
            .all(projectId, drafted.passageId),
        ).toEqual([created.scene.id, sc2.scene.id].sort());

        // Pre-0006 legacy payload omitting Phase 3/4 arrays imports cleanly
        const legacy = JSON.parse(JSON.stringify(exported.payload)) as Record<string, unknown> & {
          schemaMigrations: Array<{ version: string; checksum: string }>;
          canon: Record<string, unknown>;
        };
        legacy.schemaMigrations = legacy.schemaMigrations.filter(
          (m) =>
            m.version !== "0006_planning_analytics_snippets.sql" &&
            m.version !== "0007_passages_and_prompts.sql" &&
            m.version !== "0008_notebook.sql",
        );
        delete legacy.writingSessions;
        delete legacy.snippets;
        delete legacy.promptTemplates;
        delete legacy.canon.passageSources;

        legExport.importPortableJson(legacy, { migrationsDir });
        expect(legInsights.listSnippets(projectId)).toEqual([]);
        expect(legInsights.listWritingSessions(projectId).sessions).toEqual([]);
      } finally {
        srcConn.close();
        dstConn.close();
        legConn.close();
      }
    } finally {
      rmSync(srcDir, { recursive: true, force: true });
      rmSync(dstDir, { recursive: true, force: true });
      rmSync(legDir, { recursive: true, force: true });
    }
  });
});
