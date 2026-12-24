import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openDatabaseConnection, type DatabaseConnection } from "../src/db/connection.ts";
import { initializeDatabase } from "../src/db/migrations.ts";
import { createCanonRepository } from "../src/repositories/canon-repository.ts";
import { createCanonService } from "../src/services/canon-service.ts";
import { createContextCompilerService } from "../src/services/context-compiler-service.ts";
import { createContinuityService } from "../src/services/continuity-service.ts";
import { createExtractionService } from "../src/services/extraction-service.ts";
import { createManuscriptService } from "../src/services/manuscript-service.ts";
import { createPassageService } from "../src/services/passage-service.ts";

const migrations = fileURLToPath(new URL("../migrations/", import.meta.url));
const doc = (text: string) => ({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] });
const quote = "🔔 The bell signaled the crossing.";
const claimText = "The bell signals the crossing.";
const summaryText = "The crossing starts at the signal.";

describe("P4.4 continuity review", () => {
  let dir: string;
  let db: DatabaseConnection;
  let manuscript: ReturnType<typeof createManuscriptService>;
  let canon: ReturnType<typeof createCanonService>;
  let continuity: ReturnType<typeof createContinuityService>;
  let passages: ReturnType<typeof createPassageService>;
  let projectId: string, sourceSceneId: string, laterSceneId: string, pointId: string, characterId: string, revealId: string;
  const epoch = () => manuscript.getProjectTree(projectId).contextEpoch;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "novel-studio-continuity-"));
    await initializeDatabase(dir, migrations);
    db = openDatabaseConnection(dir);
    manuscript = createManuscriptService(db.sqlite);
    canon = createCanonService(db.sqlite);
    continuity = createContinuityService(db.sqlite);
    passages = createPassageService(db.sqlite);
    const project = manuscript.createProject({ title: "Continuity fixture" });
    projectId = project.project.id;
    sourceSceneId = project.scene.id;
    revealId = project.boundaries.exit.id;
    laterSceneId = manuscript.createScene({ chapterId: project.chapter.id, title: "Later" }).scene.id;
    pointId = manuscript.createWorldTimePoint({ projectId, ordinal: 1, label: "Crossing" }).worldTimePoint.id;
    characterId = manuscript.createEntity({ projectId, kind: "character", authorLabel: "Mara" }).entity.id;
    for (const sceneId of [sourceSceneId, laterSceneId]) manuscript.updateSceneMetadata({
      sceneId, expectedContextEpoch: epoch(), worldEntryId: pointId, worldExitId: pointId,
    });
  });

  afterEach(() => {
    db?.close();
    rmSync(dir, { recursive: true, force: true });
  });

  function save(text: string) {
    const baseRevisionId = manuscript.getScene(sourceSceneId).currentRevision.id;
    return manuscript.saveSceneDocument({ sceneId: sourceSceneId, projectId, baseRevisionId,
      clientMutationId: `save-${baseRevisionId}`, document: doc(text) });
  }

  function evidence(revision: { revisionId: string; contentHash: string }, text = quote) {
    return { sourceRevisionId: revision.revisionId, contentHash: revision.contentHash, startUtf16: 0, endUtf16: text.length, quote: text };
  }

  function proposition(truth = "true") {
    return { kind: "proposition", value: { claim: claimText, truth }, audience: "public",
      temporalMode: "atemporal", revealBoundaryId: revealId };
  }

  function compile() {
    return JSON.stringify(createContextCompilerService(db.sqlite).compileSceneContext({
      projectId, sceneId: laterSceneId, boundary: "entry", mode: "strict_pov", povEntityId: characterId,
      task: "draft", userInstruction: "Continue after the signal.", expectedContextEpoch: epoch(),
    }));
  }

  it("queues stale evidence, summaries and knowledge and repairs each explicitly against current revisions", () => {
    const original = save(quote);
    const [claim, knowledge] = canon.commit({
      projectId, idempotencyKey: "initial-canon", expectedContextEpoch: epoch(),
      operations: [
        { op: "create", operationId: "claim", fact: {
          ...proposition(), sourceRevisionId: original.revisionId, evidence: [evidence(original)],
        } },
        { op: "create", fact: { kind: "knowledge", predicate: "knows", subjectEntityId: characterId,
          targetVersion: { operationId: "claim" }, temporalMode: "world", worldFromId: pointId,
          audience: "restricted", value: {}, revealBoundaryId: revealId,
        } },
      ],
    }).heads;
    const draft = passages.draft({ projectId, expectedContextEpoch: epoch(), idempotencyKey: "summary-draft",
      sourceRevisionId: original.revisionId, kind: "summary", text: summaryText,
      audience: "pov", povEntityId: characterId, dependencyIds: [claim.versionId, knowledge.versionId],
    });
    const summary = passages.review(draft.passageId, { projectId, action: "approve", expectedContextEpoch: epoch(), idempotencyKey: "approve-summary" });
    expect(compile()).toContain(summaryText);
    expect(continuity.inspect(projectId).total).toBe(0);

    const rewrite = save("The crossing is still closed.");
    const stale = continuity.inspect(projectId).entries;
    expect(stale).toHaveLength(3);
    expect(stale).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "canon", item: expect.objectContaining({ versionId: claim.versionId }),
        sources: [expect.objectContaining({ revisionId: original.revisionId, currentRevisionId: rewrite.revisionId })],
        reasons: expect.arrayContaining([expect.stringContaining("saved scene revision changed")]) }),
      expect.objectContaining({ kind: "canon", item: expect.objectContaining({ versionId: knowledge.versionId }), canRevalidate: false,
        dependencies: [expect.objectContaining({ knowledgeTarget: true, candidate: null })] }),
      expect.objectContaining({ kind: "passage", item: expect.objectContaining({ id: summary.passageId }), canRevalidate: false }),
    ]));
    expect(compile()).not.toContain(summaryText);
    expect(compile()).not.toContain(claimText);

    const restored = manuscript.restoreSceneRevision({ sceneId: sourceSceneId, revisionId: original.revisionId,
      baseRevisionId: rewrite.revisionId, clientMutationId: "restore-source" });
    expect(restored.revisionId).not.toBe(original.revisionId);
    expect(restored.contentHash).toBe(original.contentHash);
    expect(continuity.inspect(projectId).entries).toHaveLength(3);
    expect(compile()).not.toContain(claimText);
    const repo = createCanonRepository(db.sqlite, projectId);
    const makeRevalidation = (source: { revisionId: string; contentHash: string }) => ({
      projectId, expectedContextEpoch: epoch(), idempotencyKey: "repair-claim", operations: [{
        op: "revalidate", logicalId: claim.logicalId, baseVersionId: claim.versionId,
        provenance: { sourceRevisionId: source.revisionId, evidence: [evidence(source)] },
      }],
    });
    expect(() => canon.commit(makeRevalidation(original))).toThrowError(expect.objectContaining({ code: "SOURCE_REVISION_STALE" }));
    const wrong = makeRevalidation(restored);
    wrong.operations[0].provenance.evidence[0].startUtf16 = 1;
    expect(() => canon.commit(wrong)).toThrowError(expect.objectContaining({ code: "INVALID_EVIDENCE" }));
    const input = makeRevalidation(restored);
    const receipt = canon.commit(input);
    expect(canon.commit(input)).toEqual(receipt);
    const newClaim = receipt.heads[0];
    expect(db.sqlite.prepare("SELECT action FROM canon_commits WHERE id=?").pluck().get(receipt.commitId)).toBe("revalidate");
    expect(repo.listEvidence(claim.versionId)[0].sourceRevisionId).toBe(original.revisionId);
    expect(repo.listEvidence(newClaim.versionId)[0].sourceRevisionId).toBe(restored.revisionId);
    expect(repo.getHead(knowledge.logicalId)?.freshness).toBe("stale");
    expect(continuity.inspect(projectId).entries).toContainEqual(expect.objectContaining({
      kind: "canon", item: expect.objectContaining({ versionId: knowledge.versionId }), canRevalidate: true,
      dependencies: [expect.objectContaining({ candidate: expect.objectContaining({ id: newClaim.versionId }) })],
    }));
    const repairedKnowledge = canon.commit({
      projectId, expectedContextEpoch: epoch(), idempotencyKey: "repair-knowledge", operations: [{
        op: "revalidate", logicalId: knowledge.logicalId, baseVersionId: knowledge.versionId,
        provenance: { targetVersion: newClaim.versionId },
      }],
    }).heads[0];
    expect(repo.getVersion(repairedKnowledge.versionId)?.targetVersionId).toBe(newClaim.versionId);
    const repair = { projectId, expectedContextEpoch: epoch(), idempotencyKey: "repair-summary",
      sourceRevisionId: restored.revisionId, text: summaryText, dependencyIds: [newClaim.versionId, repairedKnowledge.versionId] };
    expect(() => passages.revalidate(summary.passageId, { ...repair, dependencyIds: [] })).toThrow();
    expect(() => passages.revalidate(summary.passageId, { ...repair, sourceRevisionId: original.revisionId }))
      .toThrowError(expect.objectContaining({ code: "SOURCE_REVISION_STALE" }));
    expect(passages.list(projectId).passages).toHaveLength(1);
    const replacement = passages.revalidate(summary.passageId, repair);
    expect(passages.revalidate(summary.passageId, repair)).toEqual(replacement);
    expect(replacement.passageId).not.toBe(summary.passageId);
    expect(passages.list(projectId).passages).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: summary.passageId, freshness: "stale", sourceRevisionId: original.revisionId }),
      expect.objectContaining({ id: replacement.passageId, freshness: "valid", sourceRevisionId: restored.revisionId, approval: "approved" }),
    ]));
    expect(continuity.inspect(projectId).entries).toEqual([]);
    expect(compile()).toContain(summaryText);
  });

  it("explains a specific contradiction and acknowledges it without changing canon or invalidating a pending job", () => {
    const source = save(quote);
    canon.commit({
      projectId, expectedContextEpoch: epoch(), idempotencyKey: "opposing-claims", operations: [
        { op: "create", fact: proposition("true") },
        { op: "create", fact: proposition("false") },
      ],
    });
    const extraction = createExtractionService(db.sqlite);
    const job = extraction.create({ projectId, sceneIds: [sourceSceneId], expectedRevisionIds: { [sourceSceneId]: source.revisionId },
      expectedContextEpoch: epoch(), idempotencyKey: "pending-extraction" }).runs[0];
    const snapshot = continuity.inspect(projectId);
    expect(snapshot.diagnostics).toEqual([expect.objectContaining({
      kind: "opposing_claims", acknowledged: false, reason: expect.stringContaining("opposite truth values"),
      versions: expect.arrayContaining([expect.objectContaining({ label: expect.stringContaining(claimText) })]),
    })]);
    const diagnostic = snapshot.diagnostics[0];
    const before = compile();
    expect(before).not.toContain(diagnostic.id);
    expect(before).not.toContain(diagnostic.reason);
    const other = manuscript.createProject({ title: "Other project" });
    expect(continuity.inspect(other.project.id).diagnostics).toEqual([]);
    expect(() => continuity.acknowledge({ projectId: other.project.id, diagnosticId: diagnostic.id, expectedContextEpoch: other.project.contextEpoch }))
      .toThrowError(expect.objectContaining({ code: "NOT_FOUND" }));
    const headRows = db.sqlite.prepare("SELECT * FROM canon_heads ORDER BY logical_id").all();
    const input = { projectId, diagnosticId: diagnostic.id, expectedContextEpoch: snapshot.contextEpoch };
    expect(() => continuity.acknowledge({ ...input, expectedContextEpoch: snapshot.contextEpoch - 1 }))
      .toThrowError(expect.objectContaining({ code: "CONTEXT_STALE" }));
    const receipt = continuity.acknowledge(input);
    expect(continuity.acknowledge(input)).toEqual(receipt);
    expect(receipt.contextEpoch).toBe(input.expectedContextEpoch);
    expect(continuity.inspect(projectId).diagnostics[0].acknowledged).toBe(true);
    expect(db.sqlite.prepare("SELECT action FROM canon_commits WHERE id=?").pluck().get(receipt.commitId)).toBe("acknowledge_diagnostic");
    expect(db.sqlite.prepare("SELECT * FROM canon_heads ORDER BY logical_id").all()).toEqual(headRows);
    expect(manuscript.getScene(sourceSceneId).currentRevision).toMatchObject({ id: source.revisionId, proseText: quote });
    expect(extraction.get(job.runId).current).toBe(true);
    expect(compile()).toEqual(before);
  });

  it("treats adjacent world intervals as compatible when checking opposing claims", () => {
    const later = manuscript.createWorldTimePoint({ projectId, ordinal: 2, label: "After the crossing" }).worldTimePoint.id;
    const at = (truth: string, from: string, to: string | null) => ({
      op: "create", fact: { ...proposition(truth), temporalMode: "world", worldFromId: from, worldToId: to },
    });
    canon.commit({ projectId, expectedContextEpoch: epoch(), idempotencyKey: "adjacent-claims",
      operations: [at("true", pointId, later), at("false", later, null)] });
    expect(continuity.inspect(projectId).diagnostics).toEqual([]);
    canon.commit({ projectId, expectedContextEpoch: epoch(), idempotencyKey: "conflicting-claim",
      operations: [at("false", pointId, later)] });
    expect(continuity.inspect(projectId).diagnostics).toEqual([expect.objectContaining({ kind: "opposing_claims" })]);
  });
});
