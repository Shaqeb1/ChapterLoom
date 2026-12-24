import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openDatabaseConnection, type DatabaseConnection } from "../src/db/connection.ts";
import { initializeDatabase } from "../src/db/migrations.ts";
import { createCanonRepository } from "../src/repositories/canon-repository.ts";
import { createCanonService } from "../src/services/canon-service.ts";
import { createExtractionService } from "../src/services/extraction-service.ts";
import { createManuscriptService, type CreatedProjectResult } from "../src/services/manuscript-service.ts";
import { createProposalReviewService } from "../src/services/proposal-review-service.ts";
import { createSceneStateService } from "../src/services/scene-state-service.ts";
import { createPassageService } from "../src/services/passage-service.ts";

const migrations = fileURLToPath(new URL("../migrations/", import.meta.url));
const prose = "🩹 Mara wraps her hand.";
const doc = (text: string) => ({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] });

describe("P4.3 transactional proposal approval", () => {
  let dir: string;
  let connection: DatabaseConnection;
  let manuscript: ReturnType<typeof createManuscriptService>;
  let approval: ReturnType<typeof createProposalReviewService>;
  let fixture: CreatedProjectResult;
  let change: ReturnType<ReturnType<typeof createManuscriptService>["createScene"]>;
  let flashbackId: string, projectId: string, sourceRevisionId: string, before: string, after: string, characterId: string;
  let previousVersion: string;
  const epoch = () => manuscript.getProjectTree(projectId).contextEpoch;
  const project = () => manuscript.getProjectTree(projectId).project;
  const entity = () => ({ entity_id: characterId, unresolved_name: null });

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "novel-approval-"));
    await initializeDatabase(dir, migrations);
    connection = openDatabaseConnection(dir);
    manuscript = createManuscriptService(connection.sqlite);
    approval = createProposalReviewService(connection.sqlite);
    fixture = manuscript.createProject({ title: "Temporal approval fixture" });
    projectId = fixture.project.id;
    change = manuscript.createScene({ chapterId: fixture.chapter.id, title: "The injury" });
    const flashback = manuscript.createScene({ chapterId: fixture.chapter.id, title: "Earlier memory" });
    flashbackId = flashback.scene.id;
    before = manuscript.createWorldTimePoint({ projectId, ordinal: 10, label: "Before" }).worldTimePoint.id;
    after = manuscript.createWorldTimePoint({ projectId, ordinal: 20, label: "Change" }).worldTimePoint.id;
    characterId = manuscript.createEntity({ projectId, kind: "character", authorLabel: "Mara" }).entity.id;
    for (const [sceneId, entry, exit] of [[fixture.scene.id, before, before], [change.scene.id, before, after], [flashbackId, before, before]]) {
      manuscript.updateSceneMetadata({ sceneId, worldEntryId: entry, worldExitId: exit, expectedContextEpoch: epoch() });
    }
    sourceRevisionId = manuscript.saveSceneDocument({ projectId, sceneId: change.scene.id,
      baseRevisionId: change.initialRevision.id, clientMutationId: "seed-source", document: doc(prose) }).revisionId;
    previousVersion = createCanonService(connection.sqlite).commit({
      projectId, expectedContextEpoch: epoch(), idempotencyKey: "original-state", operations: [{
        op: "create", fact: { kind: "state", predicate: "hand_injury", subjectEntityId: characterId,
          value: { value: "NONE" }, temporalMode: "world", worldFromId: before,
          revealBoundaryId: fixture.boundaries.projectStart.id, audience: "public" },
      }],
    }).heads[0].versionId;
  });

  afterEach(() => {
    connection?.close();
    rmSync(dir, { recursive: true, force: true });
  });

  function effective(world = true) {
    return { source_boundary: "exit", temporal_mode: world ? "world" : "atemporal",
      world_from_id: world ? after : null, world_to_id: null, reveal_boundary_id: change.boundaries.exit.id, hide_boundary_id: null };
  }
  function injury(id = "injury", replacement: string | null = previousVersion) {
    return { proposal_id: id, kind: "state", audience: "public", effective: effective(),
      payload: { entity: entity(), attribute: "hand_injury", value: "DAMAGED", replaces_version_id: replacement } };
  }
  function claim() {
    return { proposal_id: "claim", kind: "proposition", audience: "restricted", effective: effective(false),
      payload: { claim: "Mara thinks the cloth is silk.", truth: "false" } };
  }
  function belief() {
    return { proposal_id: "belief", kind: "knowledge", audience: "restricted", effective: effective(),
      payload: { knower: entity(), stance: "believes", target: { version_id: null, proposal_id: "claim" }, replaces_version_id: null } };
  }
  function summary() {
    return { proposal_id: "summary", kind: "summary", audience: "pov", effective: null, depends_on: ["claim"],
      payload: { text: "Mara wraps her hand.", pov_entity: entity(), covers_through_boundary_id: change.boundaries.exit.id, world_through_id: after } };
  }
  function diagnostic() {
    return { proposal_id: "diagnostic", kind: "contradiction", audience: "author", effective: null,
      payload: { description: "Check the material of the cloth.", related_version_ids: [previousVersion] } };
  }
  function importProposals(items: Record<string, unknown>[]) {
    const service = createExtractionService(connection.sqlite);
    const run = service.create({ projectId, sceneIds: [change.scene.id], expectedRevisionIds: { [change.scene.id]: sourceRevisionId },
      expectedContextEpoch: epoch(), idempotencyKey: "extraction" }).runs[0];
    const prepared = service.prepareChunk(run.runId, { chunkIndex: 0, mode: "reader_safe" });
    service.importResult(run.runId, { output: { schema_version: 1, source: prepared.source, coverage: [prepared.coverage],
      items: items.map(item => ({
        certainty: "explicit", reason: "", depends_on: [],
        evidence: [{ revision_id: prepared.source.revision_id, sha256: run.sourceHash, start_utf16: 0, end_utf16: 2, quote: "🩹" }],
        ...item,
      })) } });
    return run.runId;
  }
  function request(runId: string, ids: string[], idempotencyKey = "approve") {
    const view = approval.inspect(runId, projectId);
    return { projectId, expectedContextEpoch: epoch(), sourceRevisionId: view.sourceRevisionId, sourceHash: view.sourceHash, idempotencyKey,
      items: ids.map(proposalId => ({ proposalId, reviewToken: view.items.find(item => item.proposalId === proposalId)!.reviewToken })) };
  }
  function state(sceneId: string, boundary: "entry" | "exit") {
    const result = createSceneStateService(connection.sqlite).resolve({
      projectId, sceneId, boundary, mode: "reader_safe", slot: { kind: "state", predicate: "hand_injury", subjectEntityId: characterId },
    });
    return result.slot?.status === "resolved" ? result.slot.fact.value.value : undefined;
  }

  it("appends the named preceding interval at the world change and replays the approval exactly once", () => {
    const runId = importProposals([injury()]);
    const view = approval.inspect(runId, projectId);
    expect(view.items[0]).toMatchObject({ approvalAvailable: true, intervalClosure: { versionId: previousVersion, oldEndId: null, newEndId: after } });
    const input = request(runId, ["injury"]);
    const result = approval.approve(runId, input);
    expect(approval.approve(runId, input)).toEqual(result);
    expect(() => approval.approve(runId, { ...input, sourceHash: "0".repeat(64) })).toThrowError(expect.objectContaining({ code: "IDEMPOTENCY_CONFLICT" }));
    expect(result.contextEpoch).toBe(input.expectedContextEpoch + 1);
    const repo = createCanonRepository(connection.sqlite, projectId);
    expect(repo.getVersion(previousVersion)).toMatchObject({ worldToId: null, lifecycle: null });
    expect(repo.listHeadVersions()).toEqual(expect.arrayContaining([
      expect.objectContaining({ versionNo: 2, worldFromId: before, worldToId: after, valueJson: '{"value":"NONE"}' }),
      expect.objectContaining({ versionNo: 1, worldFromId: after, valueJson: '{"value":"DAMAGED"}' }),
    ]));
    expect(repo.listEvidence(result.items[0].versionId!)).toEqual([expect.objectContaining({ sourceRevisionId, startUtf16: 0, endUtf16: 2, quote: "🩹" })]);
    expect(state(fixture.scene.id, "exit")).toBe("NONE");
    expect(state(change.scene.id, "entry")).toBe("NONE");
    expect(state(change.scene.id, "exit")).toBe("DAMAGED");
    expect(state(flashbackId, "exit")).toBe("NONE");
    expect(approval.history(result.items[0].itemId, projectId).map(entry => entry.action)).toEqual(["submitted", "approved"]);
  });

  it("commits forward dependencies, summaries and acknowledgements with one epoch change", () => {
    const runId = importProposals([claim(), belief(), summary(), diagnostic()]);
    const input = request(runId, ["belief", "summary", "diagnostic", "claim"]);
    expect(() => approval.approve(runId, request(runId, ["belief"], "missing"))).toThrowError(expect.objectContaining({ code: "DEPENDENCY_UNRESOLVED" }));
    const result = approval.approve(runId, input);
    expect(approval.approve(runId, { ...input, items: [...input.items].reverse() })).toEqual(result);
    expect(result.contextEpoch).toBe(input.expectedContextEpoch + 1);
    expect(connection.sqlite.prepare("SELECT action FROM canon_commits WHERE project_id=? ORDER BY revision").pluck().all(projectId))
      .toEqual(["create", "approve", "approve_passage", "acknowledge_diagnostic"]);
    const entries = Object.fromEntries(result.items.map(item => [item.proposalId, item]));
    const repo = createCanonRepository(connection.sqlite, projectId);
    expect(repo.getVersion(entries.belief.versionId!)).toMatchObject({ kind: "knowledge", predicate: "believes", targetVersionId: entries.claim.versionId });
    expect(repo.listDependencies(entries.belief.versionId!)).toEqual([entries.claim.versionId]);
    expect(repo.getVersion(entries.claim.versionId!)?.valueJson).toContain('"truth":"false"');
    expect(createSceneStateService(connection.sqlite).resolve({
      projectId, sceneId: change.scene.id, boundary: "exit", mode: "strict_pov", povEntityId: characterId,
    }).knowledge).toEqual([expect.objectContaining({ stance: "believes", target: expect.objectContaining({ value: { claim: "Mara thinks the cloth is silk." } }) })]);
    expect(repo.getVersion(previousVersion)).toMatchObject({ worldToId: null, lifecycle: "active" });
    expect(entries.diagnostic).toMatchObject({ passageId: null, versionId: null });
    expect(createPassageService(connection.sqlite).list(projectId).passages).toEqual([
      expect.objectContaining({ id: entries.summary.passageId, kind: "summary", approval: "approved",
        sourceRevisionId, coversThroughBoundaryId: change.boundaries.exit.id, worldThroughId: after, dependencyIds: [entries.claim.versionId] }),
    ]);
    expect(approval.inspect(runId, projectId).items.every(item => item.status === "approved")).toBe(true);
  });

  it("keeps the original extraction epoch while allowing a later approval using a current approved dependency", () => {
    const aliasedBelief = belief();
    aliasedBelief.payload.target.proposal_id = "claim-copy";
    const runId = importProposals([claim(), { ...claim(), proposal_id: "claim-copy" }, aliasedBelief, diagnostic()]);
    const originalEpoch = epoch();
    const target = approval.approve(runId, request(runId, ["claim"], "claim")).items[0].versionId;
    expect(approval.inspect(runId, projectId)).toMatchObject({ current: true, items: expect.arrayContaining([
      expect.objectContaining({ proposalId: "belief", dependencyGroup: [], approvalAvailable: true }),
    ]) });
    const result = approval.approve(runId, request(runId, ["belief"], "belief"));
    expect(createCanonRepository(connection.sqlite, projectId).getVersion(result.items[0].versionId!)?.targetVersionId).toBe(target);
    expect(connection.sqlite.prepare("SELECT context_epoch FROM extraction_runs WHERE id=?").pluck().get(runId)).toBe(originalEpoch);
    manuscript.createWorldTimePoint({ projectId, ordinal: 30, label: "Intervening change" });
    expect(() => approval.approve(runId, request(runId, ["diagnostic"], "diagnostic"))).toThrowError(expect.objectContaining({ code: "CONTEXT_STALE" }));
  });

  it("records standalone summary and diagnostic decisions without adding canon versions", () => {
    const runId = importProposals([{ ...summary(), depends_on: [] }, diagnostic()]);
    const input = request(runId, ["summary", "diagnostic"]);
    const result = approval.approve(runId, input);
    expect(result.contextEpoch).toBe(input.expectedContextEpoch + 1);
    expect(connection.sqlite.prepare("SELECT action FROM canon_commits WHERE revision > 1 ORDER BY revision").pluck().all())
      .toEqual(["approve_passage", "acknowledge_diagnostic"]);
    expect(connection.sqlite.prepare("SELECT count(*) FROM canon_versions").pluck().get()).toBe(1);
    expect(result.items).toEqual([expect.objectContaining({ passageId: expect.any(String) }), expect.objectContaining({ versionId: null, passageId: null })]);
  });

  it("closes a knowledge interval without changing its exact proposition target", () => {
    const commit = createCanonService(connection.sqlite).commit({
      projectId, expectedContextEpoch: epoch(), idempotencyKey: "original-belief", operations: [
        { op: "create", operationId: "silk", fact: { kind: "proposition", value: { claim: "The cloth is silk.", truth: "false" },
          temporalMode: "atemporal", revealBoundaryId: fixture.boundaries.projectStart.id, audience: "restricted" } },
        { op: "create", fact: { kind: "knowledge", predicate: "believes", subjectEntityId: characterId,
          targetVersion: { operationId: "silk" }, value: {}, temporalMode: "world", worldFromId: before,
          revealBoundaryId: fixture.boundaries.projectStart.id, audience: "restricted" } },
      ],
    });
    const [target, original] = commit.heads;
    const updated = belief();
    const runId = importProposals([{ ...updated, payload: {
      ...updated.payload, stance: "disbelieves", target: { proposal_id: null, version_id: target.versionId },
      replaces_version_id: original.versionId,
    } }]);
    const result = approval.approve(runId, request(runId, ["belief"]));
    const repo = createCanonRepository(connection.sqlite, projectId);
    expect(repo.getHead(target.logicalId)?.versionId).toBe(target.versionId);
    expect(repo.getVersion(target.versionId)?.valueJson).toBe('{"claim":"The cloth is silk.","truth":"false"}');
    expect(repo.getHead(original.logicalId)).toMatchObject({ versionNo: 2 });
    expect(repo.getVersion(repo.getHead(original.logicalId)!.versionId)).toMatchObject({
      worldToId: after, predicate: "believes", targetVersionId: target.versionId,
    });
    expect(repo.getVersion(result.items[0].versionId!)).toMatchObject({
      worldFromId: after, predicate: "disbelieves", targetVersionId: target.versionId,
    });
  });

  it("rolls back versions, review history, passages, FTS and epoch when a late grouped write fails", () => {
    const runId = importProposals([claim(), belief(), summary(), diagnostic()]);
    const input = request(runId, ["claim", "summary", "belief", "diagnostic"]);
    const start = project();
    connection.sqlite.exec(`CREATE TEMP TRIGGER fail_approval_history BEFORE INSERT ON extraction_item_history
      WHEN NEW.action='approved' AND json_extract(NEW.payload_json, '$.kind')='contradiction'
      BEGIN SELECT RAISE(ABORT, 'injected approval failure'); END`);
    expect(() => approval.approve(runId, input)).toThrow("injected approval failure");
    expect(project()).toEqual(start);
    for (const table of ["context_passages", "context_passages_fts", "passage_dependencies"]) {
      expect(connection.sqlite.prepare(`SELECT count(*) FROM ${table}`).pluck().get()).toBe(0);
    }
    expect(connection.sqlite.prepare("SELECT count(*) FROM canon_versions").pluck().get()).toBe(1);
    expect(approval.inspect(runId, projectId).items.every(item => item.status === "pending" && approval.history(item.id, projectId).length === 1)).toBe(true);
    connection.sqlite.exec("DROP TRIGGER fail_approval_history");
    expect(approval.approve(runId, input).items).toHaveLength(4);
  });

  it("blocks changed review tokens, forged evidence, an overlapping interval and a newer source", () => {
    const runId = importProposals([injury("overlap", null), claim(), diagnostic()]);
    expect(() => approval.approve(runId, request(runId, ["overlap"], "overlap"))).toThrowError(expect.objectContaining({ code: "CANON_INTERVAL_CONFLICT" }));
    const view = approval.inspect(runId, projectId);
    const item = view.items.find(row => row.proposalId === "claim")!;
    const input = request(runId, ["claim"], "source-race");
    expect(() => approval.approve(runId, { ...input, sourceHash: "a".repeat(64) })).toThrowError(expect.objectContaining({ code: "SOURCE_REVISION_STALE" }));
    const foreign = manuscript.createProject({ title: "Foreign project" });
    expect(() => approval.approve(runId, { ...input, projectId: foreign.project.id })).toThrowError(expect.objectContaining({ code: "CROSS_PROJECT_REFERENCE" }));
    connection.sqlite.prepare("UPDATE extraction_items SET payload_json=json_set(payload_json, '$.evidence[0].quote', 'XX') WHERE id=?").run(item.id);
    expect(() => approval.approve(runId, input)).toThrowError(expect.objectContaining({ code: "CONFLICT" }));
    expect(() => approval.approve(runId, request(runId, ["claim"], "evidence"))).toThrowError(expect.objectContaining({ code: "INVALID_EVIDENCE" }));
    const diagnosticInput = request(runId, ["diagnostic"], "old-source");
    manuscript.saveSceneDocument({ projectId, sceneId: change.scene.id, baseRevisionId: sourceRevisionId, clientMutationId: "racing-save", document: doc("Changed.") });
    expect(() => approval.approve(runId, diagnosticInput)).toThrowError(expect.objectContaining({ code: "SOURCE_REVISION_STALE" }));
    expect(connection.sqlite.prepare("SELECT count(*) FROM canon_versions").pluck().get()).toBe(1);
  });
});
