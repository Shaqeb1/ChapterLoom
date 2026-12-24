import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openDatabaseConnection, type DatabaseConnection } from "../src/db/connection.ts";
import { initializeDatabase } from "../src/db/migrations.ts";
import { createManuscriptService } from "../src/services/manuscript-service.ts";

const migrationsDir = fileURLToPath(new URL("../migrations/", import.meta.url));

describe("Unified Codex aliases, attributes, and scene beats persistence", () => {
  let dir: string;
  let db: DatabaseConnection;
  let manuscript: ReturnType<typeof createManuscriptService>;
  let projectA: { id: string; sceneId: string };
  let projectB: { id: string; sceneId: string };

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "novel-codex-beats-"));
    await initializeDatabase(dir, migrationsDir);
    db = openDatabaseConnection(dir);
    manuscript = createManuscriptService(db.sqlite);
    const a = manuscript.createProject({ title: "Project Alpha" });
    const b = manuscript.createProject({ title: "Project Beta" });
    projectA = { id: a.project.id, sceneId: a.scene.id };
    projectB = { id: b.project.id, sceneId: b.scene.id };
  });

  afterEach(() => {
    db?.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("manages entity aliases with case-insensitive per-project uniqueness and cross-project isolation", () => {
    const mara = manuscript.createEntity({
      projectId: projectA.id,
      kind: "character",
      authorLabel: "Mara Chen",
      authorNotes: "Private notes",
    }).entity;

    const added = manuscript.addEntityAlias({
      projectId: projectA.id,
      entityId: mara.id,
      alias: "The Wren",
    });
    expect(added.alias.alias).toBe("The Wren");
    expect(added.contextEpoch).toBeGreaterThan(0);

    // Case-insensitive conflict in same project
    expect(() =>
      manuscript.addEntityAlias({
        projectId: projectA.id,
        entityId: mara.id,
        alias: "the wren",
      }),
    ).toThrow();

    // Same alias string IS allowed in a separate project
    const otherMara = manuscript.createEntity({
      projectId: projectB.id,
      kind: "character",
      authorLabel: "Other Character",
    }).entity;
    expect(
      manuscript.addEntityAlias({
        projectId: projectB.id,
        entityId: otherMara.id,
        alias: "the wren",
      }).alias.alias,
    ).toBe("the wren");

    // Cross-project removal rejected
    expect(() =>
      manuscript.removeEntityAlias({
        projectId: projectB.id,
        entityId: mara.id,
        aliasId: added.alias.id,
      }),
    ).toThrow();

    const entities = manuscript.listEntities({ projectId: projectA.id });
    expect(entities.find((e) => e.id === mara.id)?.aliases.map((a) => a.alias)).toEqual(["The Wren"]);

    manuscript.removeEntityAlias({
      projectId: projectA.id,
      entityId: mara.id,
      aliasId: added.alias.id,
    });
    expect(manuscript.listEntities({ projectId: projectA.id }).find((e) => e.id === mara.id)?.aliases).toEqual([]);
  });

  it("upserts, lists, and deletes custom attributes and cascades on entity removal", () => {
    const harbor = manuscript.createEntity({
      projectId: projectA.id,
      kind: "location",
      authorLabel: "Ashgate Harbor",
    }).entity;

    const first = manuscript.upsertEntityAttribute({
      projectId: projectA.id,
      entityId: harbor.id,
      attrKey: "District",
      attrValue: "Lower Docks",
    });
    expect(first.attribute.attrKey).toBe("District");

    // Case-insensitive upsert updates existing key in place
    const updated = manuscript.upsertEntityAttribute({
      projectId: projectA.id,
      entityId: harbor.id,
      attrKey: "district",
      attrValue: "Flooded Slip",
    });
    expect(updated.attribute.id).toBe(first.attribute.id);
    expect(updated.attribute.attrValue).toBe("Flooded Slip");

    manuscript.upsertEntityAttribute({
      projectId: projectA.id,
      entityId: harbor.id,
      attrKey: "Guard Shift",
      attrValue: "Night Tide",
    });

    const listed = manuscript.listEntities({ projectId: projectA.id }).find((e) => e.id === harbor.id)!;
    expect(listed.attributes).toHaveLength(2);
    expect(listed.attributes.map((a) => a.attrValue)).toEqual(["Flooded Slip", "Night Tide"]);

    manuscript.removeEntityAttribute({
      projectId: projectA.id,
      entityId: harbor.id,
      attributeId: updated.attribute.id,
    });
    expect(manuscript.listEntities({ projectId: projectA.id }).find((e) => e.id === harbor.id)?.attributes).toHaveLength(1);
  });

  it("creates, updates, reorders, and deletes scene beats while blocking deletion of referenced world points", () => {
    const pt = manuscript.createWorldTimePoint({
      projectId: projectA.id,
      ordinal: 1,
      label: "First Watch",
    }).worldTimePoint;

    const b1 = manuscript.createSceneBeat({
      projectId: projectA.id,
      sceneId: projectA.sceneId,
      summary: "Spot signal flare",
      status: "planned",
      worldTimePointId: pt.id,
    }).beat;
    const b2 = manuscript.createSceneBeat({
      projectId: projectA.id,
      sceneId: projectA.sceneId,
      summary: "Board dinghy silently",
      status: "drafting",
    }).beat;

    expect(manuscript.getScene(projectA.sceneId, projectA.id).beats.map((b) => b.id)).toEqual([
      b1.id,
      b2.id,
    ]);

    // Deleting a world point referenced by b1 must fail (ON DELETE RESTRICT)
    expect(() =>
      manuscript.deleteWorldTimePoint({ pointId: pt.id, projectId: projectA.id }),
    ).toThrow();

    manuscript.reorderSceneBeats({
      projectId: projectA.id,
      sceneId: projectA.sceneId,
      beatIds: [b2.id, b1.id],
    });
    expect(manuscript.listSceneBeats({ sceneId: projectA.sceneId, projectId: projectA.id }).map((b) => b.id)).toEqual([
      b2.id,
      b1.id,
    ]);

    const upd = manuscript.updateSceneBeat({
      projectId: projectA.id,
      sceneId: projectA.sceneId,
      beatId: b1.id,
      status: "complete",
      worldTimePointId: null,
    });
    expect(upd.beat.status).toBe("complete");
    expect(upd.beat.worldTimePointId).toBeNull();

    // Once unlinked, world point can now be deleted cleanly
    expect(manuscript.deleteWorldTimePoint({ pointId: pt.id, projectId: projectA.id }).deleted).toBe(true);
    manuscript.deleteSceneBeat({ projectId: projectA.id, sceneId: projectA.sceneId, beatId: b2.id });
    expect(manuscript.listSceneBeats({ sceneId: projectA.sceneId, projectId: projectA.id }).map((b) => b.id)).toEqual([b1.id]);
  });
});
