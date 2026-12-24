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

describe("P1.5 Story Bible entities and scene attachments", () => {
  let dataDir: string;

  beforeEach(async () => {
    dataDir = mkdtempSync(join(tmpdir(), "novel-studio-p15-"));
    await initializeDatabase(dataDir, migrationsDir);
  });

  afterEach(() => {
    rmSync(dataDir, { recursive: true, force: true });
  });

  it("creates, lists, updates, and soft-removes entities while keeping author notes isolated from canon", () => {
    const conn = openDatabaseConnection(dataDir);
    let projectId: string;
    let maraId: string;
    let lanternId: string;

    try {
      const service = createManuscriptService(conn.sqlite);
      const p = service.createProject({ title: "Bible Test" });
      projectId = p.project.id;

      const mara = service.createEntity({
        projectId,
        kind: "character",
        authorLabel: "Mara Vance",
        authorNotes: "Secretly suspects Elias took the seal.",
      });
      maraId = mara.entity.id;
      expect(mara.entity.kind).toBe("character");
      expect(mara.entity.authorLabel).toBe("Mara Vance");
      expect(mara.entity.authorNotes).toBe("Secretly suspects Elias took the seal.");
      expect(mara.entity.archived).toBe(false);

      const lantern = service.createEntity({
        projectId,
        kind: "item",
        authorLabel: "Brass Lantern",
      });
      lanternId = lantern.entity.id;
      expect(lantern.entity.authorNotes).toBe("");

      // Author notes/labels do NOT create canon_versions automatically
      const canonCount = conn.sqlite.prepare("SELECT COUNT(*) FROM canon_versions").pluck().get() as number;
      expect(canonCount).toBe(0);

      // Update entity label, notes, and kind (deriving projectId from stored entity)
      const updated = service.updateEntity({
        entityId: lanternId,
        authorLabel: "Cracked Brass Lantern",
        authorNotes: "Oil leaks near the wick.",
        kind: "item",
      });
      expect(updated.entity.authorLabel).toBe("Cracked Brass Lantern");
      expect(updated.entity.authorNotes).toBe("Oil leaks near the wick.");

      // Reject unsupported kind
      expect(() =>
        service.createEntity({
          projectId,
          kind: "magic_system",
          authorLabel: "Invalid",
        }),
      ).toThrowError(AppServiceError);

      // Soft-remove lantern (even if referenced by a scene POV or canon later, row remains soft-deleted)
      const removed = service.removeEntity({ entityId: lanternId });
      expect(removed.removed).toBe(true);
      expect(removed.deletedAt).toBeTruthy();

      const activeList = service.listEntities({ projectId });
      expect(activeList.map((e) => e.id)).toEqual([maraId]);

      const rawDeletedRow = conn.sqlite
        .prepare("SELECT deleted_at FROM entities WHERE id = ?")
        .pluck()
        .get(lanternId);
      expect(rawDeletedRow).toBeTruthy();

      // Updating a soft-removed entity is rejected
      expect(() =>
        service.updateEntity({ entityId: lanternId, authorLabel: "Zombie" }),
      ).toThrowError(AppServiceError);
    } finally {
      conn.close();
    }

    // Reopen from disk and confirm entity persistence
    const reopened = openDatabaseConnection(dataDir);
    try {
      const service = createManuscriptService(reopened.sqlite);
      const list = service.listEntities({ projectId });
      expect(list).toHaveLength(1);
      expect(list[0]).toMatchObject({
        id: maraId,
        kind: "character",
        authorLabel: "Mara Vance",
        authorNotes: "Secretly suspects Elias took the seal.",
      });
    } finally {
      reopened.close();
    }
  });

  it("attaches and detaches entities idempotently, rejects cross-project references, and persists attachments across reopen", () => {
    const conn = openDatabaseConnection(dataDir);
    let alphaProjectId: string;
    let alphaSceneId: string;
    let maraId: string;

    try {
      const service = createManuscriptService(conn.sqlite);
      const alpha = service.createProject({ title: "Alpha" });
      const beta = service.createProject({ title: "Beta" });
      alphaProjectId = alpha.project.id;
      alphaSceneId = alpha.scene.id;

      const mara = service.createEntity({
        projectId: alphaProjectId,
        kind: "character",
        authorLabel: "Mara",
        authorNotes: "POV notes",
      });
      maraId = mara.entity.id;

      const harbour = service.createEntity({
        projectId: alphaProjectId,
        kind: "location",
        authorLabel: "North Harbour",
      });

      const outsider = service.createEntity({
        projectId: beta.project.id,
        kind: "character",
        authorLabel: "Beta Outsider",
      });

      // Cross-project entity update/remove/attach/detach rejected with CROSS_PROJECT_REFERENCE
      let crossUpdateErr: unknown;
      try {
        service.updateEntity({
          projectId: beta.project.id,
          entityId: maraId,
          authorLabel: "Hijacked",
        });
      } catch (err) {
        crossUpdateErr = err;
      }
      expect(crossUpdateErr).toBeInstanceOf(AppServiceError);
      expect((crossUpdateErr as AppServiceError).code).toBe("CROSS_PROJECT_REFERENCE");

      let crossAttachErr: unknown;
      try {
        service.attachEntityToScene({ sceneId: alphaSceneId, entityId: outsider.entity.id });
      } catch (err) {
        crossAttachErr = err;
      }
      expect(crossAttachErr).toBeInstanceOf(AppServiceError);
      expect((crossAttachErr as AppServiceError).code).toBe("CROSS_PROJECT_REFERENCE");

      let crossDetachErr: unknown;
      try {
        service.detachEntityFromScene({ sceneId: alphaSceneId, entityId: outsider.entity.id });
      } catch (err) {
        crossDetachErr = err;
      }
      expect(crossDetachErr).toBeInstanceOf(AppServiceError);
      expect((crossDetachErr as AppServiceError).code).toBe("CROSS_PROJECT_REFERENCE");

      // Attach Mara + North Harbour
      const att1 = service.attachEntityToScene({ sceneId: alphaSceneId, entityId: maraId });
      expect(att1.attachments.map((a) => a.entityId)).toEqual([maraId]);
      expect(att1.attachments[0].attachedBy).toBe("author");

      // Repeated attach is idempotent (no PK crash, retains single attachment)
      const att1Repeat = service.attachEntityToScene({ sceneId: alphaSceneId, entityId: maraId });
      expect(att1Repeat.attachments).toHaveLength(1);

      service.attachEntityToScene({ sceneId: alphaSceneId, entityId: harbour.entity.id });
      expect(service.getScene(alphaSceneId).attachments.map((a) => a.authorLabel)).toEqual([
        "Mara",
        "North Harbour",
      ]);

      // Detach North Harbour, then repeat detach cleanly (idempotent)
      const det1 = service.detachEntityFromScene({ sceneId: alphaSceneId, entityId: harbour.entity.id });
      expect(det1.detached).toBe(true);
      expect(det1.attachments.map((a) => a.entityId)).toEqual([maraId]);

      const det1Repeat = service.detachEntityFromScene({ sceneId: alphaSceneId, entityId: harbour.entity.id });
      expect(det1Repeat.detached).toBe(false);
      expect(det1Repeat.attachments.map((a) => a.entityId)).toEqual([maraId]);

      // Soft-removing an entity clears its active scene_entities attachment without breaking FK constraints
      const tempItem = service.createEntity({
        projectId: alphaProjectId,
        kind: "faction",
        authorLabel: "Harbour Guild",
      });
      service.attachEntityToScene({ sceneId: alphaSceneId, entityId: tempItem.entity.id });
      expect(service.getScene(alphaSceneId).attachments).toHaveLength(2);
      service.removeEntity({ entityId: tempItem.entity.id });
      expect(service.getScene(alphaSceneId).attachments.map((a) => a.entityId)).toEqual([maraId]);
    } finally {
      conn.close();
    }

    // Reopen from disk and confirm attachments survive reopen
    const reopened = openDatabaseConnection(dataDir);
    try {
      const service = createManuscriptService(reopened.sqlite);
      const sceneDetail = service.getScene(alphaSceneId);
      expect(sceneDetail.attachments).toHaveLength(1);
      expect(sceneDetail.attachments[0]).toMatchObject({
        entityId: maraId,
        projectId: alphaProjectId,
        sceneId: alphaSceneId,
        kind: "character",
        authorLabel: "Mara",
        authorNotes: "POV notes",
        attachedBy: "author",
      });
      expect(reopened.sqlite.pragma("foreign_key_check")).toEqual([]);
      expect(reopened.sqlite.pragma("integrity_check", { simple: true })).toBe("ok");
    } finally {
      reopened.close();
    }
  });
});
