import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { initializeDatabase } from "../src/db/migrations.ts";
import { openDatabaseConnection, type DatabaseConnection } from "../src/db/connection.ts";
import { createManuscriptService } from "../src/services/manuscript-service.ts";
import { createExtractionService } from "../src/services/extraction-service.ts";
import { safeContextId } from "../src/domain/ids.ts";

const migrations = fileURLToPath(new URL("../migrations/", import.meta.url));
describe("P4.1 extraction jobs", () => {
  let dir: string, db: DatabaseConnection, projectId: string, sceneId: string, chapterId: string, revision: string, prose: string, start: string;
  let manuscript: ReturnType<typeof createManuscriptService>, extraction: ReturnType<typeof createExtractionService>;
  const epoch = () => manuscript.getProjectTree(projectId).contextEpoch;
  function create(overrides: Record<string, unknown> = {}) {
    return extraction.create({ projectId, sceneIds: [sceneId], expectedRevisionIds: { [sceneId]: revision }, expectedContextEpoch: epoch(), idempotencyKey: "job", chunkSize: 128, ...overrides });
  }
  function item(id: string, run: ReturnType<typeof create>["runs"][number], overrides: Record<string, unknown> = {}) {
    return { proposal_id: id, kind: "lore", evidence: [{ revision_id: revision, sha256: run.sourceHash, start_utf16: 0, end_utf16: 3, quote: prose.slice(0, 3) }], certainty: "explicit", reason: "", depends_on: [],
      effective: { source_boundary: "entry", temporal_mode: "atemporal", world_from_id: null, world_to_id: null, reveal_boundary_id: start, hide_boundary_id: null }, audience: "restricted", payload: { subject: null, claim: "A signal" }, ...overrides };
  }
  function output(run: ReturnType<typeof create>["runs"][number], indices: number[], items: unknown[] = []) {
    return { output: { schema_version: 1, source: { scene_id: sceneId, revision_id: revision, sha256: run.sourceHash }, coverage: indices.map((i) => ({ start_utf16: run.chunks[i].start_utf16, end_utf16: run.chunks[i].end_utf16 })), items } };
  }
  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "novel-extraction-")); await initializeDatabase(dir, migrations); db = openDatabaseConnection(dir);
    manuscript = createManuscriptService(db.sqlite); extraction = createExtractionService(db.sqlite);
    const created = manuscript.createProject({ title: "Synthetic" }); projectId = created.project.id; sceneId = created.scene.id; chapterId = created.chapter.id; start = created.project.projectStartBoundaryId!;
    const point = manuscript.createWorldTimePoint({ projectId, ordinal: 1, label: "Start" }).worldTimePoint.id;
    manuscript.updateSceneMetadata({ sceneId, expectedContextEpoch: epoch(), worldEntryId: point, worldExitId: point });
    prose = `A😀 ${"x".repeat(280)}`;
    revision = manuscript.saveSceneDocument({ projectId, sceneId, baseRevisionId: created.initialRevision.id, clientMutationId: "seed", document: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: prose }] }] } }).revisionId;
  });
  afterEach(() => { db?.close(); rmSync(dir, { recursive: true, force: true }); });
  it("pins source and UTF-16 chunks, tracks partial coverage and persists pending without canon or prose changes", () => {
    const created = create(); const run = created.runs[0];
    expect(create()).toEqual(created);
    expect(() => create({ chunkSize: 256 })).toThrowError(expect.objectContaining({ code: "IDEMPOTENCY_CONFLICT" }));
    expect(run.chunks).toHaveLength(3);
    db.close(); db = openDatabaseConnection(dir); manuscript = createManuscriptService(db.sqlite); extraction = createExtractionService(db.sqlite);
    expect(extraction.list(projectId, sceneId)).toEqual([expect.objectContaining({ id: run.runId })]);
    const prepared = extraction.prepareChunk(run.runId, { chunkIndex: 0, mode: "reader_safe" });
    expect(JSON.stringify(prepared.messages)).toContain("A😀");
    expect(JSON.stringify(prepared.messages)).toContain("untrusted data");
    const partial = extraction.importResult(run.runId, output(run, [0], [item("p1", run)]));
    expect(partial.complete).toBe(false);
    expect(extraction.listItems(run.runId)[0]).toMatchObject({ status: "needs_resolution", reviewNote: "Coverage incomplete" });
    expect(extraction.importResult(run.runId, output(run, [1, 2])).complete).toBe(true);
    expect(extraction.listItems(run.runId)[0]).toMatchObject({ status: "pending", proposalId: "p1" });
    expect(db.sqlite.prepare("SELECT count(*) AS n FROM canon_heads").get()).toEqual({ n: 0 });
    expect(manuscript.getScene(sceneId).currentRevision).toMatchObject({ id: revision, proseText: prose });
  });
  it("rejects malformed shape, mismatched evidence, duplicated ids, cycles and coverage replay atomically", () => {
    const run = create().runs[0];
    expect(() => extraction.importResult(run.runId, { output: { items: [] } })).toThrow();
    const wrongSource = output(run, [0]); wrongSource.output.source.sha256 = "0".repeat(64);
    expect(() => extraction.importResult(run.runId, wrongSource)).toThrow();
    expect(() => extraction.importResult(run.runId, output(run, [0], [item("bad", run, { evidence: [{ revision_id: revision, sha256: run.sourceHash, start_utf16: 1, end_utf16: 3, quote: "wrong" }] })]))).toThrowError(expect.objectContaining({ code: "INVALID_EVIDENCE" }));
    expect(() => extraction.importResult(run.runId, output(run, [0], [item("split", run, { evidence: [{ revision_id: revision, sha256: run.sourceHash, start_utf16: 1, end_utf16: 2, quote: prose.slice(1, 2) }] })]))).toThrowError(expect.objectContaining({ code: "INVALID_EVIDENCE" }));
    expect(() => extraction.importResult(run.runId, output(run, [0], [item("p", run), item("p", run)]))).toThrow();
    expect(() => extraction.importResult(run.runId, output(run, [0], [item("a", run, { depends_on: ["b"] }), item("b", run, { payload: { subject: null, claim: "Other" }, depends_on: ["a"] })]))).toThrow();
    expect(extraction.listItems(run.runId)).toEqual([]);
    extraction.importResult(run.runId, output(run, [0]));
    expect(() => extraction.importResult(run.runId, output(run, [0]))).toThrow();
    expect(extraction.get(run.runId).status).toBe("awaiting_import");
  });
  it("rolls back all proposals and coverage if a later insertion fails", () => {
    const run = create().runs[0];
    db.sqlite.exec("CREATE TEMP TRIGGER fail_extraction BEFORE INSERT ON extraction_items WHEN NEW.proposal_key = 'fail' BEGIN SELECT RAISE(ABORT, 'injected'); END");
    const first = item("first", run);
    const second = item("fail", run, { payload: { subject: null, claim: "Another signal" } });
    expect(() => extraction.importResult(run.runId, output(run, [0], [first, second]))).toThrow();
    expect(extraction.listItems(run.runId)).toEqual([]);
    expect(extraction.get(run.runId).coverage!.chunks.every((chunk) => !chunk.done)).toBe(true);
    expect(db.sqlite.prepare("SELECT count(*) AS n FROM canon_heads").get()).toEqual({ n: 0 });
  });
  it("tracks unresolved entities and missing dependencies without approving a proposal", () => {
    const run = create().runs[0];
    const unresolved = item("unresolved", run, { payload: { subject: { entity_id: null, unresolved_name: "Someone" }, claim: "A secret" }, depends_on: ["missing"] });
    extraction.importResult(run.runId, output(run, [0, 1, 2], [unresolved]));
    expect(extraction.listItems(run.runId)[0]).toMatchObject({ status: "needs_resolution", reviewNote: expect.stringContaining("Unresolved entity") });
  });
  it("maps model-safe entity references back to the owned entity without exposing its author label", () => {
    const entity = manuscript.createEntity({ projectId, kind: "character", authorLabel: "SECRET_AUTHOR_LABEL" }).entity.id;
    const run = create().runs[0];
    const proposal = item("known", run, { payload: { subject: { entity_id: safeContextId(projectId, entity, "entity"), unresolved_name: null }, claim: "The traveler waits" } });
    const prepared = extraction.prepareChunk(run.runId, { chunkIndex: 0, mode: "reader_safe" });
    expect(JSON.stringify(prepared)).not.toContain("SECRET_AUTHOR_LABEL");
    extraction.importResult(run.runId, output(run, [0, 1, 2], [proposal]));
    expect(extraction.listItems(run.runId)[0]).toMatchObject({ status: "pending", payload: { payload: { subject: { entity_id: entity } } } });
  });
  it("keeps imported revision labels out of model-facing requests and restores exact stored evidence ids", () => {
    const parent = manuscript.getScene(sceneId).currentRevision;
    db.sqlite.prepare(`INSERT INTO scene_revisions (id, project_id, scene_id, parent_revision_id, document_json, prose_text, content_hash, word_count, reason)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'import')`).run("SECRET_RAW_REVISION", projectId, sceneId, revision, JSON.stringify(parent.document), parent.proseText, parent.contentHash, parent.wordCount);
    db.sqlite.prepare("UPDATE scenes SET current_revision_id = ? WHERE id = ?").run("SECRET_RAW_REVISION", sceneId);
    revision = "SECRET_RAW_REVISION";
    const run = create().runs[0];
    const prepared = extraction.prepareChunk(run.runId, { chunkIndex: 0, mode: "reader_safe" });
    expect(JSON.stringify(prepared)).not.toContain("SECRET_RAW_REVISION");
    const candidate = item("safe", run, { evidence: [{ revision_id: prepared.source.revision_id, sha256: run.sourceHash, start_utf16: 0, end_utf16: 3, quote: prose.slice(0, 3) }] });
    const body = output(run, [0, 1, 2], [candidate]);
    body.output.source.revision_id = prepared.source.revision_id;
    extraction.importResult(run.runId, body);
    expect(extraction.listItems(run.runId)[0]).toMatchObject({ status: "pending", payload: { evidence: [{ revision_id: "SECRET_RAW_REVISION" }] } });
  });
  it("deduplicates an overlapping observation and preserves dependency aliases", () => {
    const run = create().runs[0];
    const evidence = [{ revision_id: revision, sha256: run.sourceHash, start_utf16: 100, end_utf16: 101, quote: prose.slice(100, 101) }];
    extraction.importResult(run.runId, output(run, [0], [item("first", run, { evidence })]));
    const duplicate = item("duplicate", run, { evidence });
    const dependent = item("dependent", run, { evidence, payload: { subject: null, claim: "A different consequence" }, depends_on: ["duplicate"] });
    const result = extraction.importResult(run.runId, output(run, [1], [duplicate, dependent]));
    expect(result.deduplicated).toEqual([{ proposalId: "duplicate", sameAs: "first" }]);
    extraction.importResult(run.runId, output(run, [2]));
    expect(extraction.listItems(run.runId)).toHaveLength(2);
    expect(extraction.listItems(run.runId).find((i) => i.proposalId === "dependent")).toMatchObject({ status: "pending" });
  });
  it("marks an in-flight job stale if a different context mutation races with import", () => {
    const run = create().runs[0];
    extraction.importResult(run.runId, output(run, [0], [item("p1", run)]));
    manuscript.createWorldTimePoint({ projectId, ordinal: 2, label: "Changed context" });
    expect(() => extraction.importResult(run.runId, output(run, [1]))).toThrowError(expect.objectContaining({ code: "CONTEXT_STALE" }));
    expect(extraction.get(run.runId)).toMatchObject({ status: "stale", current: false });
    expect(extraction.listItems(run.runId)[0]).toMatchObject({ status: "stale" });
  });
  it("marks completed proposals stale after a rewrite and rejects older source results", () => {
    const run = create().runs[0];
    extraction.importResult(run.runId, output(run, [0, 1, 2], [item("p1", run)]));
    manuscript.saveSceneDocument({ projectId, sceneId, baseRevisionId: revision, clientMutationId: "rewrite", document: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Changed" }] }] } });
    expect(extraction.get(run.runId).status).toBe("stale");
    expect(extraction.listItems(run.runId)[0]).toMatchObject({ status: "stale" });
    expect(() => extraction.importResult(run.runId, output(run, [0]))).toThrowError(expect.objectContaining({ code: "CONTEXT_STALE" }));
  });
  it("pins each chapter scene separately and rejects wrong revisions and foreign references", () => {
    const second = manuscript.createScene({ chapterId, title: "Second" });
    const saved = manuscript.saveSceneDocument({ projectId, sceneId: second.scene.id, baseRevisionId: second.initialRevision.id, clientMutationId: "second", document: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Second text" }] }] } });
    expect(() => extraction.create({ projectId, chapterId, expectedRevisionIds: { [sceneId]: revision, [second.scene.id]: "wrong" }, expectedContextEpoch: epoch(), idempotencyKey: "bad" })).toThrow();
    const jobs = extraction.create({ projectId, chapterId, expectedRevisionIds: { [sceneId]: revision, [second.scene.id]: saved.revisionId }, expectedContextEpoch: epoch(), idempotencyKey: "chapter" });
    expect(jobs.runs.map((r) => r.sourceRevisionId)).toEqual([revision, saved.revisionId]);
    const other = manuscript.createProject({ title: "Other" });
    const foreign = manuscript.createEntity({ projectId: other.project.id, kind: "character", authorLabel: "Outside" }).entity.id;
    const current = extraction.create({ projectId, sceneIds: [sceneId], expectedRevisionIds: { [sceneId]: revision }, expectedContextEpoch: epoch(), idempotencyKey: "foreign", chunkSize: 128 }).runs[0];
    const proposal = item("foreign", current, { payload: { subject: { entity_id: foreign, unresolved_name: null }, claim: "Other" } });
    expect(() => extraction.importResult(current.runId, output(current, [0], [proposal]))).toThrowError(expect.objectContaining({ code: "CROSS_PROJECT_REFERENCE" }));
    expect(extraction.listItems(current.runId)).toEqual([]);
  });
});
