import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openDatabaseConnection } from "../src/db/connection.ts";
import { initializeDatabase } from "../src/db/migrations.ts";
import { computeLineDiff } from "../src/domain/diff.ts";
import { AppServiceError } from "../src/domain/errors.ts";
import type { TiptapDocument } from "../src/domain/tiptap.ts";
import { createManuscriptService } from "../src/services/manuscript-service.ts";

const migrationsDir = fileURLToPath(new URL("../migrations/", import.meta.url));

function doc(text: string): TiptapDocument {
  return {
    type: "doc",
    content: text
      .split("\n")
      .map((line) => (line.length > 0 ? { type: "paragraph", content: [{ type: "text", text: line }] } : { type: "paragraph" })),
  };
}

describe("P1.4 snapshots, revision restore, and scene archive", () => {
  let dataDir: string;

  beforeEach(async () => {
    dataDir = mkdtempSync(join(tmpdir(), "novel-studio-p14-"));
    await initializeDatabase(dataDir, migrationsDir);
  });

  afterEach(() => {
    rmSync(dataDir, { recursive: true, force: true });
  });

  it("computes deterministic line diff for revision comparison", () => {
    const diff = computeLineDiff("Line one\nOld line\nLine three", "Line one\nNew line\nLine three\nAdded four");
    expect(diff).toEqual([
      { kind: "unchanged", text: "Line one" },
      { kind: "removed", text: "Old line" },
      { kind: "added", text: "New line" },
      { kind: "unchanged", text: "Line three" },
      { kind: "added", text: "Added four" },
    ]);
  });

  it("creates snapshots, paginates immutable revision history, restores a prior revision as a new row, and rejects stale restores", () => {
    const conn = openDatabaseConnection(dataDir);
    try {
      const service = createManuscriptService(conn.sqlite);
      const p = service.createProject({ title: "Revisions Novel" });
      const rev0 = p.initialRevision.id;

      const s1 = service.saveSceneDocument({
        sceneId: p.scene.id,
        baseRevisionId: rev0,
        clientMutationId: "m1",
        document: doc("Draft one\nShared line"),
      });

      const snap1 = service.saveSceneDocument({
        sceneId: p.scene.id,
        baseRevisionId: s1.revisionId,
        clientMutationId: "m2",
        document: doc("Draft one\nShared line"),
        reason: "snapshot",
      });

      const s2 = service.saveSceneDocument({
        sceneId: p.scene.id,
        baseRevisionId: snap1.revisionId,
        clientMutationId: "m3",
        document: doc("Draft two\nShared line"),
      });

      const historyPage1 = service.listSceneRevisions({ sceneId: p.scene.id, limit: 2, offset: 0 });
      expect(historyPage1.total).toBe(4);
      expect(historyPage1.hasMore).toBe(true);
      expect(historyPage1.currentRevisionId).toBe(s2.revisionId);
      expect(historyPage1.revisions.map((r) => ({ id: r.id, reason: r.reason }))).toEqual([
        { id: s2.revisionId, reason: "autosave" },
        { id: snap1.revisionId, reason: "snapshot" },
      ]);

      const historyPage2 = service.listSceneRevisions({ sceneId: p.scene.id, limit: 2, offset: 2 });
      expect(historyPage2.hasMore).toBe(false);
      expect(historyPage2.revisions.map((r) => ({ id: r.id, reason: r.reason }))).toEqual([
        { id: s1.revisionId, reason: "autosave" },
        { id: rev0, reason: "initial" },
      ]);

      // Stale restore (wrong baseRevisionId simulating Tab B behind Tab A) rejected with 409 REVISION_CONFLICT
      let staleErr: unknown;
      try {
        service.restoreSceneRevision({
          sceneId: p.scene.id,
          revisionId: s1.revisionId,
          baseRevisionId: snap1.revisionId,
        });
      } catch (err) {
        staleErr = err;
      }
      expect(staleErr).toBeInstanceOf(AppServiceError);
      expect((staleErr as AppServiceError).code).toBe("REVISION_CONFLICT");
      expect((staleErr as AppServiceError).status).toBe(409);

      // Valid restore appends a brand-new revision with reason='restore' and keeps prior history intact
      const restored = service.restoreSceneRevision({
        sceneId: p.scene.id,
        revisionId: snap1.revisionId,
        baseRevisionId: s2.revisionId,
      });
      expect(restored.revisionId).not.toBe(snap1.revisionId);
      expect(restored.revisionId).not.toBe(s2.revisionId);
      expect(restored.restoredFromRevisionId).toBe(snap1.revisionId);
      expect(restored.proseText).toBe("Draft one\nShared line");

      const currentAfter = service.getScene(p.scene.id);
      expect(currentAfter.currentRevision.id).toBe(restored.revisionId);
      expect(currentAfter.currentRevision.parentRevisionId).toBe(s2.revisionId);
      expect(currentAfter.currentRevision.reason).toBe("restore");

      const allHistory = service.listSceneRevisions({ sceneId: p.scene.id, limit: 20, offset: 0 });
      expect(allHistory.total).toBe(5);
      expect(allHistory.revisions[0].id).toBe(restored.revisionId);
      expect(allHistory.revisions[1].id).toBe(s2.revisionId);

      // Cross-project / cross-scene restore rejected
      const other = service.createProject({ title: "Other" });
      expect(() =>
        service.restoreSceneRevision({
          sceneId: p.scene.id,
          revisionId: other.initialRevision.id,
          baseRevisionId: restored.revisionId,
        }),
      ).toThrowError(AppServiceError);
    } finally {
      conn.close();
    }
  });

  it("archives and unarchives scenes as soft-deletes, preserving IDs, anchors, world time, and revision history across reopen", () => {
    const conn = openDatabaseConnection(dataDir);
    let projectId: string;
    let ch1Id: string;
    let ch2Id: string;
    let sc1Id: string;
    let sc2Id: string;
    let sc1EntryId: string;
    let sc1ExitId: string;
    let sc1SavedRevId: string;

    try {
      const service = createManuscriptService(conn.sqlite);
      const p = service.createProject({ title: "Archive Novel" });
      projectId = p.project.id;
      ch1Id = p.chapter.id;
      sc1Id = p.scene.id;
      sc1EntryId = p.boundaries.entry.id;
      sc1ExitId = p.boundaries.exit.id;

      const s1Save = service.saveSceneDocument({
        sceneId: sc1Id,
        baseRevisionId: p.initialRevision.id,
        clientMutationId: "arch-m1",
        document: doc("Preserved archived prose."),
      });
      sc1SavedRevId = s1Save.revisionId;

      const ch2 = service.createChapter({ bookId: p.book.id, title: "Chapter 2" });
      ch2Id = ch2.chapter.id;
      const sc2 = service.createScene({ chapterId: ch2Id, title: "Scene 2" });
      sc2Id = sc2.scene.id;

      // Assign world time points and dependent canon/passage to sc1 to test preservation & stale marking
      conn.sqlite
        .prepare("INSERT INTO world_time_points (id, project_id, ordinal, label) VALUES ('wt1', ?, 10, 'Day 10'), ('wt2', ?, 20, 'Day 20')")
        .run(projectId, projectId);
      conn.sqlite
        .prepare("UPDATE scenes SET world_entry_id = 'wt1', world_exit_id = 'wt2' WHERE id = ?")
        .run(sc1Id);

      conn.sqlite
        .prepare("INSERT INTO entities (id, project_id, kind, author_label) VALUES ('e1', ?, 'character', 'Mara')")
        .run(projectId);
      conn.sqlite
        .prepare("INSERT INTO canon_commits (id, project_id, revision, action, idempotency_key) VALUES ('cc1', ?, 1, 'seed', 'ck1')")
        .run(projectId);
      conn.sqlite
        .prepare(
          `INSERT INTO canon_versions (
            id, project_id, logical_id, version_no, kind, subject_entity_id, predicate,
            value_json, temporal_mode, world_from_id, reveal_boundary_id, audience, source_revision_id, commit_id
          ) VALUES ('cv1', ?, 'log1', 1, 'state', 'e1', 'hand_injury', '{"value":"NONE"}', 'world', 'wt1', ?, 'public', ?, 'cc1')`,
        )
        .run(projectId, sc1ExitId, sc1SavedRevId);
      conn.sqlite
        .prepare("INSERT INTO canon_heads (project_id, logical_id, version_id, updated_commit_id) VALUES (?, 'log1', 'cv1', 'cc1')")
        .run(projectId);
      conn.sqlite
        .prepare(
          `INSERT INTO context_passages (
            id, project_id, source_revision_id, text, kind, audience, reveal_boundary_id, covers_through_boundary_id, approval
          ) VALUES ('cp1', ?, ?, 'Summary of sc1', 'summary', 'public', ?, ?, 'approved')`,
        )
        .run(projectId, sc1SavedRevId, sc1EntryId, sc1ExitId);

      // Hard delete remains blocked by SQLite trigger
      expect(() => conn.sqlite.prepare("DELETE FROM scenes WHERE id = ?").run(sc1Id)).toThrow();

      // Archive sc1
      const archived = service.archiveScene({ sceneId: sc1Id });
      expect(archived.sceneId).toBe(sc1Id);
      expect(archived.tree.books[0].chapters[0].scenes).toHaveLength(0);
      expect(archived.tree.books[0].chapters[1].scenes.map((s) => ({ id: s.id, seriesOrder: s.seriesOrder }))).toEqual([
        { id: sc2Id, seriesOrder: 1 },
      ]);
      expect(archived.tree.archived.scenes).toHaveLength(1);
      expect(archived.tree.archived.scenes[0]).toMatchObject({
        id: sc1Id,
        seriesOrder: null,
        worldEntryId: "wt1",
        worldExitId: "wt2",
        entryBoundaryId: sc1EntryId,
        exitBoundaryId: sc1ExitId,
        currentRevisionId: sc1SavedRevId,
        archived: true,
      });

      // Dependent canon head & passage marked stale
      expect(conn.sqlite.prepare("SELECT freshness FROM canon_heads WHERE logical_id = 'log1'").pluck().get()).toBe("stale");
      expect(conn.sqlite.prepare("SELECT freshness FROM context_passages WHERE id = 'cp1'").pluck().get()).toBe("stale");

      // Ordinary getScene rejects archived scene; includeArchived allows read-only inspection; revisions remain available
      expect(() => service.getScene(sc1Id)).toThrowError(AppServiceError);
      const archivedRead = service.getScene(sc1Id, projectId, { includeArchived: true });
      expect(archivedRead.currentRevision.proseText).toBe("Preserved archived prose.");
      const archivedRevs = service.listSceneRevisions({ sceneId: sc1Id });
      expect(archivedRevs.total).toBe(2);
    } finally {
      conn.close();
    }

    // Reopen from disk and confirm archive state, anchors, world coordinates, and revisions survive, then unarchive into ch2 at position 0
    const reopened = openDatabaseConnection(dataDir);
    try {
      const service = createManuscriptService(reopened.sqlite);
      const reloadedTree = service.getProjectTree(projectId);
      expect(reloadedTree.archived.scenes).toHaveLength(1);
      expect(reloadedTree.archived.scenes[0].id).toBe(sc1Id);
      expect(reloadedTree.archived.scenes[0].worldEntryId).toBe("wt1");
      expect(reloadedTree.archived.scenes[0].worldExitId).toBe("wt2");

      const unarchived = service.unarchiveScene({
        sceneId: sc1Id,
        chapterId: ch2Id,
        position: 0,
      });
      expect(unarchived.tree.archived.scenes).toHaveLength(0);
      expect(unarchived.tree.books[0].chapters[1].scenes.map((s) => ({ id: s.id, seriesOrder: s.seriesOrder }))).toEqual([
        { id: sc1Id, seriesOrder: 1 },
        { id: sc2Id, seriesOrder: 2 },
      ]);
      expect(unarchived.scene.worldEntryId).toBe("wt1");
      expect(unarchived.scene.worldExitId).toBe("wt2");
      expect(unarchived.scene.entryBoundaryId).toBe(sc1EntryId);
      expect(unarchived.scene.exitBoundaryId).toBe(sc1ExitId);

      // Stale review flags retained after unarchive
      expect(reopened.sqlite.prepare("SELECT freshness FROM canon_heads WHERE logical_id = 'log1'").pluck().get()).toBe("stale");
      expect(reopened.sqlite.prepare("SELECT freshness FROM context_passages WHERE id = 'cp1'").pluck().get()).toBe("stale");
      expect(reopened.sqlite.pragma("foreign_key_check")).toEqual([]);
      expect(reopened.sqlite.pragma("integrity_check", { simple: true })).toBe("ok");
    } finally {
      reopened.close();
    }
  });

  it("keeps both a local crash buffer and a newer server revision recoverable end-to-end", async () => {
    const conn = openDatabaseConnection(dataDir);
    try {
      const { createAutosaveController } = await import("../src/domain/autosave-controller.ts");
      const { createMemoryCrashBufferStore } = await import("../src/domain/crash-buffer.ts");
      const service = createManuscriptService(conn.sqlite);
      const p = service.createProject({ title: "Crash vs Server" });

      const newerServerSave = service.saveSceneDocument({
        sceneId: p.scene.id,
        baseRevisionId: p.initialRevision.id,
        clientMutationId: "tab2-m1",
        document: doc("Newer server work from tab two."),
      });

      const crashBuffer = createMemoryCrashBufferStore();
      crashBuffer.set({
        sceneId: p.scene.id,
        projectId: p.project.id,
        baseRevisionId: p.initialRevision.id,
        document: doc("Unsaved crash buffer from tab one."),
        proseText: "Unsaved crash buffer from tab one.",
        timestamp: "2026-12-08T12:10:00Z",
      });

      const controller = createAutosaveController({
        crashBuffer,
        transport: async (req) => service.saveSceneDocument(req),
      });

      const latest = service.getScene(p.scene.id);
      const opened = controller.openScene({
        projectId: latest.scene.projectId,
        sceneId: latest.scene.id,
        revisionId: latest.currentRevision.id,
        document: latest.currentRevision.document,
        savedAt: latest.currentRevision.createdAt,
      });

      expect(opened.status).toBe("Conflict");
      expect(opened.recoveryDraft?.serverAdvanced).toBe(true);
      expect(opened.conflict?.localProseText).toBe("Unsaved crash buffer from tab one.");
      expect(opened.conflict?.serverRevision.id).toBe(newerServerSave.revisionId);
      expect(opened.conflict?.serverRevision.proseText).toBe("Newer server work from tab two.");

      // Saving local draft creates a new revision chained from newerServerSave while preserving newerServerSave in history
      await controller.resolveConflictKeepLocal();
      const history = service.listSceneRevisions({ sceneId: p.scene.id });
      expect(history.revisions.map((r) => r.proseText)).toEqual([
        "Unsaved crash buffer from tab one.",
        "Newer server work from tab two.",
        "",
      ]);
      expect(history.revisions[0].parentRevisionId).toBe(newerServerSave.revisionId);
    } finally {
      conn.close();
    }
  });
});
