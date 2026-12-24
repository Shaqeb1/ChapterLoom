import { createHash } from "node:crypto";
import Database from "better-sqlite3";
import { runImmediateTransaction } from "../db/connection.ts";
import { dependencyEligibleVersions } from "../domain/dependency-eligibility.ts";
import { AppServiceError, badRequest, contextStale, crossProjectReference, idempotencyConflict, invalidChronology, notFound, stateConflict } from "../domain/errors.ts";
import { compareBoundaryPositions, type BoundaryPosition } from "../domain/hierarchy.ts";
import { assertValidOpaqueId, createOpaqueId, safeContextId } from "../domain/ids.ts";
import { literalPassageQuery, passageAudiences, type PassageAudience } from "../domain/passage-retrieval.ts";
import { canonDependencyEdges, passageCanonEligibility } from "../domain/scene-state.ts";
import { createCanonRepository } from "../repositories/canon-repository.ts";
import { createManuscriptRepository } from "../repositories/manuscript-repository.ts";
import { createPassageRepository, type PassageRow, type PassageText } from "../repositories/passage-repository.ts";
import { createProvenanceRepository } from "../repositories/provenance-repository.ts";
import { createSceneStateService } from "./scene-state-service.ts";

const draftScope = "passage_draft";
const reviewScope = "passage_review";

export interface PassageDraftReceipt { passageId: string; contextEpoch: number }
export interface PassageReviewReceipt extends PassageDraftReceipt { commitId: string; canonRevision: number }
export interface AuthorPassage extends PassageRow { text: string; dependencyIds: string[]; contributingSceneIds: string[] }
type ExtractedSummary = {
  projectId: string; sourceRevisionId: string; text: unknown; audience: unknown; povEntityId: unknown;
  revealBoundaryId: unknown; coversThroughBoundaryId: unknown; worldThroughId: unknown;
};

function object(input: unknown, fields: string[]): Record<string, unknown> {
  if (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).some((key) => !fields.includes(key))) {
    throw badRequest("The passage request contains unsupported fields.");
  }
  return input as Record<string, unknown>;
}

function epoch(input: unknown): number {
  if (typeof input !== "number" || !Number.isSafeInteger(input) || input < 0) throw badRequest("expectedContextEpoch must be a non-negative safe integer.");
  return input;
}

function text(input: unknown, label: string, max: number): string {
  if (typeof input !== "string" || !input.trim() || input.includes("\0") || input.length > max) {
    throw badRequest(`${label} must be non-empty text of up to ${max} characters.`);
  }
  return input;
}

function optionalId(input: unknown, label: string): string | null {
  return input == null ? null : assertValidOpaqueId(input, label);
}

function rankEligible(passages: PassageText[], match: string, limit: number) {
  if (!passages.length) return [];
  const corpus = new Database(":memory:");
  try {
    corpus.exec("CREATE VIRTUAL TABLE eligible USING fts5(passage_id UNINDEXED, text, tokenize='unicode61')");
    const insert = corpus.prepare("INSERT INTO eligible (passage_id, text) VALUES (?, ?)");
    corpus.transaction(() => {
      for (const passage of passages) insert.run(passage.id, passage.text);
    })();
    return corpus.prepare<[string, number], PassageText & { snippet: string }>(`
      SELECT passage_id AS id, text, snippet(eligible, 1, '', '', '…', 24) AS snippet
      FROM eligible WHERE eligible MATCH ? ORDER BY bm25(eligible), passage_id LIMIT ?
    `).all(match, limit);
  } finally {
    corpus.close();
  }
}

