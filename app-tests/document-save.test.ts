import { spawnSync } from "node:child_process";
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

describe("P1.3 scene document save service", () => {
  let dataDir: string;

  beforeEach(async () => {
    dataDir = mkdtempSync(join(tmpdir(), "novel-studio-p13-save-"));
    await initializeDatabase(dataDir, migrationsDir);
  });

  afterEach(() => {
    rmSync(dataDir, { recursive: true, force: true });
  });

  it("recovers the previous complete scene after the writing process is killed mid-transaction", () => {
    const conn = openDatabaseConnection(dataDir);
    const service = createManuscriptService(conn.sqlite);
    const { scene, initialRevision } = service.createProject({ title: "Interrupted transaction" });
    const before = service.getScene(scene.id);
    conn.close();

    const connectionUrl = new URL("../src/db/connection.ts", import.meta.url).href;
    const manuscriptUrl = new URL("../src/services/manuscript-service.ts", import.meta.url).href;
    const worker = `
      import { writeSync } from "node:fs";
      import { openDatabaseConnection } from ${JSON.stringify(connectionUrl)};
      import { createManuscriptService } from ${JSON.stringify(manuscriptUrl)};
      const [dir, sceneId, baseRevisionId] = process.argv.slice(1);
      const { sqlite } = openDatabaseConnection(dir);
      sqlite.exec("BEGIN IMMEDIATE");
      const service = createManuscriptService(sqlite);
      const revision = service.saveSceneDocument({
        sceneId, baseRevisionId, clientMutationId: "interrupted",
        document: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Uncommitted prose" }] }] },
      });
      writeSync(1, revision.revisionId);
      process.kill(process.pid, "SIGKILL");
    `;
    const result = spawnSync(process.execPath, ["--input-type=module", "-e", worker, dataDir, scene.id, initialRevision.id], {
      encoding: "utf8",
      timeout: 10_000,
      windowsHide: true,
    });
    expect(result.error).toBeUndefined();
    expect(result.stderr).toBe("");
    if (process.platform === "win32") {
      expect(result.status).toBe(1);
    } else {
      expect(result.signal).toBe("SIGKILL");
    }
    const uncommittedRevisionId = result.stdout;
    expect(uncommittedRevisionId).toBeTruthy();
    expect(uncommittedRevisionId).not.toBe(initialRevision.id);

    const reopened = openDatabaseConnection(dataDir);
    try {
      expect(createManuscriptService(reopened.sqlite).getScene(scene.id)).toEqual(before);
      expect(reopened.sqlite.prepare("SELECT id FROM scene_revisions WHERE id = ?").get(uncommittedRevisionId)).toBeUndefined();
      expect(reopened.sqlite.pragma("foreign_key_check")).toEqual([]);
      expect(reopened.sqlite.pragma("integrity_check", { simple: true })).toBe("ok");
    } finally {
      reopened.close();
    }
  });

  it("validates Tiptap JSON, derives prose/wordCount/hash on server, and creates new revisions for formatting-only edits", () => {
    const conn = openDatabaseConnection(dataDir);
    try {
      const service = createManuscriptService(conn.sqlite);
      const seeded = service.ensureFirstManuscriptSeed();
      const tree = service.getProjectTree(seeded.projectId!);
      const sceneNode = tree.books[0].chapters[0].scenes[0];
      const initial = service.getScene(sceneNode.id);

      // Save plain prose edit
      const save1 = service.saveSceneDocument({
        sceneId: sceneNode.id,
        baseRevisionId: initial.currentRevision.id,
        clientMutationId: "mut-1",
        document: {
          type: "doc",
          content: [
            { type: "paragraph", content: [{ type: "text", text: "Lanterns flickered above the gate." }] },
          ],
        },
      });

      expect(save1.sceneId).toBe(sceneNode.id);
      expect(save1.revisionId).not.toBe(initial.currentRevision.id);
      expect(save1.wordCount).toBe(5);
      expect(save1.contentHash).toHaveLength(64);
      expect(save1.contextEpoch).toBe(1);

      // Save formatting-only edit (bold mark on same text -> same prose hash, new revision ID)
      const save2 = service.saveSceneDocument({
        sceneId: sceneNode.id,
        baseRevisionId: save1.revisionId,
        clientMutationId: "mut-2",
        document: {
          type: "doc",
          content: [
            {
              type: "paragraph",
              content: [{ type: "text", text: "Lanterns flickered above the gate.", marks: [{ type: "bold" }] }],
            },
          ],
        },
      });

      expect(save2.revisionId).not.toBe(save1.revisionId);
      expect(save2.contentHash).toBe(save1.contentHash);
      expect(save2.wordCount).toBe(5);
      expect(save2.contextEpoch).toBe(2);

      const loaded = service.getScene(sceneNode.id);
      expect(loaded.currentRevision.id).toBe(save2.revisionId);
      expect(loaded.currentRevision.parentRevisionId).toBe(save1.revisionId);
      expect(loaded.currentRevision.proseText).toBe("Lanterns flickered above the gate.");

      const revisionsCount = conn.sqlite
        .prepare("SELECT COUNT(*) FROM scene_revisions WHERE scene_id = ?")
        .pluck()
        .get(sceneNode.id) as number;
      expect(revisionsCount).toBe(3);

      // Reject disallowed node types / XSS shapes
      expect(() =>
        service.saveSceneDocument({
          sceneId: sceneNode.id,
          baseRevisionId: save2.revisionId,
          clientMutationId: "mut-bad-node",
          document: {
            type: "doc",
            content: [{ type: "script", content: [{ type: "text", text: "alert(1)" }] }],
          },
        }),
      ).toThrowError(AppServiceError);
    } finally {
      conn.close();
    }
  });

  it("enforces compare-and-swap 409 conflicts, idempotency ledger receipts, cross-project checks, and dependency invalidation", () => {
    const conn = openDatabaseConnection(dataDir);
    try {
      const service = createManuscriptService(conn.sqlite);
      const alpha = service.createProject({ title: "Alpha" });
      const beta = service.createProject({ title: "Beta" });

      // Cross-project save rejected
      expect(() =>
        service.saveSceneDocument({
          projectId: beta.project.id,
          sceneId: alpha.scene.id,
          baseRevisionId: alpha.initialRevision.id,
          clientMutationId: "mut-cross",
          document: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "X" }] }] },
        }),
      ).toThrowError(AppServiceError);

      // Pre-populate canon head & passage tied to alpha.initialRevision.id to verify invalidation on save
      conn.sqlite
        .prepare("INSERT INTO entities (id, project_id, kind, author_label) VALUES ('e1', ?, 'character', 'Mara')")
        .run(alpha.project.id);
      conn.sqlite
        .prepare("INSERT INTO world_time_points (id, project_id, ordinal, label) VALUES ('w1', ?, 1, 'Day 1')")
        .run(alpha.project.id);
      conn.sqlite
        .prepare("INSERT INTO canon_commits (id, project_id, revision, action, idempotency_key) VALUES ('cm1', ?, 1, 'seed', 'ck1')")
        .run(alpha.project.id);
      conn.sqlite
        .prepare(
          `INSERT INTO canon_versions (
            id, project_id, logical_id, version_no, kind, subject_entity_id, predicate,
            value_json, temporal_mode, world_from_id, reveal_boundary_id, audience, source_revision_id, commit_id
          ) VALUES ('v1', ?, 'l1', 1, 'state', 'e1', 'hand_injury', '{"value":"NONE"}', 'world', 'w1', ?, 'public', ?, 'cm1')`,
        )
        .run(alpha.project.id, alpha.boundaries.projectStart.id, alpha.initialRevision.id);
      conn.sqlite
        .prepare("INSERT INTO canon_heads (project_id, logical_id, version_id, updated_commit_id) VALUES (?, 'l1', 'v1', 'cm1')")
        .run(alpha.project.id);
      conn.sqlite
        .prepare(
          `INSERT INTO context_passages (
            id, project_id, source_revision_id, text, kind, audience, reveal_boundary_id, covers_through_boundary_id, approval
          ) VALUES ('p1', ?, ?, 'Initial summary', 'summary', 'public', ?, ?, 'approved')`,
        )
        .run(alpha.project.id, alpha.initialRevision.id, alpha.boundaries.projectStart.id, alpha.boundaries.exit.id);

      const docA = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Tab A revision" }] }] };
      const tabASave = service.saveSceneDocument({
        sceneId: alpha.scene.id,
        baseRevisionId: alpha.initialRevision.id,
        clientMutationId: "mut-tab-a",
        document: docA,
      });

      // Dependent canon head and passage marked stale atomically
      const headFreshness = conn.sqlite
        .prepare("SELECT freshness FROM canon_heads WHERE project_id = ? AND logical_id = 'l1'")
        .pluck()
        .get(alpha.project.id);
      const passageFreshness = conn.sqlite
        .prepare("SELECT freshness FROM context_passages WHERE id = 'p1'")
        .pluck()
        .get();
      expect(headFreshness).toBe("stale");
      expect(passageFreshness).toBe("stale");

      // Idempotent retry with same clientMutationId + payload returns original receipt
      const replay = service.saveSceneDocument({
        sceneId: alpha.scene.id,
        baseRevisionId: alpha.initialRevision.id,
        clientMutationId: "mut-tab-a",
        document: docA,
      });
      expect(replay).toEqual(tabASave);

      // Reusing same clientMutationId with different payload throws IDEMPOTENCY_CONFLICT (409)
      let idemConflict: unknown;
      try {
        service.saveSceneDocument({
          sceneId: alpha.scene.id,
          baseRevisionId: alpha.initialRevision.id,
          clientMutationId: "mut-tab-a",
          document: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Tampered" }] }] },
        });
      } catch (err) {
        idemConflict = err;
      }
      expect(idemConflict).toBeInstanceOf(AppServiceError);
      expect((idemConflict as AppServiceError).code).toBe("IDEMPOTENCY_CONFLICT");
      expect((idemConflict as AppServiceError).status).toBe(409);

      // Stale baseRevisionId (Tab B racing Tab A) throws REVISION_CONFLICT (409) with currentRevision details
      let revConflict: unknown;
      try {
        service.saveSceneDocument({
          sceneId: alpha.scene.id,
          baseRevisionId: alpha.initialRevision.id,
          clientMutationId: "mut-tab-b",
          document: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Tab B stale edit" }] }] },
        });
      } catch (err) {
        revConflict = err;
      }
      expect(revConflict).toBeInstanceOf(AppServiceError);
      const conflictErr = revConflict as AppServiceError;
      expect(conflictErr.code).toBe("REVISION_CONFLICT");
      expect(conflictErr.status).toBe(409);
      expect(conflictErr.details?.currentRevisionId).toBe(tabASave.revisionId);
      expect((conflictErr.details?.currentRevision as { proseText: string }).proseText).toBe("Tab A revision");

      // Server pointer stayed at Tab A's revision
      expect(service.getScene(alpha.scene.id).currentRevision.id).toBe(tabASave.revisionId);
    } finally {
      conn.close();
    }
  });
});
