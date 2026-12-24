import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openDatabaseConnection, type DatabaseConnection } from "../src/db/connection.ts";
import { initializeDatabase } from "../src/db/migrations.ts";
import { createCanonService } from "../src/services/canon-service.ts";
import { createManuscriptService } from "../src/services/manuscript-service.ts";

const migrationsDir = fileURLToPath(new URL("../migrations/", import.meta.url));

describe("P2.2 canon commits", () => {
  let dataDir: string;
  let conn: DatabaseConnection;
  let manuscript: ReturnType<typeof createManuscriptService>;
  let canon: ReturnType<typeof createCanonService>;
  let fixture: ReturnType<typeof makeFixture>;

  function makeFixture(title: string) {
    const manuscriptProject = manuscript.createProject({ title });
    const projectId = manuscriptProject.project.id;
    const [origin, change, after] = [1, 101, 120].map((ordinal) =>
      manuscript.createWorldTimePoint({ projectId, ordinal, label: `Day ${ordinal}` }).worldTimePoint.id,
    );
    const mara = manuscript.createEntity({ projectId, kind: "character", authorLabel: "Mara" }).entity.id;
    const elias = manuscript.createEntity({ projectId, kind: "character", authorLabel: "Elias" }).entity.id;
    return { ...manuscriptProject, projectId, origin, change, after, mara, elias };
  }

  beforeEach(async () => {
    dataDir = mkdtempSync(join(tmpdir(), "novel-studio-canon-"));
    await initializeDatabase(dataDir, migrationsDir);
    conn = openDatabaseConnection(dataDir);
    manuscript = createManuscriptService(conn.sqlite);
    canon = createCanonService(conn.sqlite);
    fixture = makeFixture("Canon fixture");
  });

  afterEach(() => {
    conn?.close();
    rmSync(dataDir, { recursive: true, force: true });
  });

  function position() {
    return manuscript.getProjectTree(fixture.projectId).project;
  }

  function commit(idempotencyKey: string, ...operations: unknown[]) {
    return canon.commit({ projectId: fixture.projectId, expectedContextEpoch: position().contextEpoch, idempotencyKey, operations });
  }

  function injury(value = "NONE") {
    return {
      kind: "state", predicate: "hand_injury", subjectEntityId: fixture.mara, value: { value },
      temporalMode: "world", worldFromId: fixture.origin, revealBoundaryId: fixture.project.projectStartBoundaryId,
      audience: "public",
    };
  }

  function lore(description = "The watch keeps a record.") {
    return {
      kind: "lore", predicate: "custom", value: { text: description }, temporalMode: "atemporal",
      revealBoundaryId: fixture.project.projectStartBoundaryId, audience: "restricted",
    };
  }

  function save(text: string, bold = false) {
    const { currentRevision } = manuscript.getScene(fixture.scene.id);
    return manuscript.saveSceneDocument({
      sceneId: fixture.scene.id, baseRevisionId: currentRevision.id, clientMutationId: `save-${currentRevision.id}`,
      document: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text, ...(bold ? { marks: [{ type: "bold" }] } : {}) }] }] },
    });
  }

  function readHead(logicalId: string) {
    return conn.sqlite.prepare("SELECT version_id, lifecycle, freshness, updated_commit_id FROM canon_heads WHERE project_id = ? AND logical_id = ?")
      .get(fixture.projectId, logicalId);
  }

  it("appends an interval closure and a separate adjacent value atomically with an idempotent receipt", () => {
    const opening = position();
    const first = commit("initial", { op: "create", fact: injury() });
    expect(first).toMatchObject({ canonRevision: 1, contextEpoch: opening.contextEpoch + 1 });
    const [original] = first.heads;
    const transition = {
      projectId: fixture.projectId, expectedContextEpoch: first.contextEpoch, idempotencyKey: "transition",
      operations: [
        { op: "create", operationId: "damaged", fact: { ...injury("DAMAGED"), worldFromId: fixture.change, revealBoundaryId: fixture.boundaries.exit.id } },
        { op: "append", logicalId: original.logicalId, baseVersionId: original.versionId, fact: { ...injury(), worldToId: fixture.change } },
      ],
    };
    const result = canon.commit(transition);
    expect(result).toMatchObject({ canonRevision: 2, contextEpoch: first.contextEpoch + 1 });
    expect(result.heads[0]).toMatchObject({ versionNo: 1, operationId: "damaged" });
    expect(result.heads[0].logicalId).not.toBe(original.logicalId);
    expect(result.heads[1]).toMatchObject({ versionNo: 2, logicalId: original.logicalId });
    expect(readHead(original.logicalId)).toMatchObject({ version_id: result.heads[1].versionId, lifecycle: "active", freshness: "valid" });

    const query = conn.sqlite.prepare(`
      SELECT json_extract(v.value_json,'$.value') AS value FROM canon_versions v
      JOIN canon_heads h ON h.project_id = v.project_id AND h.version_id = v.id
      JOIN world_time_points f ON f.id = v.world_from_id AND f.project_id = v.project_id
      LEFT JOIN world_time_points t ON t.id = v.world_to_id AND t.project_id = v.project_id
      WHERE v.project_id = ? AND f.ordinal <= ? AND (t.ordinal > ? OR t.id IS NULL)
    `).pluck();
    expect(query.all(fixture.projectId, 100, 100)).toEqual(["NONE"]);
    expect(query.all(fixture.projectId, 101, 101)).toEqual(["DAMAGED"]);
    expect(conn.sqlite.prepare("SELECT world_to_id FROM canon_versions WHERE id = ?").pluck().get(original.versionId)).toBeNull();
    expect(() => conn.sqlite.prepare("UPDATE canon_versions SET predicate = 'changed' WHERE id = ?").run(original.versionId)).toThrow(/immutable/);
    expect(() => conn.sqlite.prepare("DELETE FROM canon_commits WHERE id = ?").run(first.commitId)).toThrow(/immutable/);
    expect(canon.commit(transition)).toEqual(result);
    expect(() => canon.commit({ ...transition, message: "Changed request" })).toThrow(expect.objectContaining({ code: "IDEMPOTENCY_CONFLICT" }));
    expect(() => canon.commit({ ...transition, idempotencyKey: "stale-epoch" })).toThrow(expect.objectContaining({ code: "CONTEXT_STALE" }));
    expect(() => commit("stale-head", transition.operations[1])).toThrow(expect.objectContaining({ code: "CANON_HEAD_CONFLICT" }));
    expect(position()).toMatchObject({ contextEpoch: result.contextEpoch, canonRevision: 2 });
  });

  it("rolls back a late interval conflict and all other writes in its batch", () => {
    const { heads: [existing, unrelated] } = commit("seed",
      { op: "create", fact: injury() },
      { op: "create", fact: lore() },
    );
    const headBefore = readHead(unrelated.logicalId);
    const before = position();
    const retract = { op: "retract", logicalId: unrelated.logicalId, baseVersionId: unrelated.versionId };
    expect(() => commit("batch", retract,
      { op: "create", fact: { ...injury("DAMAGED"), worldFromId: fixture.change, audience: "author" } },
    )).toThrow(expect.objectContaining({ code: "CANON_INTERVAL_CONFLICT", details: {
      conflicts: [expect.objectContaining({ versionIds: expect.arrayContaining([existing.versionId]) })],
    } }));
    expect(position()).toEqual(before);
    expect(readHead(unrelated.logicalId)).toEqual(headBefore);
    expect(conn.sqlite.prepare("SELECT COUNT(*) FROM canon_versions WHERE project_id = ?").pluck().get(fixture.projectId)).toBe(2);
    expect(conn.sqlite.prepare("SELECT COUNT(*) FROM canon_commits WHERE project_id = ?").pluck().get(fixture.projectId)).toBe(1);
    const result = commit("batch", retract);
    expect(result.heads[0]).toMatchObject({ versionId: unrelated.versionId, lifecycle: "retracted" });
    expect(commit("reactivate", { ...retract, op: "append", fact: lore("Corrected.") }).heads[0])
      .toMatchObject({ lifecycle: "active", versionNo: 2 });
  });

  it("checks UTF-16 evidence and revalidates stale canon with a new immutable version", () => {
    const prose = "🐦 Mara holds the seal.";
    const original = save(prose);
    const evidence = {
      sourceRevisionId: original.revisionId, contentHash: original.contentHash,
      startUtf16: prose.indexOf("Mara"), endUtf16: prose.length, quote: "Mara holds the seal.",
    };
    const sourced = { ...lore(), sourceRevisionId: original.revisionId, evidence: [evidence] };
    for (const invalid of [
      { ...evidence, contentHash: "0".repeat(64) },
      { ...evidence, quote: "Elias holds the seal." },
      { ...evidence, startUtf16: 1, quote: prose.slice(1) },
    ]) {
      expect(() => commit("invalid", { op: "create", fact: { ...sourced, evidence: [invalid] } }))
        .toThrow(expect.objectContaining({ code: "INVALID_EVIDENCE" }));
    }
    const [current] = commit("sourced", { op: "create", fact: sourced }).heads;
    const next = save(prose, true);
    expect(next.contentHash).toBe(original.contentHash);
    expect(readHead(current.logicalId)).toMatchObject({ freshness: "stale" });
    expect(() => commit("old-source", { op: "create", fact: sourced }))
      .toThrow(expect.objectContaining({ code: "SOURCE_REVISION_STALE" }));
    const base = { op: "revalidate", logicalId: current.logicalId, baseVersionId: current.versionId };
    expect(() => commit("drop-source", { ...base, provenance: { sourceRevisionId: null, evidence: [] } }))
      .toThrow(expect.objectContaining({ code: "INVALID_EVIDENCE" }));
    const revised = commit("revalid", { ...base, provenance: {
      sourceRevisionId: next.revisionId, evidence: [{ ...evidence, sourceRevisionId: next.revisionId }],
    } }).heads[0];
    expect(revised).toMatchObject({ logicalId: current.logicalId, versionNo: 2, freshness: "valid" });
    expect(conn.sqlite.prepare("SELECT source_revision_id FROM canon_evidence WHERE canon_version_id = ? OR canon_version_id = ?")
      .pluck().all(current.versionId, revised.versionId)).toEqual(expect.arrayContaining([original.revisionId, next.revisionId]));
  });

  it("restores the old epoch and head when the final receipt write fails after evidence and dependencies were inserted", () => {
    const prose = "The bell rings.";
    const source = save(prose);
    const [old] = commit("original", { op: "create", fact: lore() }).heads;
    const headBefore = readHead(old.logicalId);
    const countersBefore = position();
    conn.sqlite.exec(`
      CREATE TRIGGER fail_canon_receipt BEFORE INSERT ON idempotency_requests
      WHEN NEW.scope = 'canon_commit' AND NEW.key = 'injected'
      BEGIN SELECT RAISE(ABORT, 'test receipt failure'); END;
    `);
    const correction = { op: "append", operationId: "corrected", logicalId: old.logicalId, baseVersionId: old.versionId, fact: {
      ...lore("The bell signals curfew."), sourceRevisionId: source.revisionId, evidence: [{
        sourceRevisionId: source.revisionId, contentHash: source.contentHash, startUtf16: 0, endUtf16: prose.length, quote: prose,
      }],
    } };
    const inference = { op: "create", fact: { ...lore(), dependencies: [{ operationId: "corrected" }] } };
    expect(() => commit("injected", correction, inference)).toThrow(/test receipt failure/);
    expect(position()).toEqual(countersBefore);
    expect(readHead(old.logicalId)).toEqual(headBefore);
    const counts = conn.sqlite.prepare(`SELECT (SELECT COUNT(*) FROM canon_versions) AS versions,
      (SELECT COUNT(*) FROM canon_commits) AS commits, (SELECT COUNT(*) FROM canon_evidence) AS evidence,
      (SELECT COUNT(*) FROM canon_dependencies) AS dependencies`).get();
    expect(counts).toEqual({ versions: 1, commits: 1, evidence: 0, dependencies: 0 });
    conn.sqlite.exec("DROP TRIGGER fail_canon_receipt");
    expect(commit("injected", correction, inference).canonRevision).toBe(2);
  });

  it("resolves forward references, stales dependents and passages, and rejects self and batch dependency cycles", () => {
    const claim = { ...lore(), kind: "proposition", value: { claim: "Elias holds the seal.", truth: "false" } };
    const knowledge = {
      ...injury(), kind: "knowledge", predicate: "believes", audience: "restricted",
      value: { note: "Mara was misled." }, targetVersion: { operationId: "claim" },
    };
    const result = commit("refs",
      { op: "create", operationId: "belief", fact: knowledge },
      { op: "create", operationId: "claim", fact: claim },
      { op: "create", operationId: "consequence", fact: { ...lore(), dependencies: [{ operationId: "belief" }] } },
    );
    const [belief, target, consequence] = result.heads;
    expect(conn.sqlite.prepare("SELECT target_version_id FROM canon_versions WHERE id = ?").pluck().get(belief.versionId)).toBe(target.versionId);
    expect(conn.sqlite.prepare("SELECT depends_on_version_id FROM canon_dependencies WHERE version_id = ?").pluck().all(belief.versionId)).toEqual([target.versionId]);
    const currentRevision = manuscript.getScene(fixture.scene.id).currentRevision.id;
    conn.sqlite.prepare(`INSERT INTO context_passages (id, project_id, source_revision_id, kind, text, audience,
      reveal_boundary_id, covers_through_boundary_id, approval) VALUES ('passage', ?, ?, 'summary', 'Synthetic', 'author', ?, ?, 'pending')`)
      .run(fixture.projectId, currentRevision, fixture.boundaries.exit.id, fixture.boundaries.exit.id);
    conn.sqlite.prepare("INSERT INTO passage_dependencies (passage_id, canon_version_id, project_id) VALUES ('passage', ?, ?)")
      .run(consequence.versionId, fixture.projectId);
    const corrected = commit("replace", { op: "append", logicalId: target.logicalId, baseVersionId: target.versionId, fact: { ...claim, value: { ...claim.value, truth: "unknown" } } });
    expect(readHead(belief.logicalId)).toMatchObject({ freshness: "stale", updated_commit_id: corrected.commitId });
    expect(readHead(consequence.logicalId)).toMatchObject({ freshness: "stale" });
    expect(conn.sqlite.prepare("SELECT freshness FROM context_passages WHERE id = 'passage'").pluck().get()).toBe("stale");
    expect(() => commit("bad-ref", { op: "create", fact: { ...lore(), dependencies: [target.versionId] } }))
      .toThrow(expect.objectContaining({ code: "DEPENDENCY_UNRESOLVED" }));
    const reviewed = commit("belief-reviewed", { op: "revalidate", logicalId: belief.logicalId, baseVersionId: belief.versionId,
      provenance: { targetVersion: corrected.heads[0].versionId } });
    expect(reviewed.heads[0]).toMatchObject({ freshness: "valid", versionNo: 2 });
    expect(readHead(consequence.logicalId)).toMatchObject({ freshness: "stale" });
    const cyclic = (name: string, target: string) => ({ op: "create", operationId: name, fact: { ...lore(), dependencies: [{ operationId: target }] } });
    expect(() => commit("cycle", cyclic("a", "b"), cyclic("b", "a"))).toThrow(expect.objectContaining({ code: "DEPENDENCY_CYCLE" }));
    expect(() => commit("self", cyclic("a", "a"))).toThrow(expect.objectContaining({ code: "DEPENDENCY_CYCLE" }));
    expect(position().canonRevision).toBe(3);
  });

  it("enforces project ownership for entity, world, anchor, evidence, version and logical references", () => {
    const other = makeFixture("Other Project");
    const foreign = canon.commit({ projectId: other.projectId, expectedContextEpoch: manuscript.getProjectTree(other.projectId).contextEpoch,
      idempotencyKey: "same-key", operations: [{ op: "create", fact: { ...lore(), revealBoundaryId: other.boundaries.entry.id } }] }).heads[0];
    for (const fact of [
      { ...injury(), subjectEntityId: other.mara },
      { ...injury(), worldFromId: other.origin },
      { ...injury(), revealBoundaryId: other.boundaries.entry.id },
      { ...lore(), sourceRevisionId: manuscript.getScene(other.scene.id).currentRevision.id },
      { ...lore(), dependencies: [foreign.versionId] },
    ]) {
      expect(() => commit("foreign", { op: "create", fact })).toThrow(expect.objectContaining({ code: "CROSS_PROJECT_REFERENCE" }));
    }
    expect(() => commit("foreign", { op: "retract", logicalId: foreign.logicalId, baseVersionId: foreign.versionId }))
      .toThrow(expect.objectContaining({ code: "CROSS_PROJECT_REFERENCE" }));
    expect(position().canonRevision).toBe(0);
    expect(commit("same-key", { op: "create", fact: lore() }).canonRevision).toBe(1);
    expect(manuscript.getProjectTree(other.projectId).project.canonRevision).toBe(1);
  });

  it("validates predicate values, singular ownership, set membership, and world and reveal bounds", () => {
    const entity = (kind: "item" | "faction", authorLabel: string) =>
      manuscript.createEntity({ projectId: fixture.projectId, kind, authorLabel }).entity.id;
    const seal = entity("item", "Seal");
    const guild = entity("faction", "Guild");
    const crew = entity("faction", "Crew");
    const relationship = (predicate: string, objectEntityId: string, subjectEntityId = fixture.mara) => ({
      ...injury(), kind: "relationship", predicate, objectEntityId, subjectEntityId, value: {},
    });
    const member = relationship("member_of", guild);
    commit("initial", { op: "create", fact: member }, { op: "create", fact: relationship("member_of", crew) },
      { op: "create", fact: relationship("owns", seal) });
    for (const fact of [member, relationship("owns", seal, fixture.elias)]) {
      expect(() => commit("overlap", { op: "create", fact })).toThrow(expect.objectContaining({ code: "CANON_INTERVAL_CONFLICT" }));
    }
    for (const fact of [{ ...injury(), value: { value: 123 } }, { ...injury(), predicate: "unknown" }, relationship("location", seal)]) {
      expect(() => commit("invalid", { op: "create", fact })).toThrow(expect.objectContaining({ code: "BAD_REQUEST" }));
    }
    for (const fact of [
      { ...injury(), worldToId: fixture.origin },
      { ...lore(), revealBoundaryId: fixture.boundaries.exit.id, hideBoundaryId: fixture.boundaries.entry.id },
    ]) {
      expect(() => commit("chronology", { op: "create", fact })).toThrow(expect.objectContaining({ code: "INVALID_CHRONOLOGY" }));
    }
    const remainingKinds = [
      { ...lore(), kind: "name", predicate: "display_name", subjectEntityId: fixture.mara, value: { text: "Mara" } },
      { ...lore(), kind: "style", predicate: "tense", value: { text: "Past tense" } },
      { ...injury(), kind: "event", predicate: "", subjectEntityId: null, value: { title: "The theft", description: "The seal disappears." },
        participants: [{ entityId: fixture.elias, role: "suspect" }] },
    ];
    const { heads } = commit("remaining-kinds", ...remainingKinds.map((fact) => ({ op: "create", fact })));
    expect(conn.sqlite.prepare("SELECT entity_id, role FROM event_participants WHERE event_version_id = ?").get(heads[2].versionId))
      .toEqual({ entity_id: fixture.elias, role: "suspect" });
  });
});