export function createPassageService(sqlite: Database.Database) {
  const manuscript = createManuscriptRepository(sqlite);
  const provenance = createProvenanceRepository(sqlite);
  const state = createSceneStateService(sqlite);

  function getProject(projectId: string) {
    const project = manuscript.getActiveProject(projectId);
    if (!project) throw notFound("Project was not found.");
    return project;
  }

  function replay<T>(projectId: string, scope: string, idempotencyKey: string, hash: string): T | null {
    const receipt = manuscript.getIdempotencyRequest(projectId, scope, idempotencyKey);
    if (!receipt) return null;
    if (receipt.requestHash !== hash || receipt.status !== "completed" || !receipt.responseJson) throw idempotencyConflict();
    return JSON.parse(receipt.responseJson) as T;
  }

  function validatePov(projectId: string, audience: PassageAudience, povEntityId: string | null) {
    if ((audience === "pov") !== Boolean(povEntityId)) throw badRequest("Only a POV passage takes a viewpoint character.");
    if (!povEntityId) return;
    const entity = manuscript.getAnyEntity(povEntityId);
    if (entity && entity.projectId !== projectId) throw crossProjectReference("Passage viewpoint belongs to a different project.");
    if (!entity || entity.deletedAt || entity.kind !== "character") throw badRequest("A viewpoint passage requires an active character.");
  }

  function assertDependencies(projectId: string, dependencyIds: string[]) {
    if (!dependencyIds.length) return;
    const canon = createCanonRepository(sqlite, projectId);
    for (const id of dependencyIds) {
      const version = canon.getVersion(id);
      if (version && version.projectId !== projectId) throw crossProjectReference("Passage dependency belongs to a different project.");
      if (!version) throw notFound("Passage dependency was not found.");
    }
    const heads = canon.listHeadVersions();
    const obsolete = new Set(provenance.listUnavailableCanonSources(projectId, null));
    const active = new Set(heads.filter((head) => head.lifecycle === "active" && head.freshness === "valid" && !obsolete.has(head.id)).map(({ id }) => id));
    const eligible = dependencyEligibleVersions(active, canonDependencyEdges(heads, canon.listHeadDependencies()));
    if (!dependencyIds.every((id) => eligible.has(id))) {
      throw new AppServiceError({ code: "DEPENDENCY_UNRESOLVED", status: 422, message: "Passage dependencies must be current, active canon versions with current sources." });
    }
  }

  function assertCoverage(projectId: string, coverage: string, revealId: string) {
    const canon = createCanonRepository(sqlite, projectId);
    const reveal = canon.getBoundary(revealId);
    const through = canon.getBoundary(coverage);
    if (reveal && reveal.projectId !== projectId) throw crossProjectReference("Reveal boundary belongs to a different project.");
    if (!reveal || reveal.seriesOrder === null || !through || through.seriesOrder === null ||
        compareBoundaryPositions([reveal.seriesOrder, reveal.edge], [through.seriesOrder, through.edge]) > 0) {
      throw invalidChronology("Passage reveal must be an active boundary at or before the source scene exit.");
    }
  }

  function assertCurrentSource(source: { projectId: string; sourceIsCurrent: number } | undefined, projectId: string) {
    if (!source) throw notFound("The passage source revision was not found.");
    if (source.projectId !== projectId) throw crossProjectReference("Passage source belongs to a different project.");
    if (!source.sourceIsCurrent) throw new AppServiceError({
      code: "SOURCE_REVISION_STALE", status: 409, message: "Load the current saved source revision to prepare a new passage.",
    });
  }

  function validateExtractedSummary(input: ExtractedSummary) {
    const { projectId, sourceRevisionId } = input;
    const repo = createPassageRepository(sqlite, projectId);
    const source = repo.source(sourceRevisionId);
    assertCurrentSource(source, projectId);
    if (!source?.sourceExitId || !source.sourceWorldExitId) throw invalidChronology("Set the source scene's world exit before approving a summary.");
    if ((input.coversThroughBoundaryId != null && input.coversThroughBoundaryId !== source.sourceExitId) ||
        (input.worldThroughId != null && input.worldThroughId !== source.sourceWorldExitId)) {
      throw invalidChronology("Summary coverage must match the pinned source scene's exit boundary and world point.");
    }
    const audience = input.audience as PassageAudience;
    if (!passageAudiences.includes(audience)) throw badRequest("Choose a passage audience.");
    const povEntityId = optionalId(input.povEntityId, "povEntityId");
    const revealBoundaryId = optionalId(input.revealBoundaryId, "revealBoundaryId") ?? source.sourceExitId;
    validatePov(projectId, audience, povEntityId);
    assertCoverage(projectId, source.sourceExitId, revealBoundaryId);
    return {
      projectId, sourceRevisionId, audience, povEntityId, revealBoundaryId, kind: "summary" as const,
      coversThroughBoundaryId: source.sourceExitId, worldThroughId: source.sourceWorldExitId,
      text: text(input.text, "Summary text", 12000),
    };
  }

  const service = {
    assertDependencies,
    validateExtractedSummary,
    approveExtractedSummary(input: ExtractedSummary, dependencyIds: string[]) {
      if (!sqlite.inTransaction) throw new Error("Summary approval requires the enclosing proposal transaction.");
      const draft = validateExtractedSummary(input);
      assertDependencies(draft.projectId, dependencyIds);
      const repo = createPassageRepository(sqlite, draft.projectId);
      const id = createOpaqueId("psg");
      repo.insertDraft({ ...draft, id }, [...new Set(dependencyIds)]);
      repo.setApproval(id, "approved");
      return id;
    },
    list(project: unknown): { contextEpoch: number; passages: AuthorPassage[] } {
      const projectId = assertValidOpaqueId(project, "projectId");
      return sqlite.transaction(() => {
        const { contextEpoch } = getProject(projectId);
        const repo = createPassageRepository(sqlite, projectId);
        const dependencies = repo.dependencies();
        const sourcesByPassage = repo.sources();
        return {
          contextEpoch,
          passages: repo.listAuthorPassages().map((passage) => ({
            ...passage,
            dependencyIds: dependencies.get(passage.id) ?? [],
            contributingSceneIds: (sourcesByPassage.get(passage.id) ?? []).map((src) => src.sceneId),
          })),
        };
      })();
    },

    draft(input: unknown, replacement = false): PassageDraftReceipt {
      const body = object(input, ["projectId", "sourceRevisionId", "kind", "text", "audience", "povEntityId", "revealBoundaryId", "dependencyIds", "contributingSceneIds", "expectedContextEpoch", "idempotencyKey"]);
      const projectId = assertValidOpaqueId(body.projectId, "projectId");
      const sourceRevisionId = assertValidOpaqueId(body.sourceRevisionId, "sourceRevisionId");
      const expected = epoch(body.expectedContextEpoch);
      const idempotencyKey = assertValidOpaqueId(body.idempotencyKey, "idempotencyKey");
      const content = text(body.text, "Passage text", replacement ? 12000 : 4000);
      const kind = body.kind;
      const audience = body.audience as PassageAudience;
      if (kind !== "summary" && kind !== "excerpt" && !(replacement && kind === "style_example")) throw badRequest("Choose a supported passage kind.");
      if (!passageAudiences.includes(audience)) throw badRequest("Choose a passage audience.");
      const povEntityId = optionalId(body.povEntityId, "povEntityId");
      const requestedRevealId = optionalId(body.revealBoundaryId, "revealBoundaryId");
      const rawDependencies = body.dependencyIds ?? [];
      if (!Array.isArray(rawDependencies) || rawDependencies.length > 100) throw badRequest("dependencyIds must list up to 100 exact canon version IDs.");
      const dependencyIds = [...new Set(rawDependencies.map((id) => assertValidOpaqueId(id, "dependencyId")))].sort();
      const rawContributing = body.contributingSceneIds ?? [];
      if (!Array.isArray(rawContributing) || rawContributing.length > 100) {
        throw badRequest("contributingSceneIds must list up to 100 scene IDs.");
      }
      const contributingSceneIds = [...new Set(rawContributing.map((id) => assertValidOpaqueId(id, "contributingSceneId")))].sort();
      const hash = createHash("sha256").update(JSON.stringify({ projectId, sourceRevisionId, expected, content, kind, audience, povEntityId, requestedRevealId, dependencyIds, contributingSceneIds })).digest("hex");

      return runImmediateTransaction(sqlite, () => {
        const project = getProject(projectId);
        const receipt = replay<PassageDraftReceipt>(projectId, draftScope, idempotencyKey, hash);
        if (receipt) return receipt;
        if (project.contextEpoch !== expected) throw contextStale(expected, project.contextEpoch);
        const repo = createPassageRepository(sqlite, projectId);
        const source = repo.source(sourceRevisionId);
        assertCurrentSource(source, projectId);
        if (!source?.sourceExitId || !source.sourceWorldExitId) throw invalidChronology("Set the source scene's world exit to draft a passage.");
        if (kind === "excerpt" && !source.prose.includes(content)) throw badRequest("An excerpt must match text in the saved source revision exactly.");
        const revealBoundaryId = requestedRevealId ?? source.sourceExitId;
        assertCoverage(projectId, source.sourceExitId, revealBoundaryId);
        validatePov(projectId, audience, povEntityId);
        assertDependencies(projectId, dependencyIds);

        const passageId = createOpaqueId("psg");
        repo.insertDraft({ id: passageId, projectId, sourceRevisionId, kind, text: content, audience, povEntityId,
          revealBoundaryId, coversThroughBoundaryId: source.sourceExitId, worldThroughId: source.sourceWorldExitId }, dependencyIds);
        if (contributingSceneIds.length > 0) {
          const sceneStmt = sqlite.prepare<[string, string], { id: string; currentRevisionId: string | null }>(
            `SELECT s.id, s.current_revision_id AS currentRevisionId
             FROM scenes AS s
             JOIN chapters AS c ON c.id = s.chapter_id AND c.project_id = s.project_id
             JOIN books AS b ON b.id = c.book_id AND b.project_id = s.project_id
             WHERE s.project_id = ? AND s.id = ? AND s.deleted_at IS NULL AND c.deleted_at IS NULL AND b.deleted_at IS NULL`,
          );
          const insertSource = sqlite.prepare(
            "INSERT INTO passage_sources (passage_id, project_id, scene_id, scene_revision_id) VALUES (?, ?, ?, ?)",
          );
          for (const contributingSceneId of contributingSceneIds) {
            const sc = sceneStmt.get(projectId, contributingSceneId);
            if (!sc || !sc.currentRevisionId) {
              throw crossProjectReference(`Contributing scene "${contributingSceneId}" is missing or outside this project.`);
            }
            insertSource.run(passageId, projectId, sc.id, sc.currentRevisionId);
          }
        }
        const result = { passageId, contextEpoch: project.contextEpoch };
        manuscript.insertCompletedIdempotencyRequest({ projectId, scope: draftScope, key: idempotencyKey,
          requestHash: hash, responseCode: 201, responseJson: JSON.stringify(result) });
        return result;
      });
    },

    review(id: unknown, input: unknown): PassageReviewReceipt {
      const passageId = assertValidOpaqueId(id, "passageId");
      const body = object(input, ["projectId", "action", "replacesPassageId", "expectedContextEpoch", "idempotencyKey"]);
      const projectId = assertValidOpaqueId(body.projectId, "projectId");
      const expected = epoch(body.expectedContextEpoch);
      const idempotencyKey = assertValidOpaqueId(body.idempotencyKey, "idempotencyKey");
      const action = body.action;
      if (action !== "approve" && action !== "reject" && action !== "retire") throw badRequest("Choose approve, reject, or retire.");
      const replacesPassageId = optionalId(body.replacesPassageId, "replacesPassageId");
      if (replacesPassageId && (action !== "approve" || replacesPassageId === passageId)) throw badRequest("Only approval can replace a different passage.");
      const hash = createHash("sha256").update(JSON.stringify({ projectId, passageId, expected, action, replacesPassageId })).digest("hex");

      return runImmediateTransaction(sqlite, () => {
        const project = getProject(projectId);
        const receipt = replay<PassageReviewReceipt>(projectId, reviewScope, idempotencyKey, hash);
        if (receipt) return receipt;
        if (project.contextEpoch !== expected) throw contextStale(expected, project.contextEpoch);
        const repo = createPassageRepository(sqlite, projectId);
        const canon = createCanonRepository(sqlite, projectId);
        if (canon.hasCommitKey(idempotencyKey)) throw idempotencyConflict("This commit key already exists.");

        function getOwned(id: string) {
          const passage = repo.get(id);
          if (!passage) throw notFound("Passage was not found.");
          if (passage.projectId !== projectId) throw crossProjectReference("Passage belongs to a different project.");
          return passage;
        }
        const passage = getOwned(passageId);
        if (action === "retire") {
          if (passage.approval !== "approved" || passage.freshness !== "valid") throw stateConflict("Only a fresh approved passage can be retired.");
          repo.retire(passageId);
        } else {
          if (passage.approval !== "pending") throw stateConflict("Only a pending passage can be reviewed.");
          if (action === "approve") {
            const source = repo.source(passage.sourceRevisionId);
            assertCurrentSource(source, projectId);
            if (passage.freshness !== "valid" || passage.coversThroughBoundaryId !== source?.sourceExitId ||
                !passage.worldThroughId || passage.worldThroughId !== source?.sourceWorldExitId) {
              throw stateConflict("Passage coverage or provenance changed. Create a new draft.");
            }
            if (passage.kind === "excerpt" && !source.prose.includes(passage.text)) throw badRequest("The excerpt no longer matches its source.");
            assertCoverage(projectId, passage.coversThroughBoundaryId, passage.revealBoundaryId);
            validatePov(projectId, passage.audience, passage.povEntityId);
            assertDependencies(projectId, repo.dependencies().get(passageId) ?? []);
            const contributingSources = repo.sourcesForPassage(passageId);
            if (contributingSources.some((src) => !src.active || src.currentRevisionId !== src.sceneRevisionId)) {
              throw new AppServiceError({
                code: "SOURCE_REVISION_STALE",
                status: 409,
                message: "One or more contributing scenes changed or were archived. Create a new draft.",
              });
            }
            if (replacesPassageId) {
              const replaced = getOwned(replacesPassageId);
              if (replaced.approval !== "approved" || replaced.kind !== passage.kind || replaced.sourceSceneId !== passage.sourceSceneId) {
                throw stateConflict("A replacement must match an approved passage's kind and source scene.");
              }
              repo.retire(replacesPassageId);
            }
          }
          repo.setApproval(passageId, action === "approve" ? "approved" : "rejected");
        }

        const canonRevision = Math.max(project.canonRevision, canon.latestCommitRevision()) + 1;
        const commitId = createOpaqueId("cmt");
        const message = replacesPassageId ? JSON.stringify({ passageId, replacesPassageId }) : passageId;
        canon.insertCommit(commitId, canonRevision, `${action}_passage`, message, idempotencyKey);
        const contextEpoch = canon.advanceProject(canonRevision);
        const result = { passageId, commitId, canonRevision, contextEpoch };
        manuscript.insertCompletedIdempotencyRequest({ projectId, scope: reviewScope, key: idempotencyKey,
          requestHash: hash, responseCode: 200, responseJson: JSON.stringify(result) });
        return result;
      });
    },

    revalidate(id: unknown, input: unknown): PassageReviewReceipt {
      const replacesPassageId = assertValidOpaqueId(id, "passageId");
      const body = object(input, ["projectId", "sourceRevisionId", "text", "dependencyIds", "expectedContextEpoch", "idempotencyKey"]);
      const projectId = assertValidOpaqueId(body.projectId, "projectId");
      return runImmediateTransaction(sqlite, () => {
        const repo = createPassageRepository(sqlite, projectId);
        const original = repo.get(replacesPassageId);
        if (!original) throw notFound("Passage was not found.");
        if (original.projectId !== projectId) throw crossProjectReference();
        if (original.approval !== "approved") throw stateConflict("Only an approved passage can be replaced.");
        const previous = repo.dependencies().get(replacesPassageId) ?? [];
        if (!Array.isArray(body.dependencyIds) || body.dependencyIds.length > 100) {
          throw badRequest("Provide the reviewed passage dependency versions.");
        }
        const logicalIdByVersion = sqlite.prepare<[string, string], string>(
          "SELECT logical_id FROM canon_versions WHERE project_id=? AND id=?",
        ).pluck();
        const logicalIds = (ids: string[]) => ids.map(id => {
          const logicalId = logicalIdByVersion.get(projectId, id);
          if (!logicalId) throw new AppServiceError({ code: "DEPENDENCY_UNRESOLVED", status: 422, message: "A reviewed passage dependency is unavailable in this project." });
          return logicalId;
        }).sort();
        const chosen = body.dependencyIds.map(id => assertValidOpaqueId(id, "dependencyId"));
        if (JSON.stringify(logicalIds(chosen)) !== JSON.stringify(logicalIds(previous))) {
          throw badRequest("Choose a current version of each original passage dependency.");
        }
        const contributingSceneIds = repo.sourcesForPassage(replacesPassageId).map((src) => src.sceneId);
        const draft = service.draft({
          ...body, kind: original.kind, audience: original.audience, povEntityId: original.povEntityId,
          revealBoundaryId: original.revealBoundaryId,
          ...(contributingSceneIds.length > 0 ? { contributingSceneIds } : {}),
        }, true);
        return service.review(draft.passageId, {
          projectId, action: "approve", replacesPassageId,
          expectedContextEpoch: body.expectedContextEpoch, idempotencyKey: body.idempotencyKey,
        });
      });
    },

    retrieve(input: unknown) {
      const body = object(input, ["projectId", "sceneId", "boundary", "mode", "povEntityId", "query", "limit", "expectedContextEpoch"]);
      const projectId = assertValidOpaqueId(body.projectId, "projectId");
      const query = text(body.query, "Search query", 500);
      const expected = epoch(body.expectedContextEpoch);
      const limit = body.limit ?? 8;
      if (typeof limit !== "number" || !Number.isSafeInteger(limit) || limit < 1 || limit > 25) throw badRequest("limit must be between 1 and 25.");

      const snapshot = state.withSnapshot({ sceneId: body.sceneId, projectId, boundary: body.boundary, mode: body.mode, povEntityId: body.povEntityId }, (resolution, scene) => {
        if (scene.contextEpoch !== expected) throw contextStale(expected, scene.contextEpoch);
        const { eligibleVersionIds, names } = passageCanonEligibility(resolution);
        const match = literalPassageQuery(query, names);
        const repo = createPassageRepository(sqlite, projectId);
        const canon = createCanonRepository(sqlite, projectId);
        const dependencies = repo.dependencies();
        const passageSources = repo.sources();
        const positions = new Map<string, BoundaryPosition | null>();
        function position(id: string): BoundaryPosition | null {
          if (!positions.has(id)) {
            const row = canon.getBoundary(id);
            positions.set(id, row?.projectId === projectId && row.seriesOrder !== null ? [row.seriesOrder, row.edge] : null);
          }
          return positions.get(id)!;
        }

        const eligible = new Map<string, PassageRow>();
        for (const passage of match ? repo.listApprovedSources() : []) {
          const contributing = passageSources.get(passage.id) ?? [];
          if (scene.boundary === "entry" && (passage.sourceSceneId === scene.sceneId || contributing.some((src) => src.sceneId === scene.sceneId))) continue;
          if (contributing.some((src) => !src.active || src.currentRevisionId !== src.sceneRevisionId)) continue;
          if (passage.audience !== "public" && !(resolution.mode === "strict_pov"
            ? passage.audience === "pov" && passage.povEntityId === resolution.povEntityId
            : passage.audience === "reader")) continue;
          if (passage.coversThroughBoundaryId !== passage.sourceExitId || passage.worldThroughId === null ||
              passage.worldThroughId !== passage.sourceWorldExitId) continue;
          const covers = position(passage.coversThroughBoundaryId);
          const reveal = position(passage.revealBoundaryId);
          const world = resolution.ordinals.get(passage.worldThroughId);
          if (!covers || !reveal || world === undefined || world > resolution.world ||
              compareBoundaryPositions(reveal, covers) > 0 || compareBoundaryPositions(covers, resolution.reader) > 0) continue;
          if (!(dependencies.get(passage.id) ?? []).every((id) => eligibleVersionIds.has(id))) continue;
          eligible.set(passage.id, passage);
        }
        const ids = [...eligible.keys()];
        const corpus = match && ids.length && repo.hasIndexedMatch(match, ids) ? repo.eligibleText(ids) : [];
        return { match, corpus, eligible, dependencies };
      });

      const ranked = snapshot.match ? rankEligible(snapshot.corpus, snapshot.match, limit) : [];
      return {
        sceneId: safeContextId(projectId, snapshot.sceneId, "scn"), sourceRevisionId: safeContextId(projectId, snapshot.sourceRevisionId, "rev"),
        contextEpoch: snapshot.contextEpoch,
        mode: snapshot.mode, boundary: snapshot.boundary,
        passages: ranked.map(({ id, text: passageText, snippet }) => ({
          passageId: safeContextId(projectId, id, "psg"), kind: snapshot.eligible.get(id)!.kind, text: passageText, snippet,
        })),
        safeTrace: ranked.map(({ id }) => ({
          passageId: safeContextId(projectId, id, "psg"), sourceRevisionId: safeContextId(projectId, snapshot.eligible.get(id)!.sourceRevisionId, "rev"),
          sourceVersionIds: (snapshot.dependencies.get(id) ?? []).map((versionId) => safeContextId(projectId, versionId, "cv")),
          reason: "retrieval" as const,
        })),
      };
    },
  };
  return service;
}
