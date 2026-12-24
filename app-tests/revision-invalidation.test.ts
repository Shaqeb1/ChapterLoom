import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openDatabaseConnection, type DatabaseConnection } from "../src/db/connection.ts";
import { initializeDatabase } from "../src/db/migrations.ts";
import { createCanonService } from "../src/services/canon-service.ts";
import { createManuscriptService } from "../src/services/manuscript-service.ts";
import { createSceneStateService } from "../src/services/scene-state-service.ts";

const migrationsDir = fileURLToPath(new URL("../migrations/", import.meta.url));

describe("P2.4 revision and canon invalidation", () => {
  let dataDir: string;
  let conn: DatabaseConnection;
  let manuscript: ReturnType<typeof createManuscriptService>;
  let canon: ReturnType<typeof createCanonService>;
  let state: ReturnType<typeof createSceneStateService>;
  let fixture: ReturnType<typeof seed>;

  beforeEach(async () => {
    dataDir = mkdtempSync(join(tmpdir(), "novel-studio-provenance-"));
    await initializeDatabase(dataDir, migrationsDir);
    conn = openDatabaseConnection(dataDir);
    manuscript = createManuscriptService(conn.sqlite);
    canon = createCanonService(conn.sqlite);
    state = createSceneStateService(conn.sqlite);
    fixture = seed();
  });

  afterEach(() => {
    conn?.close();
    rmSync(dataDir, { recursive: true, force: true });
  });

  function seed() {
    const source = manuscript.createProject({ title: "Provenance manuscript" });
    const projectId = source.project.id;
    const observer = manuscript.createScene({ chapterId: source.chapter.id, title: "Observing scene" });
    const point = manuscript.createWorldTimePoint({ projectId, ordinal: 10, label: "Day 10" });
    const actor = manuscript.createEntity({ projectId, kind: "character", authorLabel: "Mara" });
    manuscript.updateSceneMetadata({ sceneId: observer.scene.id, projectId, expectedContextEpoch: actor.contextEpoch,
      worldEntryId: point.worldTimePoint.id, worldExitId: point.worldTimePoint.id });
    return { source, observer, projectId, actorId: actor.entity.id, worldPointId: point.worldTimePoint.id };
  }

  function tree() { return manuscript.getProjectTree(fixture.projectId); }

  function saveSource(prose: string, bold = false) {
    const sceneId = fixture.source.scene.id;
    const { currentRevision } = manuscript.getScene(sceneId);
    return manuscript.saveSceneDocument({ sceneId, baseRevisionId: currentRevision.id, clientMutationId: `save-${currentRevision.id}`,
      document: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: prose,
        ...(bold ? { marks: [{ type: "bold" }] } : {}) }] }] } });
  }

  function lore(text: string) {
    return { kind: "lore", predicate: "rule", temporalMode: "atemporal", audience: "public", value: { text },
      revealBoundaryId: fixture.source.project.projectStartBoundaryId };
  }

  function commit(key: string, ...operations: unknown[]) {
    return canon.commit({ projectId: fixture.projectId, expectedContextEpoch: tree().contextEpoch, idempotencyKey: key, operations });
  }

  function addPassage(id: string, sourceRevisionId: string, deps: string[] = [], reveal = fixture.observer.boundaries.entry.id, covers = fixture.observer.boundaries.exit.id) {
    conn.sqlite.prepare(`
      INSERT INTO context_passages (id, project_id, source_revision_id, text, kind, audience, reveal_boundary_id, covers_through_boundary_id)
      VALUES (?, ?, ?, ?, 'summary', 'public', ?, ?)
    `).run(id, fixture.projectId, sourceRevisionId, `Synthetic text for ${id}`, reveal, covers);
    const insertDependency = conn.sqlite.prepare("INSERT INTO passage_dependencies (project_id, passage_id, canon_version_id) VALUES (?, ?, ?)");
    for (const depId of deps) insertDependency.run(fixture.projectId, id, depId);
    conn.sqlite.prepare("UPDATE context_passages SET approval = 'approved' WHERE project_id = ? AND id = ?").run(fixture.projectId, id);
  }

  function buildGraph(key: string, source: ReturnType<typeof saveSource>, evidenceQuote: string) {
    const evidence = { sourceRevisionId: source.revisionId, contentHash: source.contentHash,
      startUtf16: 0, endUtf16: evidenceQuote.length, quote: evidenceQuote };
    const result = commit(key,
      { op: "create", operationId: "claim", fact: { ...lore(`SOURCE_${key}`), evidence: [evidence] } },
      { op: "create", operationId: "knowledge", fact: {
        kind: "knowledge", predicate: "knows", subjectEntityId: fixture.actorId, targetVersion: { operationId: "claim" },
        audience: "restricted", temporalMode: "world", worldFromId: fixture.worldPointId,
        revealBoundaryId: fixture.source.project.projectStartBoundaryId, value: {},
      } },
      { op: "create", fact: { ...lore(`DEPENDS_${key}`), dependencies: [{ operationId: "knowledge" }] } },
      { op: "create", fact: { ...lore(`PRIMARY_${key}`), sourceRevisionId: source.revisionId, evidence: [evidence] } },
      { op: "create", fact: lore(`INDEPENDENT_${key}`) },
    );
    const [claim, knowledge, dependent, primary, independent] = result.heads;
    const observerRevision = manuscript.getScene(fixture.observer.scene.id).currentRevision.id;
    addPassage(`${key}-direct`, source.revisionId, [], fixture.source.boundaries.entry.id, fixture.source.boundaries.exit.id);
    addPassage(`${key}-transitive`, observerRevision, [dependent.versionId]);
    addPassage(`${key}-independent`, observerRevision, [independent.versionId]);
    conn.sqlite.prepare(`INSERT INTO extraction_runs (id, project_id, source_revision_id, source_hash, context_epoch,
      provider_id, model_id, schema_version, prompt_version, idempotency_key, status)
      VALUES (?, ?, ?, ?, ?, 'fixture', 'fixture', '1', '1', ?, 'awaiting_import')`)
      .run(key, fixture.projectId, source.revisionId, source.contentHash, result.contextEpoch, key);
    return { claim, knowledge, dependent, primary, independent, observerRevision };
  }

  function heads() {
    return conn.sqlite.prepare("SELECT * FROM canon_heads WHERE project_id = ? ORDER BY logical_id").all(fixture.projectId);
  }

  function expectHead(id: string, freshness: "valid" | "stale") {
    expect(heads()).toContainEqual(expect.objectContaining({ version_id: id, freshness }));
  }

  function expectPassage(id: string, freshness: "valid" | "stale") {
    expect(conn.sqlite.prepare("SELECT freshness, approval FROM context_passages WHERE project_id = ? AND id = ?")
      .get(fixture.projectId, id)).toEqual({ freshness, approval: "approved" });
  }

  function resolve() {
    return state.resolve({ sceneId: fixture.observer.scene.id, povEntityId: fixture.actorId });
  }

  it("invalidates a formatting-only revision across both provenance roots, a legacy knowledge link, and transitive passages", () => {
    const prose = "Mara heard the harbor bell.";
    const source = saveSource(prose);
    const graph = buildGraph("format", source, prose);
    // Older imported knowledge can retain its exact target without a materialized edge.
    conn.sqlite.prepare("DELETE FROM canon_dependencies WHERE project_id = ? AND version_id = ?")
      .run(fixture.projectId, graph.knowledge.versionId);
    expect(JSON.stringify(resolve())).toContain("DEPENDS_format");
    const epochBefore = tree().contextEpoch;
    const formatted = saveSource(prose, true);
    expect(formatted.contentHash).toBe(source.contentHash);
    expect(formatted.revisionId).not.toBe(source.revisionId);
    expect(formatted.contextEpoch).toBe(epochBefore + 1);
    for (const head of [graph.claim, graph.knowledge, graph.dependent, graph.primary]) expectHead(head.versionId, "stale");
    expectHead(graph.independent.versionId, "valid");
    expectPassage("format-direct", "stale");
    expectPassage("format-transitive", "stale");
    expectPassage("format-independent", "valid");
    expect(conn.sqlite.prepare("SELECT status FROM extraction_runs WHERE id = 'format'").pluck().get()).toBe("stale");
    expect(conn.sqlite.prepare("SELECT quote FROM canon_evidence WHERE canon_version_id = ?").pluck().get(graph.claim.versionId)).toBe(prose);

    // Verify the snapshot checks revision identity and dependency currency independently of all stale flags.
    conn.sqlite.prepare("UPDATE canon_heads SET freshness = 'valid' WHERE project_id = ?").run(fixture.projectId);
    const projection = JSON.stringify(resolve());
    expect(projection).not.toMatch(/SOURCE_format|DEPENDS_format|PRIMARY_format/);
    expect(projection).toContain("INDEPENDENT_format");
    expect(resolve().knowledge).toEqual([]);
  });

  it("invalidates on prose rewrite and keeps both earlier evidence chains stale when older text is restored", () => {
    const oldText = "The bell rang once.";
    const first = saveSource(oldText);
    const firstGraph = buildGraph("old", first, oldText);
    const editedText = "The bell rang twice.";
    const second = saveSource(editedText);
    expect(second.contentHash).not.toBe(first.contentHash);
    expectHead(firstGraph.claim.versionId, "stale");
    const secondGraph = buildGraph("edited", second, editedText);
    expect(JSON.stringify(resolve())).toContain("SOURCE_edited");
    const epochBefore = tree().contextEpoch;
    const restored = manuscript.restoreSceneRevision({ sceneId: fixture.source.scene.id, revisionId: first.revisionId,
      baseRevisionId: second.revisionId, clientMutationId: "restore-old-text" });
    expect(restored).toMatchObject({ contentHash: first.contentHash, proseText: oldText, contextEpoch: epochBefore + 1 });
    expect([first.revisionId, second.revisionId]).not.toContain(restored.revisionId);
    for (const [key, graph] of [["old", firstGraph], ["edited", secondGraph]] as const) {
      for (const head of [graph.claim, graph.knowledge, graph.dependent, graph.primary]) expectHead(head.versionId, "stale");
      expectPassage(`${key}-direct`, "stale");
      expectPassage(`${key}-transitive`, "stale");
    }
    expect(JSON.stringify(resolve())).not.toMatch(/SOURCE_old|SOURCE_edited|DEPENDS_old|DEPENDS_edited/);
  });

  it("invalidates scene sources and protected reveal and coverage anchors, and preserves review flags on unarchive", () => {
    const prose = "Mara leaves the harbor.";
    manuscript.reorderHierarchy({ projectId: fixture.projectId, expectedContextEpoch: tree().contextEpoch,
      moves: [{ id: fixture.source.scene.id, parentId: fixture.source.chapter.id, position: 1 }] });
    const later = manuscript.createScene({ chapterId: fixture.source.chapter.id, title: "Later coverage" });
    const graph = buildGraph("archive", saveSource(prose), prose);
    const { entry, exit } = fixture.source.boundaries;
    const [anchor, downstream] = commit("anchors",
      { op: "create", operationId: "anchor", fact: { ...lore("ARCHIVE_ANCHOR"), hideBoundaryId: exit.id } },
      { op: "create", fact: { ...lore("ARCHIVE_DEPENDENT"), dependencies: [{ operationId: "anchor" }] } },
    ).heads;
    addPassage("revealed-by-archive", graph.observerRevision, [], entry.id, later.boundaries.exit.id);
    addPassage("covered-by-archive", graph.observerRevision, [], fixture.source.project.projectStartBoundaryId!, exit.id);
    addPassage("anchor-transitive", graph.observerRevision, [downstream.versionId]);
    const before = tree();
    const archived = manuscript.archiveScene({ projectId: fixture.projectId, sceneId: fixture.source.scene.id, expectedContextEpoch: before.contextEpoch });
    expect(archived.contextEpoch).toBe(before.contextEpoch + 1);
    for (const id of [anchor.versionId, downstream.versionId, graph.claim.versionId, graph.knowledge.versionId, graph.dependent.versionId]) {
      expectHead(id, "stale");
    }
    for (const id of ["revealed-by-archive", "covered-by-archive", "anchor-transitive", "archive-direct", "archive-transitive"]) {
      expectPassage(id, "stale");
    }
    expectPassage("archive-independent", "valid");
    expect(conn.sqlite.prepare("SELECT id FROM scene_boundaries WHERE scene_id = ?").pluck().all(fixture.source.scene.id))
      .toEqual(expect.arrayContaining([entry.id, exit.id]));

    const unarchived = manuscript.unarchiveScene({ projectId: fixture.projectId, sceneId: fixture.source.scene.id,
      chapterId: fixture.source.chapter.id, position: 1 });
    expect(unarchived.contextEpoch).toBe(archived.contextEpoch + 1);
    expectHead(anchor.versionId, "stale");
    expectPassage("covered-by-archive", "stale");
    expect(JSON.stringify(resolve())).not.toMatch(/SOURCE_archive|DEPENDS_archive|ARCHIVE_DEPENDENT/);
  });

  it("stales exact-version beliefs and dependent passages on canon replacement even while the source remains current", () => {
    const prose = "The seal belonged to Mara.";
    const source = saveSource(prose);
    const graph = buildGraph("replace", source, prose);
    const before = tree();
    const updated = commit("correction", { op: "append", logicalId: graph.claim.logicalId, baseVersionId: graph.claim.versionId,
      fact: lore("The seal belonged to Elias.") });
    expect(updated.contextEpoch).toBe(before.contextEpoch + 1);
    expect(manuscript.getScene(fixture.source.scene.id).currentRevision.id).toBe(source.revisionId);
    expect(heads()).toContainEqual(expect.objectContaining({ version_id: graph.knowledge.versionId,
      freshness: "stale", updated_commit_id: updated.commitId }));
    expectHead(graph.dependent.versionId, "stale");
    expectHead(updated.heads[0].versionId, "valid");
    expectPassage("replace-transitive", "stale");
    expectPassage("replace-direct", "valid");
    expect(JSON.stringify(resolve())).toContain("The seal belonged to Elias.");
    expect(resolve().knowledge).toEqual([]);
  });

  it.each(["save", "archive", "canon"] as const)("rolls back %s, its invalidation, and the epoch together", (operation) => {
    const prose = "The bell was silent.";
    const source = saveSource(prose);
    const graph = buildGraph("rollback", source, prose);
    const before = tree();
    const headsBefore = heads();
    const query = conn.sqlite.prepare(`SELECT (SELECT COUNT(*) FROM scene_revisions) AS revisions,
      (SELECT COUNT(*) FROM canon_versions) AS versions, (SELECT COUNT(*) FROM canon_commits) AS commits,
      (SELECT COUNT(*) FROM idempotency_requests) AS receipts`);
    const counts = query.get();
    conn.sqlite.exec(`CREATE TRIGGER fail_epoch_update BEFORE UPDATE OF context_epoch ON projects
      BEGIN SELECT RAISE(ABORT, 'injected epoch failure'); END`);

    const run = {
      save: () => saveSource("The bell rang soon."),
      archive: () => manuscript.archiveScene({ sceneId: fixture.source.scene.id, expectedContextEpoch: before.contextEpoch }),
      canon: () => commit("failed-correction", { op: "append", logicalId: graph.claim.logicalId,
        baseVersionId: graph.claim.versionId, fact: lore("The bell sounded early.") }),
    }[operation];
    expect(run).toThrow(/injected epoch failure/);
    expect(tree()).toEqual(before);
    expect(heads()).toEqual(headsBefore);
    expect(query.get()).toEqual(counts);
    expect(manuscript.getScene(fixture.source.scene.id).currentRevision.id).toBe(source.revisionId);
    expectPassage("rollback-direct", "valid");
    expectPassage("rollback-transitive", "valid");
    expect(conn.sqlite.prepare("SELECT status FROM extraction_runs WHERE id = 'rollback'").pluck().get()).toBe("awaiting_import");
    expect(JSON.stringify(resolve())).toContain("DEPENDS_rollback");
  });
});
