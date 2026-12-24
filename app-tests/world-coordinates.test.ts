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

describe("P2.1 world coordinates and boundaries", () => {
  let dataDir: string;

  beforeEach(async () => {
    dataDir = mkdtempSync(join(tmpdir(), "novel-studio-p21-"));
    await initializeDatabase(dataDir, migrationsDir);
  });

  afterEach(() => {
    rmSync(dataDir, { recursive: true, force: true });
  });

  it("manages project-scoped world-time points sorted numerically by ordinal with negative backstory and label display", () => {
    const conn = openDatabaseConnection(dataDir);
    try {
      const service = createManuscriptService(conn.sqlite);
      const alpha = service.createProject({ title: "Alpha" });
      const beta = service.createProject({ title: "Beta" });

      // Labels intentionally contradict lexicographic sort ("Zebra" at -10, "Alpha" at 100, "Mid" at 5)
      const ptHigh = service.createWorldTimePoint({
        projectId: alpha.project.id,
        ordinal: 100,
        label: "Alpha Future Autumn",
      });
      const ptNeg = service.createWorldTimePoint({
        projectId: alpha.project.id,
        ordinal: -10,
        label: "Zebra Flashback Winter",
      });
      const ptMid = service.createWorldTimePoint({
        projectId: alpha.project.id,
        ordinal: 5,
        label: "Middle Spring",
      });

      const list = service.listWorldTimePoints({ projectId: alpha.project.id });
      expect(list.map((p) => ({ ordinal: p.ordinal, label: p.label }))).toEqual([
        { ordinal: -10, label: "Zebra Flashback Winter" },
        { ordinal: 5, label: "Middle Spring" },
        { ordinal: 100, label: "Alpha Future Autumn" },
      ]);

      // Duplicate ordinal in same project rejected; same ordinal in separate project succeeds
      expect(() =>
        service.createWorldTimePoint({ projectId: alpha.project.id, ordinal: 5, label: "Duplicate" }),
      ).toThrowError(AppServiceError);

      const betaPoint = service.createWorldTimePoint({
        projectId: beta.project.id,
        ordinal: 5,
        label: "Beta Day 5",
      });
      expect(betaPoint.worldTimePoint.projectId).toBe(beta.project.id);

      // Cross-project update/delete rejected
      try {
        service.updateWorldTimePoint({
          pointId: ptMid.worldTimePoint.id,
          projectId: beta.project.id,
          label: "Sneaky Rename",
        });
        throw new Error("Expected cross-project error");
      } catch (err) {
        expect(err).toBeInstanceOf(AppServiceError);
        expect((err as AppServiceError).code).toBe("CROSS_PROJECT_REFERENCE");
      }

      // Edit label without disturbing ordinal
      const renamed = service.updateWorldTimePoint({
        pointId: ptNeg.worldTimePoint.id,
        label: "Childhood Prologue",
      });
      expect(renamed.worldTimePoint.ordinal).toBe(-10);
      expect(renamed.worldTimePoint.label).toBe("Childhood Prologue");

      // Delete unreferenced point succeeds; referenced point is blocked below
      const deletedHigh = service.deleteWorldTimePoint({ pointId: ptHigh.worldTimePoint.id });
      expect(deletedHigh.deleted).toBe(true);
      expect(service.listWorldTimePoints({ projectId: alpha.project.id }).map((p) => p.ordinal)).toEqual([
        -10, 5,
      ]);
    } finally {
      conn.close();
    }
  });

  it("allows unset (unknown) chronology and simultaneous world points, and rejects invalid entry/exit or partial coordinates", () => {
    const conn = openDatabaseConnection(dataDir);
    try {
      const service = createManuscriptService(conn.sqlite);
      const p = service.createProject({ title: "Chronology Checks" });
      const other = service.createProject({ title: "Other Project" });

      // Fresh scene starts valid with unset/unknown chronology
      const initialDetail = service.getScene(p.scene.id);
      expect(initialDetail.scene.worldEntryId).toBeNull();
      expect(initialDetail.scene.worldExitId).toBeNull();
      expect(initialDetail.scene.worldEntryOrdinal).toBeNull();
      expect(initialDetail.scene.worldExitOrdinal).toBeNull();

      const t10 = service.createWorldTimePoint({ projectId: p.project.id, ordinal: 10, label: "Day 10" })
        .worldTimePoint;
      const t20 = service.createWorldTimePoint({ projectId: p.project.id, ordinal: 20, label: "Day 20" })
        .worldTimePoint;
      const foreignPt = service.createWorldTimePoint({ projectId: other.project.id, ordinal: 15, label: "Foreign" })
        .worldTimePoint;

      const s2 = service.createScene({ chapterId: p.chapter.id, title: "Concurrent Scene" });

      // Partial coordinates (only entry or only exit) rejected with INVALID_CHRONOLOGY
      expect(() =>
        service.updateSceneMetadata({
          sceneId: p.scene.id,
          expectedContextEpoch: service.getProjectTree(p.project.id).contextEpoch,
          worldEntryId: t10.id,
          worldExitId: null,
        }),
      ).toThrowError(AppServiceError);

      // Reversed entry > exit (Day 20 -> Day 10) rejected with detailed conflict
      let reversedErr: unknown;
      try {
        service.updateSceneMetadata({
          sceneId: p.scene.id,
          expectedContextEpoch: service.getProjectTree(p.project.id).contextEpoch,
          worldEntryId: t20.id,
          worldExitId: t10.id,
        });
      } catch (err) {
        reversedErr = err;
      }
      expect(reversedErr).toBeInstanceOf(AppServiceError);
      expect((reversedErr as AppServiceError).code).toBe("INVALID_CHRONOLOGY");
      expect((reversedErr as AppServiceError).status).toBe(422);
      expect(
        ((reversedErr as AppServiceError).details?.conflicts as Array<{ kind: string; entryOrdinal: number; exitOrdinal: number }>)[0],
      ).toMatchObject({
        kind: "REVERSED_SCENE_WORLD_CHRONOLOGY",
        entryOrdinal: 20,
        exitOrdinal: 10,
      });

      // Cross-project world point rejected with 422 CROSS_PROJECT_REFERENCE
      expect(() =>
        service.updateSceneMetadata({
          sceneId: p.scene.id,
          expectedContextEpoch: service.getProjectTree(p.project.id).contextEpoch,
          worldEntryId: foreignPt.id,
          worldExitId: foreignPt.id,
        }),
      ).toThrowError(AppServiceError);

      // Simultaneous single-point scene (entry === exit at Day 10) succeeds
      const simOne = service.updateSceneMetadata({
        sceneId: p.scene.id,
        expectedContextEpoch: service.getProjectTree(p.project.id).contextEpoch,
        worldEntryId: t10.id,
        worldExitId: t10.id,
      });
      expect(simOne.sceneDetail.scene.worldEntryOrdinal).toBe(10);
      expect(simOne.sceneDetail.scene.worldExitOrdinal).toBe(10);

      // Simultaneous second scene sharing exact same coordinates (Day 10 -> Day 10) succeeds
      const simTwo = service.updateSceneMetadata({
        sceneId: s2.scene.id,
        expectedContextEpoch: simOne.contextEpoch,
        worldEntryId: t10.id,
        worldExitId: t10.id,
      });
      expect(simTwo.sceneDetail.scene.worldEntryId).toBe(t10.id);
      expect(simTwo.sceneDetail.scene.worldExitId).toBe(t10.id);

      // Referenced world point cannot be deleted while anchored by scenes
      expect(() =>
        service.deleteWorldTimePoint({
          pointId: t10.id,
          expectedContextEpoch: simTwo.contextEpoch,
        }),
      ).toThrowError(AppServiceError);

      // Assign Day 10 -> Day 20 on s1, then verify updating t10 ordinal to 25 (past t20!) is blocked cleanly
      const span = service.updateSceneMetadata({
        sceneId: p.scene.id,
        expectedContextEpoch: simTwo.contextEpoch,
        worldEntryId: t10.id,
        worldExitId: t20.id,
      });
      expect(() =>
        service.updateWorldTimePoint({
          pointId: t10.id,
          expectedContextEpoch: span.contextEpoch,
          ordinal: 25,
        }),
      ).toThrowError(AppServiceError);

      // Stale epoch rejected on metadata update
      expect(() =>
        service.updateSceneMetadata({
          sceneId: p.scene.id,
          expectedContextEpoch: span.contextEpoch - 1,
          worldEntryId: null,
          worldExitId: null,
        }),
      ).toThrowError(AppServiceError);

      // Clear coordinates back to unknown cleanly
      const cleared = service.updateSceneMetadata({
        sceneId: p.scene.id,
        expectedContextEpoch: span.contextEpoch,
        worldEntryId: null,
        worldExitId: null,
      });
      expect(cleared.sceneDetail.scene.worldEntryId).toBeNull();
      expect(cleared.sceneDetail.scene.worldExitId).toBeNull();
    } finally {
      conn.close();
    }
  });

  it.each`
    kind              | predicate       | otherSubject | firstObject | otherObject | sharedTransition | conflicts
    ${"state"}        | ${"hand_injury"} | ${"first"}   | ${null}     | ${null}     | ${false}         | ${true}
    ${"state"}        | ${"hand_injury"} | ${"first"}   | ${null}     | ${null}     | ${true}          | ${false}
    ${"relationship"} | ${"location"}   | ${"first"}   | ${"home"}   | ${"road"}   | ${false}         | ${true}
    ${"relationship"} | ${"trust_level"} | ${"first"}   | ${"second"} | ${"second"} | ${false}         | ${true}
    ${"relationship"} | ${"trust_level"} | ${"first"}   | ${"second"} | ${"third"}  | ${false}         | ${false}
    ${"relationship"} | ${"owns"}       | ${"second"}  | ${"seal"}   | ${"seal"}   | ${false}         | ${true}
    ${"relationship"} | ${"member_of"}  | ${"first"}   | ${"guild"}  | ${"crew"}   | ${false}         | ${false}
  `("checks $predicate ordinal changes (conflict: $conflicts)", ({
    kind, predicate, otherSubject, firstObject, otherObject, sharedTransition, conflicts,
  }) => {
    const conn = openDatabaseConnection(dataDir);
    try {
      const service = createManuscriptService(conn.sqlite);
      const { project } = service.createProject({ title: "Interval Checks" });
      const projectId = project.id;
      const points = [10, 20, 30].map((ordinal) =>
        service.createWorldTimePoint({ projectId, ordinal, label: `Day ${ordinal}` }).worldTimePoint,
      );
      const [start, end, later] = points;
      const insertEntity = conn.sqlite.prepare(
        "INSERT INTO entities (id, project_id, kind, author_label) VALUES (?, ?, ?, ?)",
      );
      for (const [id, entityKind] of [
        ["first", "character"], ["second", "character"], ["third", "character"],
        ["home", "location"], ["road", "location"], ["seal", "item"],
        ["guild", "faction"], ["crew", "faction"],
      ]) {
        insertEntity.run(id, projectId, entityKind, id);
      }

      conn.sqlite.prepare(`
        INSERT INTO canon_commits (id, project_id, revision, action, idempotency_key)
        VALUES ('commit', ?, 1, 'seed', 'seed')
      `).run(projectId);
      const insertVersion = conn.sqlite.prepare(`
        INSERT INTO canon_versions (
          id, project_id, logical_id, version_no, kind, subject_entity_id, predicate, object_entity_id,
          value_json, temporal_mode, world_from_id, world_to_id, reveal_boundary_id, audience, commit_id
        ) VALUES (?, ?, ?, 1, ?, ?, ?, ?, '{}', 'world', ?, ?, ?, 'public', 'commit')
      `);
      insertVersion.run(
        "earlier", projectId, "a", kind, "first", predicate, firstObject,
        start.id, end.id, project.projectStartBoundaryId,
      );
      insertVersion.run(
        "later", projectId, "b", kind, otherSubject, predicate, otherObject,
        sharedTransition ? end.id : later.id, null, project.projectStartBoundaryId,
      );
      conn.sqlite.prepare(`
        INSERT INTO canon_heads (project_id, logical_id, version_id, updated_commit_id)
        VALUES (?, 'a', 'earlier', 'commit'), (?, 'b', 'later', 'commit')
      `).run(projectId, projectId);

      const expectedContextEpoch = service.getProjectTree(projectId).contextEpoch;
      const move = { projectId, pointId: end.id, expectedContextEpoch, ordinal: 35, confirmCanonImpact: true };
      if (conflicts) {
        expect(() => service.updateWorldTimePoint({ ...move, label: "Unsaved Label" })).toThrow(
          expect.objectContaining({
            code: "CHRONOLOGY_CONFLICT",
            details: {
              conflicts: [expect.objectContaining({
                kind: "CANON_INTERVAL_OVERLAP",
                predicate,
                versionIds: ["earlier", "later"],
                intervals: [
                  { versionId: "earlier", logicalId: "a", fromOrdinal: 10, toOrdinal: 35 },
                  { versionId: "later", logicalId: "b", fromOrdinal: 30, toOrdinal: null },
                ],
              })],
            },
          }),
        );
        expect(service.listWorldTimePoints({ projectId }).find((point) => point.id === end.id))
          .toMatchObject({ ordinal: 20, label: "Day 20" });
        expect(service.getProjectTree(projectId).contextEpoch).toBe(expectedContextEpoch);
      } else {
        expect(service.updateWorldTimePoint(move).worldTimePoint.ordinal).toBe(35);
      }
    } finally {
      conn.close();
    }
  });

  it("allows reader-order changes after canon correction, retraction and archive invalidation", () => {
    const conn = openDatabaseConnection(dataDir);
    try {
      const service = createManuscriptService(conn.sqlite);
      const seed = service.createProject({ title: "Reader Order Checks" });
      const projectId = seed.project.id;
      const next = service.createScene({ chapterId: seed.chapter.id, title: "Later Reveal" });
      const archived = service.createScene({ chapterId: seed.chapter.id, title: "Archived Anchor" });

      conn.sqlite.prepare(`
        INSERT INTO canon_commits (id, project_id, revision, action, idempotency_key)
        VALUES ('first', ?, 1, 'seed', 'first'), ('correction', ?, 2, 'seed', 'correction')
      `).run(projectId, projectId);
      const insertVersion = conn.sqlite.prepare(`
        INSERT INTO canon_versions (
          id, project_id, logical_id, version_no, kind, value_json, temporal_mode,
          reveal_boundary_id, hide_boundary_id, audience, commit_id
        ) VALUES (?, ?, ?, ?, 'lore', '{"text":"Synthetic lore"}', 'atemporal', ?, ?, 'public', ?)
      `);
      const reveal = seed.boundaries.entry.id;
      const hide = next.boundaries.entry.id;
      insertVersion.run("superseded", projectId, "corrected", 1, reveal, hide, "first");
      insertVersion.run(
        "current", projectId, "corrected", 2, seed.project.projectStartBoundaryId, null, "correction",
      );
      insertVersion.run("retracted", projectId, "retracted", 1, reveal, hide, "first");
      insertVersion.run("stale", projectId, "stale", 1, archived.boundaries.entry.id, null, "first");
      conn.sqlite.prepare(`
        INSERT INTO canon_heads (project_id, logical_id, version_id, lifecycle, updated_commit_id)
        VALUES (?, 'corrected', 'current', 'active', 'correction'),
               (?, 'retracted', 'retracted', 'retracted', 'correction'),
               (?, 'stale', 'stale', 'active', 'first')
      `).run(projectId, projectId, projectId);

      const archiveResult = service.archiveScene({ projectId, sceneId: archived.scene.id });
      const reordered = service.reorderHierarchy({
        projectId,
        expectedContextEpoch: archiveResult.contextEpoch,
        moves: [{ id: next.scene.id, parentId: seed.chapter.id, position: 0 }],
      });
      expect(reordered.books[0].chapters[0].scenes.map((scene) => scene.id))
        .toEqual([next.scene.id, seed.scene.id]);
      expect(conn.sqlite.prepare("SELECT hide_boundary_id FROM canon_versions WHERE id = 'superseded'").pluck().get())
        .toBe(hide);
      expect(conn.sqlite.prepare("SELECT freshness FROM canon_heads WHERE version_id = 'stale'").pluck().get())
        .toBe("stale");
    } finally {
      conn.close();
    }
  });

  it("preserves world coordinates across cross-book reordering (including flashbacks) and rejects reveal/hide reversals with detailed conflicts", () => {
    const conn = openDatabaseConnection(dataDir);
    let projectId: string;
    let sceneAId: string;
    let sceneBId: string;
    let flashbackId: string;

    try {
      const service = createManuscriptService(conn.sqlite);
      const p = service.createProject({ title: "Two-Book Epic" });
      projectId = p.project.id;
      sceneAId = p.scene.id;

      const t5 = service.createWorldTimePoint({ projectId, ordinal: 5, label: "Childhood" }).worldTimePoint;
      const t6 = service.createWorldTimePoint({ projectId, ordinal: 6, label: "Childhood Exit" }).worldTimePoint;
      const t40 = service.createWorldTimePoint({ projectId, ordinal: 40, label: "Present Day 40" })
        .worldTimePoint;
      const t41 = service.createWorldTimePoint({ projectId, ordinal: 41, label: "Present Day 41" })
        .worldTimePoint;
      const t120 = service.createWorldTimePoint({ projectId, ordinal: 120, label: "Book 2 Storm" })
        .worldTimePoint;
      const t121 = service.createWorldTimePoint({ projectId, ordinal: 121, label: "Book 2 Aftermath" })
        .worldTimePoint;

      const book2 = service.createBook({ projectId, title: "Book Two" });
      const ch2 = service.createChapter({ bookId: book2.book.id, title: "Book Two Ch 1" });
      const sceneB = service.createScene({ chapterId: ch2.chapter.id, title: "Storm Arrival" });
      sceneBId = sceneB.scene.id;

      const flashbackScene = service.createScene({ chapterId: ch2.chapter.id, title: "Late Flashback" });
      flashbackId = flashbackScene.scene.id;

      // Scene A = #40->#41; Scene B = #120->#121; Flashback (in Book 2 after Scene B) = #5->#6
      let epoch = service.updateSceneMetadata({
        sceneId: sceneAId,
        expectedContextEpoch: service.getProjectTree(projectId).contextEpoch,
        worldEntryId: t40.id,
        worldExitId: t41.id,
      }).contextEpoch;
      epoch = service.updateSceneMetadata({
        sceneId: sceneBId,
        expectedContextEpoch: epoch,
        worldEntryId: t120.id,
        worldExitId: t121.id,
      }).contextEpoch;
      epoch = service.updateSceneMetadata({
        sceneId: flashbackId,
        expectedContextEpoch: epoch,
        worldEntryId: t5.id,
        worldExitId: t6.id,
      }).contextEpoch;

      // Leave one additional scene with unset/unknown chronology
      const unknownScene = service.createScene({ chapterId: p.chapter.id, title: "Interlude (Unknown)" });
      epoch = service.getProjectTree(projectId).contextEpoch;

      // Cross-book reorder: move flashbackScene into Book 1 Chapter 1 position 0, and move Book Two before Book 1
      const reordered = service.reorderHierarchy({
        projectId,
        expectedContextEpoch: epoch,
        moves: [
          { id: flashbackId, parentId: p.chapter.id, position: 0 },
          { id: book2.book.id, parentId: projectId, position: 0 },
        ],
      });

      const allAfterMove = reordered.books.flatMap((b) => b.chapters.flatMap((c) => c.scenes));
      expect(allAfterMove.map((s) => ({ title: s.title, seriesOrder: s.seriesOrder }))).toEqual([
        { title: "Storm Arrival", seriesOrder: 1 },
        { title: "Late Flashback", seriesOrder: 2 },
        { title: "Scene 1", seriesOrder: 3 },
        { title: "Interlude (Unknown)", seriesOrder: 4 },
      ]);

      // Verify all world coordinates remained untouched by cross-book reader reordering
      const byId = new Map(allAfterMove.map((s) => [s.id, s]));
      expect(byId.get(flashbackId)).toMatchObject({
        worldEntryId: t5.id,
        worldExitId: t6.id,
        worldEntryOrdinal: 5,
        worldExitOrdinal: 6,
      });
      expect(byId.get(sceneAId)).toMatchObject({
        worldEntryId: t40.id,
        worldExitId: t41.id,
        worldEntryOrdinal: 40,
        worldExitOrdinal: 41,
      });
      expect(byId.get(sceneBId)).toMatchObject({
        worldEntryId: t120.id,
        worldExitId: t121.id,
        worldEntryOrdinal: 120,
        worldExitOrdinal: 121,
      });
      expect(byId.get(unknownScene.scene.id)).toMatchObject({
        worldEntryId: null,
        worldExitId: null,
        worldEntryOrdinal: null,
        worldExitOrdinal: null,
      });

      // Attach a canon_version whose reveal is at Storm Arrival (#1 entry) and hide is at Scene 1 (#3 exit),
      // then attempt moving Book 1 before Book 2 -> MUST reject with REORDER_CONFLICT identifying the scenes
      conn.sqlite
        .prepare("INSERT INTO entities (id, project_id, kind, author_label) VALUES ('ent_m', ?, 'character', 'Mara')")
        .run(projectId);
      conn.sqlite
        .prepare(
          "INSERT INTO canon_commits (id, project_id, revision, action, idempotency_key) VALUES ('cmt_1', ?, 1, 'seed', 'k_p21')",
        )
        .run(projectId);
      conn.sqlite
        .prepare(
          `INSERT INTO canon_versions (
            id, project_id, logical_id, version_no, kind, subject_entity_id, predicate,
            value_json, temporal_mode, world_from_id, reveal_boundary_id, hide_boundary_id, audience, commit_id
          ) VALUES ('cv_p21', ?, 'secret_harbor_plan', 1, 'state', 'ent_m', 'harbor_access', '{"value":"OPEN"}', 'world', ?, ?, ?, 'public', 'cmt_1')`,
        )
        .run(projectId, t40.id, sceneB.boundaries.entry.id, p.boundaries.exit.id);
      conn.sqlite
        .prepare(
          "INSERT INTO canon_heads (project_id, logical_id, version_id, updated_commit_id) VALUES (?, 'secret_harbor_plan', 'cv_p21', 'cmt_1')",
        )
        .run(projectId);

      // Also verify updateWorldTimePoint detects reversed canon world interval if t40 moves past t120 when a canon version uses [t40, t120)
      conn.sqlite
        .prepare(
          `INSERT INTO canon_versions (
            id, project_id, logical_id, version_no, kind, subject_entity_id, predicate,
            value_json, temporal_mode, world_from_id, world_to_id, reveal_boundary_id, hide_boundary_id, audience, commit_id
          ) VALUES ('cv_world', ?, 'trust_span', 1, 'state', 'ent_m', 'trust_level', '{"value":"HIGH"}', 'world', ?, ?, ?, NULL, 'public', 'cmt_1')`,
        )
        .run(projectId, t40.id, t120.id, sceneB.boundaries.entry.id);
      conn.sqlite
        .prepare(
          "INSERT INTO canon_heads (project_id, logical_id, version_id, updated_commit_id) VALUES (?, 'trust_span', 'cv_world', 'cmt_1')",
        )
        .run(projectId);

      // Reorder moving Book 1 before Book 2 would put Scene 1 exit BEFORE Storm Arrival entry -> reject with detailed conflict
      let reorderErr: unknown;
      try {
        service.reorderHierarchy({
          projectId,
          expectedContextEpoch: reordered.contextEpoch,
          moves: [{ id: p.book.id, parentId: projectId, position: 0 }],
        });
      } catch (err) {
        reorderErr = err;
      }
      expect(reorderErr).toBeInstanceOf(AppServiceError);
      expect((reorderErr as AppServiceError).code).toBe("REORDER_CONFLICT");
      const conflicts = (reorderErr as AppServiceError).details?.conflicts as Array<{
        kind: string;
        logicalId?: string;
        revealLabel?: string;
        hideLabel?: string;
        message: string;
      }>;
      expect(conflicts[0]).toMatchObject({
        kind: "REVERSED_REVEAL_INTERVAL",
        logicalId: "secret_harbor_plan",
      });
      expect(conflicts[0].message).toContain("Storm Arrival");
      expect(conflicts[0].message).toContain("Scene 1");

      // Confirm canon_world [t40, t120) protects against t40 >= t120 ordinal update
      expect(() =>
        service.updateWorldTimePoint({
          pointId: t40.id,
          expectedContextEpoch: reordered.contextEpoch,
          ordinal: 120,
        }),
      ).toThrowError(AppServiceError);

      // Confirm canon impact confirmation is required when moving t40 (anchored by canon) past t5/t6 without invert
      let impactErr: unknown;
      try {
        service.updateWorldTimePoint({
          pointId: t40.id,
          expectedContextEpoch: reordered.contextEpoch,
          ordinal: 1,
        });
      } catch (err) {
        impactErr = err;
      }
      expect(impactErr).toBeInstanceOf(AppServiceError);
      expect((impactErr as AppServiceError).details?.requiresConfirmation).toBe(true);
    } finally {
      conn.close();
    }

    // Reopen DB from disk and verify exact order and world coordinates survived intact
    const reopened = openDatabaseConnection(dataDir);
    try {
      const tree = createManuscriptService(reopened.sqlite).getProjectTree(projectId);
      const scenes = tree.books.flatMap((b) => b.chapters.flatMap((c) => c.scenes));
      expect(scenes.map((s) => s.id)).toEqual([sceneBId, flashbackId, sceneAId, scenes[3].id]);
      expect(scenes[1]).toMatchObject({ worldEntryOrdinal: 5, worldExitOrdinal: 6, worldEntryLabel: "Childhood" });
      expect(scenes[2]).toMatchObject({ worldEntryOrdinal: 40, worldExitOrdinal: 41 });
    } finally {
      reopened.close();
    }
  });
});
