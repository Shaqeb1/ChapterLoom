import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { initializeDatabase } from "../src/db/migrations.ts";
import { openDatabaseConnection, type DatabaseConnection } from "../src/db/connection.ts";
import { createManuscriptService } from "../src/services/manuscript-service.ts";
import { createExtractionService } from "../src/services/extraction-service.ts";
import { createProposalReviewService } from "../src/services/proposal-review-service.ts";
import { createExportService, extractSemanticExportSignature } from "../src/services/export-service.ts";
import { createCanonService } from "../src/services/canon-service.ts";
import Database from "better-sqlite3";
import { createBackupArchive, readBackupArchiveFile } from "../src/services/recovery-service.ts";
import { extractZipArchive } from "../src/domain/zip.ts";

const migrations = fileURLToPath(new URL("../migrations/", import.meta.url));
describe("P4.2 proposal inbox", () => {
  let dir: string, db: DatabaseConnection, projectId: string, sceneId: string, revisionId: string, runId: string, entityId: string;
  let manuscript: ReturnType<typeof createManuscriptService>, review: ReturnType<typeof createProposalReviewService>;
  const epoch = () => manuscript.getProjectTree(projectId).contextEpoch;
  const inspect = () => review.inspect(runId, projectId);
  function command(item: ReturnType<typeof inspect>["items"][number], action: string, key: string, extra: Record<string, unknown> = {}) {
    return { projectId, action, expectedContextEpoch: epoch(), expectedItemStatus: item.storedStatus, expectedReviewToken: item.reviewToken, idempotencyKey: key, ...extra };
  }
  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "novel-review-")); await initializeDatabase(dir, migrations); db = openDatabaseConnection(dir);
    manuscript = createManuscriptService(db.sqlite); review = createProposalReviewService(db.sqlite);
    const created = manuscript.createProject({ title: "Fixture" }); projectId = created.project.id; sceneId = created.scene.id;
    const point = manuscript.createWorldTimePoint({ projectId, ordinal: 1, label: "Start" }).worldTimePoint.id;
    manuscript.updateSceneMetadata({ sceneId, expectedContextEpoch: epoch(), worldEntryId: point, worldExitId: point });
    entityId = manuscript.createEntity({ projectId, kind: "character", authorLabel: "Mara" }).entity.id;
    revisionId = manuscript.saveSceneDocument({ projectId, sceneId, baseRevisionId: created.initialRevision.id, clientMutationId: "source", document: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Mara sees the lantern." }] }] } }).revisionId;
    const extraction = createExtractionService(db.sqlite);
    const run = extraction.create({ projectId, sceneIds: [sceneId], expectedRevisionIds: { [sceneId]: revisionId }, expectedContextEpoch: epoch(), idempotencyKey: "extract" }).runs[0]; runId = run.runId;
    const item = (id: string, claim: string, depends_on: string[] = [], subject: unknown = null) => ({ proposal_id: id, kind: "lore", evidence: [{ revision_id: revisionId, sha256: run.sourceHash, start_utf16: 0, end_utf16: 4, quote: "Mara" }], certainty: "explicit", reason: "", depends_on,
      effective: { source_boundary: "entry", temporal_mode: "atemporal", world_from_id: null, world_to_id: null, reveal_boundary_id: created.project.projectStartBoundaryId, hide_boundary_id: null }, audience: "restricted", payload: { subject, claim } });
    extraction.importResult(runId, { output: { schema_version: 1, source: { scene_id: sceneId, revision_id: revisionId, sha256: run.sourceHash }, coverage: [{ start_utf16: run.chunks[0].start_utf16, end_utf16: run.chunks[0].end_utf16 }], items: [item("base", "The lantern is lit"), item("dependent", "The light can be seen", ["base"]), item("unknown", "Someone is present", [], { entity_id: null, unresolved_name: "Someone" })] } });
  });
  afterEach(() => { db?.close(); rmSync(dir, { recursive: true, force: true }); });
  it("shows dependency groups, tracks edits and rejection history without changing canon", () => {
    const before = inspect(); const base = before.items.find((item) => item.proposalId === "base")!, dependent = before.items.find((item) => item.proposalId === "dependent")!;
    expect(dependent).toMatchObject({ eligibleForGroupReview: true, dependencyGroup: ["base"], approvalAvailable: true });
    expect(review.inspect(runId, projectId, { limit: 1, offset: 1 })).toMatchObject({ total: 3, items: [expect.objectContaining({ proposalId: "dependent" })] });
    expect(() => review.review(base.id, command(base, "approve", "no-approval"))).toThrow();
    const edited = structuredClone(base.payload); edited.payload.claim = "The lantern flickers";
    const request = command(base, "edit", "edit-one", { editedPayload: edited, reviewNote: "Clarified" });
    const result = review.review(base.id, request); expect(review.review(base.id, request)).toEqual(result);
    expect(() => review.review(base.id, { ...request, reviewNote: "different" })).toThrowError(expect.objectContaining({ code: "IDEMPOTENCY_CONFLICT" }));
    const updated = inspect().items.find((item) => item.id === base.id)!;
    expect(updated.payload).toMatchObject({ payload: { claim: "The lantern flickers" } });
    review.review(base.id, command(updated, "reject", "reject-one", { reviewNote: "Not supported" }));
    expect(review.history(base.id, projectId).map((entry) => entry.action)).toEqual(["submitted", "edited", "rejected"]);
    expect(inspect().items.find((item) => item.id === base.id)?.status).toBe("rejected");
    expect(inspect().items.find((item) => item.id === dependent.id)).toMatchObject({ eligibleForGroupReview: false, blockers: expect.arrayContaining(["Dependency base is rejected"]) });
    expect(db.sqlite.prepare("SELECT count(*) AS n FROM canon_heads").get()).toEqual({ n: 0 });
    expect(manuscript.getScene(sceneId).currentRevision.id).toBe(revisionId);
  });
  it("requires valid evidence, owner scope and resolved entities before considering a candidate ready", () => {
    const unknown = inspect().items.find((item) => item.proposalId === "unknown")!;
    expect(unknown).toMatchObject({ eligibleForGroupReview: false, blockers: expect.arrayContaining(["Unresolved entity"]) });
    const bad = structuredClone(unknown.payload) as { evidence: Array<{ quote: string }> }; bad.evidence[0].quote = "wrong";
    expect(() => review.review(unknown.id, command(unknown, "edit", "bad", { editedPayload: bad }))).toThrow();
    const resolved = structuredClone(unknown.payload);
    resolved.payload.subject = { entity_id: entityId, unresolved_name: null };
    review.review(unknown.id, command(unknown, "edit", "resolved", { editedPayload: resolved }));
    expect(inspect().items.find((item) => item.id === unknown.id)).toMatchObject({ status: "pending", eligibleForGroupReview: true });
    expect(review.history(unknown.id, projectId)).toHaveLength(2);
  });
  it("detects an external source edit while open and preserves the proposal for rejection", () => {
    const old = inspect().items[0]; const initialEpoch = epoch();
    manuscript.saveSceneDocument({ projectId, sceneId, baseRevisionId: revisionId, clientMutationId: "newer", document: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "New author prose" }] }] } });
    expect(() => review.review(old.id, { ...command(old, "review", "race"), expectedContextEpoch: initialEpoch })).toThrowError(expect.objectContaining({ code: "CONTEXT_STALE" }));
    const stale = inspect().items.find((item) => item.id === old.id)!;
    expect(stale).toMatchObject({ status: "stale", eligibleForGroupReview: false });
    review.review(stale.id, command(stale, "reject", "reject-stale"));
    expect(review.history(stale.id, projectId).map((entry) => entry.action)).toEqual(["submitted", "rejected"]);
    expect(manuscript.getScene(sceneId).currentRevision.proseText).toBe("New author prose");
  });
  it("rejects stale review tokens and rolls back an edit if history cannot be written", () => {
    const item = inspect().items[0];
    review.review(item.id, command(item, "review", "first-review"));
    expect(() => review.review(item.id, command(item, "review", "second-review"))).toThrowError(expect.objectContaining({ code: "CONFLICT" }));
    const current = inspect().items.find((entry) => entry.id === item.id)!;
    const edited = structuredClone(current.payload); edited.payload.claim = "Uncommitted change";
    db.sqlite.exec("CREATE TEMP TRIGGER fail_review BEFORE INSERT ON extraction_item_history WHEN NEW.action='edited' BEGIN SELECT RAISE(ABORT, 'injected'); END");
    expect(() => review.review(item.id, command(current, "edit", "failing-edit", { editedPayload: edited }))).toThrow();
    expect(inspect().items.find((entry) => entry.id === item.id)?.payload).toEqual(current.payload);
    expect(review.history(item.id, projectId).map((entry) => entry.action)).toEqual(["submitted", "reviewed"]);
    expect(db.sqlite.prepare("SELECT count(*) AS n FROM canon_heads").get()).toEqual({ n: 0 });
  });
  it("does not trust a completed status when an imported coverage manifest has gaps", () => {
    db.sqlite.prepare("UPDATE extraction_runs SET coverage_json=? WHERE id=?").run(JSON.stringify({ version: 1, chunks: [{ start_utf16: 1, end_utf16: 22, done: true }], aliases: {} }), runId);
    expect(inspect().items[0]).toMatchObject({ eligibleForGroupReview: false, blockers: expect.arrayContaining(["Coverage incomplete"]) });
  });
  it("keeps an ambiguous imported reference blocked until an author edits it", () => {
    const item = inspect().items.find((entry) => entry.proposalId === "base")!;
    db.sqlite.prepare("UPDATE extraction_items SET status='needs_resolution', review_note='Ambiguous entity reference' WHERE id=?").run(item.id);
    const ambiguous = inspect().items.find((entry) => entry.id === item.id)!;
    expect(ambiguous).toMatchObject({ eligibleForGroupReview: false, blockers: expect.arrayContaining(["Ambiguous entity reference"]) });
    review.review(item.id, command(ambiguous, "review", "review-ambiguous"));
    expect(inspect().items.find((entry) => entry.id === item.id)).toMatchObject({ status: "needs_resolution", eligibleForGroupReview: false });
  });
  it("rejects cross-project edits and blocks changes that overlap an active canon interval", () => {
    const other = manuscript.createProject({ title: "Other" });
    const foreign = manuscript.createEntity({ projectId: other.project.id, kind: "character", authorLabel: "Other" }).entity.id;
    const unknown = inspect().items.find((item) => item.proposalId === "unknown")!;
    const bad = structuredClone(unknown.payload); bad.payload.subject = { entity_id: foreign, unresolved_name: null };
    expect(() => review.review(unknown.id, command(unknown, "edit", "foreign", { editedPayload: bad }))).toThrowError(expect.objectContaining({ code: "CROSS_PROJECT_REFERENCE" }));
    const currentScene = manuscript.getScene(sceneId);
    const point = currentScene.scene.worldEntryId!;
    createCanonService(db.sqlite).commit({ projectId, expectedContextEpoch: epoch(), idempotencyKey: "canon", operations: [{ op: "create", fact: { kind: "state", predicate: "hand_injury", subjectEntityId: entityId, value: { value: "NONE" }, temporalMode: "world", worldFromId: point, revealBoundaryId: currentScene.boundaries.entry.id, audience: "public" } }] });
    const extraction = createExtractionService(db.sqlite);
    const run = extraction.create({ projectId, sceneIds: [sceneId], expectedRevisionIds: { [sceneId]: revisionId }, expectedContextEpoch: epoch(), idempotencyKey: "state-job" }).runs[0];
    const item = { proposal_id: "injury", kind: "state", evidence: [{ revision_id: revisionId, sha256: run.sourceHash, start_utf16: 0, end_utf16: 4, quote: "Mara" }], certainty: "explicit", reason: "", depends_on: [],
      effective: { source_boundary: "entry", temporal_mode: "world", world_from_id: point, world_to_id: null, reveal_boundary_id: currentScene.boundaries.entry.id, hide_boundary_id: null }, audience: "restricted",
      payload: { entity: { entity_id: entityId, unresolved_name: null }, attribute: "hand_injury", value: "DAMAGED", replaces_version_id: null } };
    extraction.importResult(run.runId, { output: { schema_version: 1, source: { scene_id: sceneId, revision_id: revisionId, sha256: run.sourceHash }, coverage: [{ start_utf16: run.chunks[0].start_utf16, end_utf16: run.chunks[0].end_utf16 }], items: [item] } });
    expect(review.inspect(run.runId, projectId).items[0]).toMatchObject({ eligibleForGroupReview: false, blockers: expect.arrayContaining(["Potential canon interval conflict"]), previousCanon: [expect.objectContaining({ value: { value: "NONE" } })] });
  });
  it("preserves review history in a portable export and import", async () => {
    const item = inspect().items[0]; review.review(item.id, command(item, "review", "reviewed"));
    const exported = createExportService(db.sqlite).exportProjectPortableJson(projectId).payload;
    const otherDir = mkdtempSync(join(tmpdir(), "novel-review-import-")); await initializeDatabase(otherDir, migrations);
    const other = openDatabaseConnection(otherDir);
    try {
      createExportService(other.sqlite).importPortableJson(exported, { migrationsDir: migrations });
      expect(extractSemanticExportSignature(createExportService(other.sqlite).exportProjectPortableJson(projectId).payload)).toEqual(extractSemanticExportSignature(exported));
      expect(createProposalReviewService(other.sqlite).history(item.id, projectId).map((h) => h.action)).toEqual(["submitted", "reviewed"]);
    } finally { other.close(); rmSync(otherDir, { recursive: true, force: true }); }
  });
  it("includes review history in a verified SQLite backup", async () => {
    const item = inspect().items[0]; review.review(item.id, command(item, "review", "backup-review"));
    const { backup } = await createBackupArchive(dir, { migrationsDir: migrations, existingSqlite: db.sqlite });
    const entries = extractZipArchive(readBackupArchiveFile(dir, backup.backupId).buffer);
    const path = join(dir, "inspect-backup.sqlite"); writeFileSync(path, entries.get("novel-studio.sqlite")!);
    const snapshot = new Database(path, { readonly: true });
    try { expect(snapshot.prepare("SELECT action FROM extraction_item_history WHERE item_id=? ORDER BY rowid").pluck().all(item.id)).toEqual(["submitted", "reviewed"]); }
    finally { snapshot.close(); }
  });
});
