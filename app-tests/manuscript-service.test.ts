import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openDatabaseConnection } from "../src/db/connection.ts";
import { initializeDatabase } from "../src/db/migrations.ts";
import { AppServiceError } from "../src/domain/errors.ts";
import { createManuscriptService } from "../src/services/manuscript-service.ts";

const migrationsDir = fileURLToPath(new URL("../migrations/", import.meta.url));

describe("manuscript service and hierarchy", () => {
  let dataDir: string;

  beforeEach(async () => {
    dataDir = mkdtempSync(join(tmpdir(), "novel-studio-p12-service-"));
    await initializeDatabase(dataDir, migrationsDir);
  });

  afterEach(() => {
    rmSync(dataDir, { recursive: true, force: true });
  });

  it("names a starter novel without replacing its scenes or accepting stale metadata", () => {
    const conn = openDatabaseConnection(dataDir);
    try {
      const service = createManuscriptService(conn.sqlite);
      const projectId = service.ensureFirstManuscriptSeed().projectId!;
      const before = service.getProjectTree(projectId);
      const input = { projectId, title: "  Tides  ", genre: "Mystery", expectedContextEpoch: before.contextEpoch };
      const updated = service.updateProjectDetails(input);
      expect(updated.title).toBe("Tides");
      expect(updated.contextEpoch).toBe(before.contextEpoch + 1);
      expect(() => service.updateProjectDetails({ ...input, title: "Old tab" })).toThrow();
      expect(() => service.updateProjectDetails({ ...input, title: " ", expectedContextEpoch: updated.contextEpoch })).toThrow();
      const after = service.getProjectTree(projectId);
      expect(after.books).toEqual(before.books);
      expect(after.project).toEqual(updated);
      expect(service.listProjects()).toHaveLength(1);
    } finally {
      conn.close();
    }
  });

  it("appends outline cards atomically without changing written scenes or their world time", () => {
    const conn = openDatabaseConnection(dataDir);
    try {
      const service = createManuscriptService(conn.sqlite);
      const { project, book, chapter, scene } = service.createProject({ title: "North Point" });
      const projectId = project.id;
      const saved = service.saveSceneDocument({
        projectId, sceneId: scene.id, baseRevisionId: scene.currentRevisionId, clientMutationId: "outline-draft",
        document: { type: "doc", content: [{ type: "paragraph", content: [{type:"text",text:"The lamp went out."}] }] },
      });
      const point = service.createWorldTimePoint({ projectId, ordinal: 3, label: "Dusk" });
      const current = service.updateSceneMetadata({
        sceneId: scene.id, projectId, expectedContextEpoch: point.contextEpoch,
        worldEntryId: point.worldTimePoint.id, worldExitId: point.worldTimePoint.id,
      });
      const input = {projectId, bookId: book.id, expectedContextEpoch: current.contextEpoch,
        cards: [{title:"Clue", synopsis:"Whose boat?"}, {title:"Reveal"}]};
      const foreign = service.createProject({title: "Other"});
      expect(() => service.appendOutline({...input, chapterId:foreign.chapter.id})).toThrow();
      conn.sqlite.exec("CREATE TRIGGER fail_card BEFORE INSERT ON scenes WHEN NEW.title = 'Reveal' BEGIN SELECT RAISE(ABORT,'second card'); END");
      expect(() => service.appendOutline(input)).toThrow(/second card/);
      expect(service.getProjectTree(projectId)).toEqual(current.tree);
      conn.sqlite.exec("DROP TRIGGER fail_card");
      const updated = service.appendOutline({...input, chapterId:chapter.id});
      const list = updated.books[0].chapters[0].scenes;
      expect(list[0]).toEqual(current.tree.books[0].chapters[0].scenes[0]);
      expect(list[1]).toMatchObject({status:"outline", synopsis:"Whose boat?", worldEntryId:null, wordCount:0});
      expect(service.getScene(list[1].id, projectId).currentRevision.proseText).toBe("");
      expect(() => service.appendOutline(input)).toThrow();
      const separate = service.appendOutline({...input, expectedContextEpoch:updated.contextEpoch});
      expect(separate.books[0].chapters).toHaveLength(3);
      service.reorderHierarchy({projectId, expectedContextEpoch:separate.contextEpoch,
        moves:[{id:scene.id,parentId:chapter.id,position:2}]});
      const detail = service.getScene(scene.id, projectId);
      expect(detail.scene.worldEntryId).toBe(point.worldTimePoint.id);
      expect(detail.currentRevision.id).toBe(saved.revisionId);
      expect(detail.currentRevision.proseText).toBe("The lamp went out.");
    } finally {
      conn.close();
    }
  });

  it("seeds the first manuscript atomically with unknown world time and sets current_revision_id last", () => {
    const conn = openDatabaseConnection(dataDir);
    try {
      expect(conn.sqlite.pragma("foreign_keys", { simple: true })).toBe(1);
      expect(conn.sqlite.pragma("journal_mode", { simple: true })).toBe("wal");

      const service = createManuscriptService(conn.sqlite);
      const seeded = service.ensureFirstManuscriptSeed();
      expect(seeded.seeded).toBe(true);
      expect(seeded.projectId).toBeTruthy();

      const tree = service.getProjectTree(seeded.projectId!);
      expect(tree.project.title).toBe("Untitled Novel");
      expect(tree.project.contextEpoch).toBe(0);
      expect(tree.project.projectStartBoundaryId).toBeTruthy();
      expect(tree.books).toHaveLength(1);
      expect(tree.books[0].chapters).toHaveLength(1);
      expect(tree.books[0].chapters[0].scenes).toHaveLength(1);

      const sceneNode = tree.books[0].chapters[0].scenes[0];
      expect(sceneNode.seriesOrder).toBe(1);
      expect(sceneNode.orderIndex).toBe(0);
      expect(sceneNode.worldEntryId).toBeNull();
      expect(sceneNode.worldExitId).toBeNull();
      expect(sceneNode.currentRevisionId).toBeTruthy();
      expect(sceneNode.entryBoundaryId).toBeTruthy();
      expect(sceneNode.exitBoundaryId).toBeTruthy();
      expect("proseText" in sceneNode).toBe(false);
      expect("documentJson" in sceneNode).toBe(false);

      const worldPointCount = conn.sqlite.prepare("SELECT COUNT(*) FROM world_time_points").pluck().get() as number;
      expect(worldPointCount).toBe(0);

      const boundaries = conn.sqlite
        .prepare("SELECT kind, scene_id FROM scene_boundaries WHERE project_id = ? ORDER BY kind")
        .all(seeded.projectId!) as Array<{ kind: string; scene_id: string | null }>;
      expect(boundaries).toEqual([
        { kind: "entry", scene_id: sceneNode.id },
        { kind: "exit", scene_id: sceneNode.id },
        { kind: "project_start", scene_id: null },
      ]);

      const sceneDetail = service.getScene(sceneNode.id);
      expect(sceneDetail.scene.id).toBe(sceneNode.id);
      expect(sceneDetail.scene.projectId).toBe(seeded.projectId);
      expect(sceneDetail.scene.bookId).toBe(tree.books[0].id);
      expect(sceneDetail.scene.chapterId).toBe(tree.books[0].chapters[0].id);
      expect(sceneDetail.currentRevision.id).toBe(sceneNode.currentRevisionId);
      expect(sceneDetail.currentRevision.reason).toBe("initial");
      expect(sceneDetail.currentRevision.proseText).toBe("");
      expect(sceneDetail.currentRevision.wordCount).toBe(0);
      expect(sceneDetail.currentRevision.contentHash).toHaveLength(64);
    } finally {
      conn.close();
    }
  });

  it("preserves existing manuscript data and does not duplicate seed on reopen", () => {
    const first = openDatabaseConnection(dataDir);
    let projectId: string;
    let book2Id: string;
    try {
      const service = createManuscriptService(first.sqlite);
      const seeded = service.ensureFirstManuscriptSeed();
      projectId = seeded.projectId!;

      first.sqlite.prepare("UPDATE projects SET title = 'Author Draft' WHERE id = ?").run(projectId);
      const book2 = service.createBook({ projectId, title: "Part Two" });
      book2Id = book2.book.id;
    } finally {
      first.close();
    }

    const reopened = openDatabaseConnection(dataDir);
    try {
      const service = createManuscriptService(reopened.sqlite);
      const secondSeed = service.ensureFirstManuscriptSeed();
      expect(secondSeed.seeded).toBe(false);

      const projects = service.listProjects();
      expect(projects).toHaveLength(1);
      expect(projects[0].id).toBe(projectId);
      expect(projects[0].title).toBe("Author Draft");

      const tree = service.getProjectTree(projectId);
      expect(tree.books).toHaveLength(2);
      expect(tree.books[1].id).toBe(book2Id);
      expect(tree.books[1].title).toBe("Part Two");
    } finally {
      reopened.close();
    }
  });

  it("derives parent ownership and rejects cross-project references across entry points", () => {
    const conn = openDatabaseConnection(dataDir);
    try {
      const service = createManuscriptService(conn.sqlite);
      const alpha = service.createProject({ title: "Alpha" });
      const beta = service.createProject({ title: "Beta" });

      // Derived projectId for chapter & scene matches stored parents
      const derivedChapter = service.createChapter({ bookId: alpha.book.id, title: "Alpha Ch 2" });
      expect(derivedChapter.chapter.projectId).toBe(alpha.project.id);
      const derivedScene = service.createScene({ chapterId: derivedChapter.chapter.id, title: "Alpha Sc 2" });
      expect(derivedScene.scene.projectId).toBe(alpha.project.id);
      expect(derivedScene.scene.bookId).toBe(alpha.book.id);

      // Cross-project mismatch when optional scope assertions are provided
      expect(() =>
        service.createChapter({ projectId: beta.project.id, bookId: alpha.book.id, title: "Bad Chapter" }),
      ).toThrowError(AppServiceError);

      try {
        service.createChapter({ projectId: beta.project.id, bookId: alpha.book.id, title: "Bad Chapter" });
      } catch (err) {
        expect(err).toBeInstanceOf(AppServiceError);
        expect((err as AppServiceError).code).toBe("CROSS_PROJECT_REFERENCE");
      }

      expect(() =>
        service.createScene({ projectId: beta.project.id, chapterId: alpha.chapter.id, title: "Bad Scene" }),
      ).toThrowError(/different project/i);

      expect(() =>
        service.createScene({ bookId: beta.book.id, chapterId: alpha.chapter.id, title: "Wrong Book Scene" }),
      ).toThrowError(AppServiceError);

      expect(() => service.getScene(alpha.scene.id, beta.project.id)).toThrowError(AppServiceError);

      // Cross-project reorder rejected and leaves both projects unchanged
      expect(() =>
        service.reorderHierarchy({
          projectId: alpha.project.id,
          expectedContextEpoch: service.getProjectTree(alpha.project.id).project.contextEpoch,
          moves: [{ id: beta.scene.id, parentId: alpha.chapter.id, position: 0 }],
        }),
      ).toThrowError(AppServiceError);

      expect(() =>
        service.reorderHierarchy({
          projectId: alpha.project.id,
          expectedContextEpoch: service.getProjectTree(alpha.project.id).project.contextEpoch,
          moves: [{ id: alpha.scene.id, parentId: beta.chapter.id, position: 0 }],
        }),
      ).toThrowError(AppServiceError);

      expect(service.getProjectTree(alpha.project.id).books[0].chapters[0].scenes).toHaveLength(1);
      expect(service.getProjectTree(beta.project.id).books[0].chapters[0].scenes).toHaveLength(1);
    } finally {
      conn.close();
    }
  });

  it("rejects a reorder based on a tree changed by another tab", () => {
    const conn = openDatabaseConnection(dataDir);
    try {
      const service = createManuscriptService(conn.sqlite);
      const project = service.createProject({ title: "Concurrent order" });
      const second = service.createScene({ chapterId: project.chapter.id, title: "Second" });
      const third = service.createScene({ chapterId: project.chapter.id, title: "Third" });
      const oldEpoch = service.getProjectTree(project.project.id).contextEpoch;
      service.reorderHierarchy({ projectId: project.project.id, expectedContextEpoch: oldEpoch,
        moves: [{ id: third.scene.id, parentId: project.chapter.id, position: 0 }] });
      expect(() => service.reorderHierarchy({ projectId: project.project.id, expectedContextEpoch: oldEpoch,
        moves: [{ id: second.scene.id, parentId: project.chapter.id, position: 0 }] })).toThrow(/changed since your last read/);
      expect(service.getProjectTree(project.project.id).books[0].chapters[0].scenes.map(scene => scene.id))
        .toEqual([third.scene.id, project.scene.id, second.scene.id]);
    } finally { conn.close(); }
  });

  it("maintains deterministic project-wide reading order across multiple books and preserves world time during reorder", () => {
    const conn = openDatabaseConnection(dataDir);
    let projectId: string;
    let book1Id: string;
    let book2Id: string;
    let ch1Id: string;
    let ch2Id: string;
    let s1Id: string;
    let s2Id: string;
    let s3Id: string;
    let s4Id: string;

    try {
      const service = createManuscriptService(conn.sqlite);
      const p = service.createProject({ title: "Series" });
      projectId = p.project.id;
      book1Id = p.book.id;
      ch1Id = p.chapter.id;
      s1Id = p.scene.id;

      const s2 = service.createScene({ chapterId: ch1Id, title: "Book 1 Sc 2" });
      s2Id = s2.scene.id;

      const b2 = service.createBook({ projectId, title: "Book 2" });
      book2Id = b2.book.id;
      const ch2 = service.createChapter({ bookId: book2Id, title: "Book 2 Ch 1" });
      ch2Id = ch2.chapter.id;
      const s3 = service.createScene({ chapterId: ch2Id, title: "Book 2 Sc 1" });
      s3Id = s3.scene.id;

      // Adding a scene in Book 1 must shift Book 2 scene seriesOrder from 3 to 4
      const s4 = service.createScene({ chapterId: ch1Id, title: "Book 1 Sc 3" });
      s4Id = s4.scene.id;

      // Assign world time points to s1 and s3 to verify reorder preserves world coordinates
      conn.sqlite
        .prepare("INSERT INTO world_time_points (id, project_id, ordinal, label) VALUES (?, ?, ?, ?)")
        .run("wt_10", projectId, 10, "Day 10");
      conn.sqlite
        .prepare("INSERT INTO world_time_points (id, project_id, ordinal, label) VALUES (?, ?, ?, ?)")
        .run("wt_20", projectId, 20, "Day 20");
      conn.sqlite
        .prepare("UPDATE scenes SET world_entry_id = 'wt_10', world_exit_id = 'wt_20' WHERE id = ?")
        .run(s3Id);

      const beforeTree = service.getProjectTree(projectId);
      const beforeOrder = beforeTree.books.flatMap((b) =>
        b.chapters.flatMap((c) => c.scenes.map((s) => ({ id: s.id, seriesOrder: s.seriesOrder }))),
      );
      expect(beforeOrder).toEqual([
        { id: s1Id, seriesOrder: 1 },
        { id: s2Id, seriesOrder: 2 },
        { id: s4Id, seriesOrder: 3 },
        { id: s3Id, seriesOrder: 4 },
      ]);

      // Move s3 (from Book 2) to Book 1 Chapter 1 position 0, and swap Book 2 before Book 1
      const afterTree = service.reorderHierarchy({
        projectId,
        expectedContextEpoch: beforeTree.project.contextEpoch,
        moves: [
          { id: s3Id, parentId: ch1Id, position: 0 },
          { id: book2Id, parentId: projectId, position: 0 },
        ],
      });

      // Book 2 is now first (ch2 has no scenes left); Book 1 is second (ch1 has s3, s1, s2, s4)
      expect(afterTree.books.map((b) => b.id)).toEqual([book2Id, book1Id]);
      expect(afterTree.books[1].chapters[0].scenes.map((s) => ({ id: s.id, seriesOrder: s.seriesOrder }))).toEqual([
        { id: s3Id, seriesOrder: 1 },
        { id: s1Id, seriesOrder: 2 },
        { id: s2Id, seriesOrder: 3 },
        { id: s4Id, seriesOrder: 4 },
      ]);

      const movedScene = afterTree.books[1].chapters[0].scenes[0];
      expect(movedScene.worldEntryId).toBe("wt_10");
      expect(movedScene.worldExitId).toBe("wt_20");
    } finally {
      conn.close();
    }

    // Reopen from disk and confirm identical deterministic reading order
    const reopened = openDatabaseConnection(dataDir);
    try {
      const service = createManuscriptService(reopened.sqlite);
      const reloadedTree = service.getProjectTree(projectId);
      expect(reloadedTree.books.map((b) => b.id)).toEqual([book2Id, book1Id]);
      expect(
        reloadedTree.books[1].chapters[0].scenes.map((s) => ({
          id: s.id,
          orderIndex: s.orderIndex,
          seriesOrder: s.seriesOrder,
        })),
      ).toEqual([
        { id: s3Id, orderIndex: 0, seriesOrder: 1 },
        { id: s1Id, orderIndex: 1, seriesOrder: 2 },
        { id: s2Id, orderIndex: 2, seriesOrder: 3 },
        { id: s4Id, orderIndex: 3, seriesOrder: 4 },
      ]);
    } finally {
      reopened.close();
    }
  });

  it("rolls back completely when a move is rejected (stale epoch, invalid position, or reversed reveal/hide interval)", () => {
    const conn = openDatabaseConnection(dataDir);
    try {
      const service = createManuscriptService(conn.sqlite);
      const p = service.createProject({ title: "Rollback Test" });
      const s2 = service.createScene({ chapterId: p.chapter.id, title: "Scene 2" });
      const treeBefore = service.getProjectTree(p.project.id);

      // 1. Stale epoch rejected
      expect(() =>
        service.reorderHierarchy({
          projectId: p.project.id,
          expectedContextEpoch: treeBefore.project.contextEpoch + 99,
          moves: [{ id: s2.scene.id, parentId: p.chapter.id, position: 0 }],
        }),
      ).toThrowError(AppServiceError);

      // 2. Out-of-bounds position rejected
      expect(() =>
        service.reorderHierarchy({
          projectId: p.project.id,
          expectedContextEpoch: treeBefore.project.contextEpoch,
          moves: [{ id: s2.scene.id, parentId: p.chapter.id, position: 5 }],
        }),
      ).toThrowError(AppServiceError);

      // 3. Reversed reveal/hide interval rejected (T13)
      conn.sqlite
        .prepare("INSERT INTO entities (id, project_id, kind, author_label) VALUES ('ent1', ?, 'character', 'Mara')")
        .run(p.project.id);
      conn.sqlite
        .prepare("INSERT INTO world_time_points (id, project_id, ordinal, label) VALUES ('wt1', ?, 1, 'Day 1')")
        .run(p.project.id);
      conn.sqlite
        .prepare("INSERT INTO canon_commits (id, project_id, revision, action, idempotency_key) VALUES ('c1', ?, 1, 'seed', 'k1')")
        .run(p.project.id);
      conn.sqlite
        .prepare(
          `INSERT INTO canon_versions (
            id, project_id, logical_id, version_no, kind, subject_entity_id, predicate,
            value_json, temporal_mode, world_from_id, reveal_boundary_id, hide_boundary_id, audience, commit_id
          ) VALUES ('cv1', ?, 'log1', 1, 'state', 'ent1', 'hand_injury', '{"value":"NONE"}', 'world', 'wt1', ?, ?, 'public', 'c1')`,
        )
        .run(p.project.id, p.boundaries.entry.id, s2.boundaries.exit.id);
      conn.sqlite
        .prepare("INSERT INTO canon_heads (project_id, logical_id, version_id, updated_commit_id) VALUES (?, 'log1', 'cv1', 'c1')")
        .run(p.project.id);

      let conflictErr: unknown;
      try {
        service.reorderHierarchy({
          projectId: p.project.id,
          expectedContextEpoch: treeBefore.project.contextEpoch,
          moves: [{ id: s2.scene.id, parentId: p.chapter.id, position: 0 }],
        });
      } catch (err) {
        conflictErr = err;
      }
      expect(conflictErr).toBeInstanceOf(AppServiceError);
      expect((conflictErr as AppServiceError).code).toBe("REORDER_CONFLICT");

      const treeAfter = service.getProjectTree(p.project.id);
      expect(treeAfter).toEqual(treeBefore);
    } finally {
      conn.close();
    }
  });

  it("moves chapters across books, rejects invalid passage coverage and invalid parents, and rolls back cleanly", () => {
    const conn = openDatabaseConnection(dataDir);
    try {
      const service = createManuscriptService(conn.sqlite);
      const p = service.createProject({ title: "Cross-Book Move" });
      const s2 = service.createScene({ chapterId: p.chapter.id, title: "B1 Ch1 Sc2" });
      const b2 = service.createBook({ projectId: p.project.id, title: "Book 2" });
      const c2 = service.createChapter({ bookId: b2.book.id, title: "Book 2 Ch 1" });
      const s3 = service.createScene({ chapterId: c2.chapter.id, title: "B2 Ch1 Sc1" });

      // Move entire chapter p.chapter (with p.scene and s2) into Book 2 before c2
      let tree = service.getProjectTree(p.project.id);
      tree = service.reorderHierarchy({
        projectId: p.project.id,
        expectedContextEpoch: tree.contextEpoch,
        moves: [{ id: p.chapter.id, parentId: b2.book.id, position: 0 }],
      });

      expect(tree.books[0].chapters).toHaveLength(0);
      expect(tree.books[1].chapters.map((c) => c.id)).toEqual([p.chapter.id, c2.chapter.id]);
      expect(
        tree.books[1].chapters.flatMap((c) => c.scenes.map((s) => ({ id: s.id, seriesOrder: s.seriesOrder }))),
      ).toEqual([
        { id: p.scene.id, seriesOrder: 1 },
        { id: s2.scene.id, seriesOrder: 2 },
        { id: s3.scene.id, seriesOrder: 3 },
      ]);

      // Reject invalid parent kind (scene under book)
      expect(() =>
        service.reorderHierarchy({
          projectId: p.project.id,
          expectedContextEpoch: tree.contextEpoch,
          moves: [{ id: s3.scene.id, parentId: b2.book.id, position: 0 }],
        }),
      ).toThrowError(AppServiceError);

      // Reject duplicate move target
      expect(() =>
        service.reorderHierarchy({
          projectId: p.project.id,
          expectedContextEpoch: tree.contextEpoch,
          moves: [
            { id: s2.scene.id, parentId: p.chapter.id, position: 0 },
            { id: s2.scene.id, parentId: p.chapter.id, position: 1 },
          ],
        }),
      ).toThrowError(AppServiceError);

      // Reject reversed passage coverage when moving s3 ahead of p.scene
      conn.sqlite
        .prepare(
          `INSERT INTO context_passages (
            id, project_id, source_revision_id, text, kind, audience, reveal_boundary_id, covers_through_boundary_id, approval
          ) VALUES ('pass1', ?, ?, 'Summary', 'summary', 'public', ?, ?, 'approved')`,
        )
        .run(p.project.id, p.initialRevision.id, p.boundaries.entry.id, s3.boundaries.exit.id);

      let passageErr: unknown;
      try {
        service.reorderHierarchy({
          projectId: p.project.id,
          expectedContextEpoch: tree.contextEpoch,
          moves: [{ id: c2.chapter.id, parentId: b2.book.id, position: 0 }],
        });
      } catch (err) {
        passageErr = err;
      }
      expect(passageErr).toBeInstanceOf(AppServiceError);
      expect((passageErr as AppServiceError).code).toBe("REORDER_CONFLICT");

      // Tree and epoch remain untouched after rejections
      expect(service.getProjectTree(p.project.id)).toEqual(tree);
      expect(conn.sqlite.pragma("foreign_key_check")).toEqual([]);
      expect(conn.sqlite.pragma("integrity_check", { simple: true })).toBe("ok");
    } finally {
      conn.close();
    }
  });
});


