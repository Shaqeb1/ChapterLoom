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
const theftText = "THEFT_SECRET_SENTINEL";
const childhoodText = "CHILDHOOD_SENTINEL";
const authorOnlyText = "AUTHOR_ONLY_SENTINEL";

describe("P2.3 database-backed state and knowledge", () => {
  let dataDir: string;
  let conn: DatabaseConnection;
  let manuscript: ReturnType<typeof createManuscriptService>;
  let canon: ReturnType<typeof createCanonService>;
  let state: ReturnType<typeof createSceneStateService>;
  let fixture: ReturnType<typeof buildFixture>;

  function buildFixture() {
    const created = manuscript.createProject({ title: "UNSAFE_PROJECT_TITLE" });
    const projectId = created.project.id;
    const points = new Map<number, string>();
    for (const ordinal of [0, 5, 6, 20, 21, 30, 31, 32, 40, 41, 80, 81, 90, 91, 100, 101, 120, 121]) {
      points.set(ordinal, manuscript.createWorldTimePoint({ projectId, ordinal, label: `Day ${ordinal}` }).worldTimePoint.id);
    }
    const point = (ordinal: number) => points.get(ordinal)!;

    function scene(title: string, entry: number, exit: number, chapterId = created.chapter.id) {
      const result = manuscript.createScene({ chapterId, title });
      manuscript.updateSceneMetadata({
        sceneId: result.scene.id, expectedContextEpoch: manuscript.getProjectTree(projectId).contextEpoch,
        worldEntryId: point(entry), worldExitId: point(exit),
      });
      return { id: result.scene.id, entry: result.boundaries.entry.id, exit: result.boundaries.exit.id };
    }

    const chapter2 = scene("Chapter 2", 20, 21);
    const chapter3 = scene("Chapter 3", 30, 31);
    const chapter4 = scene("UNSAFE_SCENE_TITLE", 40, 41);
    const chapter8 = scene("Chapter 8", 80, 81);
    const chapter9 = scene("Chapter 9", 90, 91);
    const chapter10 = scene("Chapter 10", 100, 101);
    const flashback = scene("Chapter 12", 5, 6);
    const book2 = manuscript.createBook({ projectId, title: "Book Two" });
    const secondChapter = manuscript.createChapter({ bookId: book2.book.id, title: "Book Two Chapter 1" });
    const sequel = scene("Sequel", 120, 121, secondChapter.chapter.id);
    const mara = manuscript.createEntity({ projectId, kind: "character", authorLabel: "UNSAFE_MARA_LABEL", authorNotes: "UNSAFE_AUTHOR_NOTES" }).entity.id;
    const elias = manuscript.createEntity({ projectId, kind: "character", authorLabel: "UNSAFE_ELIAS_LABEL" }).entity.id;
    const king = manuscript.createEntity({ projectId, kind: "character", authorLabel: "King" }).entity.id;
    const seal = manuscript.createEntity({ projectId, kind: "item", authorLabel: "Seal" }).entity.id;
    const start = created.project.projectStartBoundaryId;

    const world = (from: number, to: number | null = null, revealBoundaryId = start) => ({
      temporalMode: "world", worldFromId: point(from), worldToId: to === null ? null : point(to), revealBoundaryId,
      audience: "public",
    });
    const injury = (value: string, from: number, to: number | null, reveal = start) => ({
      ...world(from, to, reveal), kind: "state", predicate: "hand_injury", subjectEntityId: mara, value: { value },
    });
    const trust = (value: string, from: number, to: number | null, reveal: string) => ({
      ...world(from, to, reveal), kind: "relationship", predicate: "trust_level",
      subjectEntityId: mara, objectEntityId: elias, value: { value },
    });
    const owns = (subjectEntityId: string, from: number, to: number | null, audience: string, reveal = start) => ({
      ...world(from, to, reveal), kind: "relationship", predicate: "owns", subjectEntityId, objectEntityId: seal,
      value: {}, audience,
    });
    const event = (title: string, from: number, to: number, reveal: string, audience = "public") => ({
      ...world(from, to, reveal), kind: "event", audience, value: { title, description: title },
      participants: [{ entityId: elias, role: "UNSAFE_PARTICIPANT_ROLE" }],
    });
    const claim = (claimText: string, truth: string) => ({
      kind: "proposition", temporalMode: "atemporal", revealBoundaryId: chapter4.entry, audience: "restricted",
      value: { claim: claimText, truth },
    });
    const knowledge = (predicate: string, target: string, from: number, to: number | null, reveal: string, subjectEntityId = mara) => ({
      ...world(from, to, reveal), kind: "knowledge", subjectEntityId, predicate, targetVersion: { operationId: target },
      audience: "restricted", value: { note: "UNSAFE_KNOWLEDGE_NOTE" },
    });

    const operations = Object.entries({
      innocent: claim("Elias waited at the eastern gate.", "false"),
      possible: claim("A second seal may exist.", "unknown"),
      trueClaim: claim("The eastern gate was open.", "true"),
      knownTheft: knowledge("knows", "theft", 81, 121, chapter8.exit),
      reportedBelief: knowledge("believes", "innocent", 40, null, chapter4.entry),
      falseGrant: knowledge("knows", "innocent", 40, null, chapter4.entry),
      suspicion: knowledge("suspects", "possible", 40, null, chapter4.entry, elias),
      disbelief: knowledge("disbelieves", "possible", 40, null, chapter4.entry),
      knownTruth: knowledge("knows", "trueClaim", 40, null, chapter4.entry),
      authorGrant: knowledge("knows", "authorEvent", 81, null, chapter8.exit),
      healthy: injury("NONE", 0, 101),
      injured: injury("DAMAGED", 101, null, chapter10.exit),
      high: trust("HIGH", 21, 81, chapter2.exit),
      low: trust("LOW", 81, null, chapter8.exit),
      theft: event(theftText, 31, 32, chapter3.exit, "restricted"),
      childhood: event(childhoodText, 5, 6, flashback.exit),
      authorEvent: event(authorOnlyText, 30, 31, chapter3.exit, "author"),
      formerOwner: owns(king, 0, 31, "public"),
      actualOwner: owns(elias, 31, null, "restricted", chapter3.exit),
      name: { kind: "name", temporalMode: "atemporal", revealBoundaryId: start, audience: "public",
        subjectEntityId: mara, predicate: "display_name", value: { text: "Mara" } },
      hiddenAlias: { kind: "name", temporalMode: "atemporal", revealBoundaryId: chapter10.exit, audience: "restricted",
        subjectEntityId: elias, predicate: "alias", value: { text: "HIDDEN_ALIAS_SENTINEL" } },
    }).map(([operationId, fact]) => ({ op: "create", operationId, fact }));
    const committed = canon.commit({ projectId, expectedContextEpoch: manuscript.getProjectTree(projectId).contextEpoch,
      idempotencyKey: "fixture", operations });
    const ids = new Map(committed.heads.map((head) => [head.operationId, head]));
    return { created, projectId, mara, elias, seal, start, injury, world, chapter4, chapter8, chapter9, chapter10, flashback, sequel, point, ids };
  }

  beforeEach(async () => {
    dataDir = mkdtempSync(join(tmpdir(), "novel-studio-state-"));
    await initializeDatabase(dataDir, migrationsDir);
    conn = openDatabaseConnection(dataDir);
    manuscript = createManuscriptService(conn.sqlite);
    canon = createCanonService(conn.sqlite);
    state = createSceneStateService(conn.sqlite);
    fixture = buildFixture();
  });

  afterEach(() => {
    conn?.close();
    rmSync(dataDir, { recursive: true, force: true });
  });

  function read(sceneId: string, boundary: "entry" | "exit" = "entry", povEntityId = fixture.mara) {
    return state.resolve({ sceneId, boundary, mode: "strict_pov", povEntityId });
  }

  function canonId(name: string) { return fixture.ids.get(name)!.versionId; }

  function commit(key: string, ...operations: unknown[]) {
    return canon.commit({ projectId: fixture.projectId, expectedContextEpoch: manuscript.getProjectTree(fixture.projectId).contextEpoch,
      idempotencyKey: key, operations });
  }

  it("keeps Chapter 4 safe, grants discovery only at Chapter 8 exit, and retains ended events as history", () => {
    const chapter4 = read(fixture.chapter4.id);
    expect(chapter4.facts).toEqual(expect.arrayContaining([
      expect.objectContaining({ sourceVersionId: canonId("healthy"), value: { value: "NONE" } }),
      expect.objectContaining({ sourceVersionId: canonId("high"), value: { value: "HIGH" } }),
    ]));
    const before = JSON.stringify(chapter4);
    for (const withheld of [
      theftText, childhoodText, "DAMAGED", "UNSAFE_", "HIDDEN_ALIAS_SENTINEL", fixture.mara, fixture.elias,
      canonId("actualOwner"), canonId("formerOwner"), canonId("theft"),
    ]) expect(before).not.toContain(withheld);

    const reader = state.resolve({ sceneId: fixture.chapter4.id, mode: "reader_safe" });
    expect(reader.facts.find(({ sourceVersionId }) => sourceVersionId === canonId("theft"))?.value.title).toBe(theftText);
    expect(reader.facts.some(({ sourceVersionId }) => sourceVersionId === canonId("actualOwner"))).toBe(true);
    expect(reader.knowledge).toEqual([]);

    expect(JSON.stringify(read(fixture.chapter8.id))).not.toContain(theftText);
    const discovery = read(fixture.chapter8.id, "exit");
    expect(discovery.facts.find(({ sourceVersionId }) => sourceVersionId === canonId("low"))?.value).toEqual({ value: "LOW" });
    expect(discovery.knowledge.find(({ sourceVersionId }) => sourceVersionId === canonId("knownTheft")))
      .toMatchObject({ stance: "knows", target: { value: { title: theftText } } });
    expect(JSON.stringify(discovery)).not.toContain(authorOnlyText);
    expect(JSON.stringify(read(fixture.chapter9.id))).toContain(theftText);
    expect(JSON.stringify(read(fixture.chapter9.id, "entry", fixture.elias))).not.toContain(theftText);
    expect(JSON.stringify(read(fixture.sequel.id, "exit"))).not.toContain(theftText);
  });

  it("resolves half-open injury at Chapter 10 and earlier world time in a late flashback", () => {
    const injury = (sceneId: string, boundary: "entry" | "exit") =>
      read(sceneId, boundary).facts.find((fact) => fact.predicate === "hand_injury");
    expect(injury(fixture.chapter10.id, "entry")?.value).toEqual({ value: "NONE" });
    expect(injury(fixture.chapter10.id, "exit")?.value).toEqual({ value: "DAMAGED" });
    const lateEntry = read(fixture.flashback.id);
    expect(injury(fixture.flashback.id, "exit")?.value).toEqual({ value: "NONE" });
    expect(JSON.stringify(lateEntry)).not.toContain(childhoodText);
    const lateExit = JSON.stringify(read(fixture.flashback.id, "exit"));
    expect(lateExit).toContain(childhoodText);
    expect(lateExit).not.toContain(theftText);
    expect(injury(fixture.sequel.id, "entry")?.value).toEqual({ value: "DAMAGED" });
  });

  it("projects beliefs, suspicions, and disbelief as attributions while withholding truth annotations and false knowledge grants", () => {
    const chapter4 = read(fixture.chapter4.id);
    const belief = chapter4.knowledge.find((record) => record.stance === "believes");
    expect(belief?.target).toEqual({
      sourceVersionId: canonId("innocent"), kind: "proposition", predicate: null, subjectRef: null, objectRef: null,
      value: { claim: "Elias waited at the eastern gate." },
    });
    expect(chapter4.knowledge).toContainEqual(expect.objectContaining({ stance: "disbelieves", target: expect.objectContaining({
      sourceVersionId: canonId("possible"), value: { claim: "A second seal may exist." },
    }) }));
    expect(chapter4.facts.some(({ sourceVersionId }) => sourceVersionId === canonId("innocent"))).toBe(false);
    expect(chapter4.knowledge.some(({ sourceVersionId }) => sourceVersionId === canonId("falseGrant"))).toBe(false);
    expect(chapter4.facts).toContainEqual(expect.objectContaining({ sourceVersionId: canonId("trueClaim"), value: { claim: "The eastern gate was open." } }));
    expect(read(fixture.chapter4.id, "entry", fixture.elias).knowledge.map(({ stance }) => stance)).toEqual(["suspects"]);
    expect(chapter4.knowledge.map(({ stance }) => stance)).not.toContain("suspects");
    expect(JSON.stringify(chapter4)).not.toMatch(/"truth"|UNSAFE_KNOWLEDGE_NOTE/);
  });

  it("returns the same unknown slot for hidden values, stale sources and overlapping candidates without fallback", () => {
    const ownerSlot = { kind: "relationship", predicate: "owns", objectEntityId: fixture.seal };
    const params = { sceneId: fixture.chapter4.id, povEntityId: fixture.mara };
    expect(state.resolve({ ...params, slot: ownerSlot }).slot).toEqual({ status: "unknown" });

    const sceneId = fixture.created.scene.id;
    const revision = manuscript.getScene(sceneId).currentRevision;
    const prose = "Mara's hand is in a sling.";
    const saved = manuscript.saveSceneDocument({ sceneId, baseRevisionId: revision.id, clientMutationId: "stale-source",
      document: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: prose }] }] } });
    const original = fixture.ids.get("injured")!;
    const replacement = commit("source", { op: "append", logicalId: original.logicalId, baseVersionId: original.versionId,
      fact: { ...fixture.injury("STALE_SENTINEL", 101, null, fixture.chapter10.exit), sourceRevisionId: saved.revisionId,
        evidence: [{ sourceRevisionId: saved.revisionId, contentHash: saved.contentHash, startUtf16: 0, endUtf16: prose.length, quote: prose }] } }).heads[0];
    manuscript.restoreSceneRevision({ sceneId, revisionId: revision.id, baseRevisionId: saved.revisionId });
    const other = commit("overlap-stale", { op: "create", fact: fixture.injury("FALLBACK_SENTINEL", 101, null) }).heads[0];
    const focus = { sceneId: fixture.chapter10.id, boundary: "exit", povEntityId: fixture.mara,
      slot: { kind: "state", predicate: "hand_injury", subjectEntityId: fixture.mara } };
    expect(state.resolve(focus).slot).toEqual({ status: "unknown" });
    // Simulate a missed stale flag so the read must independently check the referenced revision.
    conn.sqlite.prepare("UPDATE canon_heads SET freshness='valid' WHERE version_id = ?").run(replacement.versionId);
    const resolved = state.resolve(focus);
    expect(resolved.slot).toEqual({ status: "unknown" });
    expect(JSON.stringify(resolved)).not.toMatch(/STALE_SENTINEL|FALLBACK_SENTINEL/);
    expect(resolved.facts.some((fact) => [replacement.versionId, other.versionId].includes(fact.sourceVersionId))).toBe(false);
  });

  it("blocks unknown chronology, protects project and POV scope, and handles an archived reveal anchor", () => {
    expect(() => read(fixture.created.scene.id)).toThrow(expect.objectContaining({ code: "WORLD_TIME_REQUIRED" }));
    expect(() => state.resolve({ sceneId: fixture.chapter4.id })).toThrow(expect.objectContaining({ code: "POV_REQUIRED" }));
    const foreign = manuscript.createProject({ title: "Foreign" });
    const foreignEntity = manuscript.createEntity({ projectId: foreign.project.id, kind: "character", authorLabel: "Foreign Mara" });
    expect(() => read(fixture.chapter4.id, "entry", foreignEntity.entity.id)).toThrow(expect.objectContaining({ code: "CROSS_PROJECT_REFERENCE" }));
    expect(() => state.resolve({ sceneId: fixture.chapter4.id, projectId: foreign.project.id, mode: "reader_safe" }))
      .toThrow(expect.objectContaining({ code: "CROSS_PROJECT_REFERENCE" }));

    manuscript.archiveScene({ projectId: fixture.projectId, sceneId: fixture.chapter8.id });
    const after = read(fixture.chapter9.id);
    expect(JSON.stringify(after)).not.toContain(theftText);
    expect(after.facts.some((fact) => fact.predicate === "trust_level")).toBe(false);
  });

  it("withholds a singular slot with two live candidates in older data without leaking the conflict to the safe projection", () => {
    // The author API rejects this overlap. Seed it directly to represent an inconsistent older import.
    conn.sqlite.prepare(`
      INSERT INTO canon_versions (id, project_id, logical_id, version_no, kind, subject_entity_id, predicate,
        value_json, temporal_mode, world_from_id, world_to_id, reveal_boundary_id, audience, commit_id)
      SELECT 'LEGACY_HIDDEN_ID', project_id, 'legacy-fact', 1, kind, subject_entity_id, predicate,
        '{"value":"LEGACY_HIDDEN_VALUE"}', temporal_mode, world_from_id, world_to_id, reveal_boundary_id, 'author', commit_id
      FROM canon_versions WHERE id = ?
    `).run(canonId("healthy"));
    conn.sqlite.prepare(`
      INSERT INTO canon_heads (project_id, logical_id, version_id, updated_commit_id)
      SELECT project_id, logical_id, id, commit_id FROM canon_versions WHERE id = 'LEGACY_HIDDEN_ID'
    `).run();
    const result = state.resolve({ sceneId: fixture.chapter4.id, povEntityId: fixture.mara,
      slot: { kind: "state", predicate: "hand_injury", subjectEntityId: fixture.mara } });
    expect(result.slot).toEqual({ status: "unknown" });
    expect(result.facts.some((fact) => fact.predicate === "hand_injury")).toBe(false);
    expect(JSON.stringify(result)).not.toMatch(/LEGACY_HIDDEN|conflict/);
    const inspection = state.inspect({ sceneId: fixture.chapter4.id, povEntityId: fixture.mara,
      slot: { kind: "state", predicate: "hand_injury", subjectEntityId: fixture.mara } });
    expect(inspection.slot).toEqual({ status: "conflict" });
    expect(inspection.withheld).toContainEqual(expect.objectContaining({ versionId: "LEGACY_HIDDEN_ID", reason: "conflict" }));
  });

  it("withholds current-scene evidence at entry and withdraws knowledge when its exact target is replaced", () => {
    const sceneId = fixture.chapter4.id;
    const current = manuscript.getScene(sceneId).currentRevision;
    const prose = "CURRENT_SCENE_PROSE_SENTINEL";
    const saved = manuscript.saveSceneDocument({ sceneId, baseRevisionId: current.id, clientMutationId: "entry-source",
      document: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: prose }] }] } });
    commit("current-source", { op: "create", fact: { kind: "lore", predicate: "UNSAFE_INTERNAL_CATEGORY",
      temporalMode: "atemporal", revealBoundaryId: fixture.start, audience: "public", value: { text: "Source-derived assertion" },
      evidence: [{ sourceRevisionId: saved.revisionId, contentHash: saved.contentHash, startUtf16: 0, endUtf16: prose.length, quote: prose }] } });
    expect(JSON.stringify(read(sceneId))).not.toContain("Source-derived assertion");
    const after = JSON.stringify(read(sceneId, "exit"));
    expect(after).toContain("Source-derived assertion");
    expect(after).not.toMatch(/UNSAFE_INTERNAL_CATEGORY|CURRENT_SCENE_PROSE_SENTINEL/);

    const previous = fixture.ids.get("theft")!;
    commit("replace-theft", { op: "append", logicalId: previous.logicalId, baseVersionId: previous.versionId,
      fact: { ...fixture.world(31, 32, fixture.chapter4.entry), kind: "event", audience: "restricted",
        value: { title: "NEW_THEFT_SENTINEL", description: "Corrected theft" }, participants: [{ entityId: fixture.elias }] } });
    expect(JSON.stringify(read(fixture.chapter9.id))).not.toMatch(/THEFT_SENTINEL|THEFT_SECRET_SENTINEL/);
    expect(JSON.stringify(state.resolve({ sceneId: fixture.chapter9.id, mode: "reader_safe" }))).toContain("NEW_THEFT_SENTINEL");
  });

  it("applies exclusive narrative hide boundaries and keeps hidden-text changes outside the serialized projection", () => {
    const [brief] = commit("brief-reveal", { op: "create", fact: { kind: "lore", predicate: "story_rule",
      temporalMode: "atemporal", revealBoundaryId: fixture.chapter4.entry, hideBoundaryId: fixture.chapter8.exit,
      audience: "public", value: { text: "Visible only between the reader boundaries." } } }).heads;
    expect(read(fixture.chapter8.id).facts.some(({ sourceVersionId }) => sourceVersionId === brief.versionId)).toBe(true);
    expect(read(fixture.chapter8.id, "exit").facts.some(({ sourceVersionId }) => sourceVersionId === brief.versionId)).toBe(false);

    const context = read(fixture.chapter4.id);
    const previous = fixture.ids.get("injured")!;
    commit("change-future", { op: "append", logicalId: previous.logicalId, baseVersionId: previous.versionId,
      fact: fixture.injury("DIFFERENT_FUTURE_SECRET", 101, null, fixture.chapter10.exit) });
    const updated = read(fixture.chapter4.id);
    expect(updated.contextEpoch).toBe(context.contextEpoch + 1);
    expect(updated.facts).toEqual(context.facts);
    expect(updated.knowledge).toEqual(context.knowledge);
  });

  it("keeps pending and rejected proposals outside canon and both inspection responses", () => {
    const sceneId = fixture.chapter4.id;
    const { currentRevision, contextEpoch } = manuscript.getScene(sceneId);
    const context = read(sceneId);
    const author = state.inspect({ sceneId, povEntityId: fixture.mara });
    const heads = conn.sqlite.prepare("SELECT COUNT(*) FROM canon_heads WHERE project_id = ?").pluck();
    const count = heads.get(fixture.projectId);

    conn.sqlite.prepare(`
      INSERT INTO extraction_runs (id, project_id, source_revision_id, source_hash, context_epoch,
        provider_id, model_id, schema_version, prompt_version, idempotency_key, status)
      VALUES ('synthetic-proposals', ?, ?, ?, ?, 'fixture', 'fixture', '1', '1', 'synthetic-proposals', 'completed')
    `).run(fixture.projectId, currentRevision.id, currentRevision.contentHash, contextEpoch);
    const insert = conn.sqlite.prepare(`
      INSERT INTO extraction_items (id, project_id, run_id, proposal_key, kind, payload_json, status)
      VALUES (?, ?, 'synthetic-proposals', ?, 'state', ?, ?)
    `);
    for (const status of ["pending", "rejected"]) {
      insert.run(status, fixture.projectId, status, JSON.stringify({ subject: fixture.mara, value: `PROPOSAL_ONLY_${status}` }), status);
    }

    expect(heads.get(fixture.projectId)).toBe(count);
    expect(read(sceneId)).toEqual(context);
    expect(state.inspect({ sceneId, povEntityId: fixture.mara })).toEqual(author);
  });
});