describe("scene metadata status, colorTag, and povEntityId validation", () => {
  it("validates povEntityId ownership/type/archive state alongside status and colorTag", async () => {
    const { mkdtempSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join, resolve } = await import("node:path");
    const { initializeDatabase } = await import("../src/db/migrations.ts");
    const { openDatabaseConnection } = await import("../src/db/connection.ts");
    const { createManuscriptService } = await import("../src/services/manuscript-service.ts");

    const dir = mkdtempSync(join(tmpdir(), "ns-meta-svc-"));
    try {
      await initializeDatabase(dir, resolve(process.cwd(), "migrations"));
      const conn = openDatabaseConnection(dir);
      try {
        const svc = createManuscriptService(conn.sqlite);
        const p1 = svc.createProject({ title: "POV & Status Alpha" });
        const p2 = svc.createProject({ title: "POV & Status Beta" });

        const povChar = svc.createEntity({
          projectId: p1.project.id,
          kind: "character",
          authorLabel: "Captain Mara",
        });
        const place = svc.createEntity({
          projectId: p1.project.id,
          kind: "location",
          authorLabel: "North Pier",
        });
        const retiredChar = svc.createEntity({
          projectId: p1.project.id,
          kind: "character",
          authorLabel: "Old Sailor",
        });
        const foreignChar = svc.createEntity({
          projectId: p2.project.id,
          kind: "character",
          authorLabel: "Beta Protagonist",
        });
        const afterRemove = svc.removeEntity({ entityId: retiredChar.entity.id, projectId: p1.project.id });

        // Reject non-character entity
        expect(() =>
          svc.updateSceneMetadata({
            sceneId: p1.scene.id,
            projectId: p1.project.id,
            expectedContextEpoch: afterRemove.contextEpoch,
            povEntityId: place.entity.id,
          }),
        ).toThrow(/character/i);

        // Reject archived character
        expect(() =>
          svc.updateSceneMetadata({
            sceneId: p1.scene.id,
            projectId: p1.project.id,
            expectedContextEpoch: afterRemove.contextEpoch,
            povEntityId: retiredChar.entity.id,
          }),
        ).toThrow();

        // Reject cross-project character
        expect(() =>
          svc.updateSceneMetadata({
            sceneId: p1.scene.id,
            projectId: p1.project.id,
            expectedContextEpoch: afterRemove.contextEpoch,
            povEntityId: foreignChar.entity.id,
          }),
        ).toThrow();

        // Valid character + status + colorTag
        const updated = svc.updateSceneMetadata({
          sceneId: p1.scene.id,
          projectId: p1.project.id,
          expectedContextEpoch: afterRemove.contextEpoch,
          povEntityId: povChar.entity.id,
          status: "locked",
          colorTag: "#55618d",
        });
        expect(updated.sceneDetail.scene.povEntityId).toBe(povChar.entity.id);
        expect(updated.sceneDetail.scene.status).toBe("locked");
        expect(updated.sceneDetail.scene.colorTag).toBe("#55618d");

        // Reject invalid status or overly long colorTag
        expect(() =>
          svc.updateSceneMetadata({
            sceneId: p1.scene.id,
            projectId: p1.project.id,
            expectedContextEpoch: updated.contextEpoch,
            status: "archived",
          }),
        ).toThrow();
        expect(() =>
          svc.updateSceneMetadata({
            sceneId: p1.scene.id,
            projectId: p1.project.id,
            expectedContextEpoch: updated.contextEpoch,
            colorTag: "x".repeat(40),
          }),
        ).toThrow();

        // Clear POV and colorTag
        const cleared = svc.updateSceneMetadata({
          sceneId: p1.scene.id,
          projectId: p1.project.id,
          expectedContextEpoch: updated.contextEpoch,
          povEntityId: null,
          colorTag: null,
          status: "outline",
        });
        expect(cleared.sceneDetail.scene.povEntityId).toBeNull();
        expect(cleared.sceneDetail.scene.colorTag).toBeNull();
        expect(cleared.sceneDetail.scene.status).toBe("outline");
      } finally {
        conn.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
