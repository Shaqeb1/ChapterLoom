import { createHash, randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import { runImmediateTransaction } from "../db/connection.ts";
import type { CanonFact, CanonOperation, VersionReference } from "../domain/canon-command.ts";
import { getCanonPredicate } from "../domain/canon-predicates.ts";
import { canonSlotKey } from "../domain/canon-intervals.ts";
import { AppServiceError, badRequest, contextStale, crossProjectReference, idempotencyConflict, notFound, stateConflict } from "../domain/errors.ts";
import { compareBoundaryPositions } from "../domain/hierarchy.ts";
import { assertValidOpaqueId, safeContextId } from "../domain/ids.ts";
import { canCloseInterval, closeInterval, proposalFact, type Proposal } from "../domain/proposal-approval.ts";
import { createCanonRepository } from "../repositories/canon-repository.ts";
import { createProvenanceRepository } from "../repositories/provenance-repository.ts";
import { createManuscriptRepository } from "../repositories/manuscript-repository.ts";
import { validateExtractionOutput } from "./extraction-service.ts";
import { createCanonService } from "./canon-service.ts";
import { createPassageService } from "./passage-service.ts";

interface Row { id: string; projectId: string; runId: string; proposalId: string; kind: string; payloadJson: string; status: string; reviewNote: string; reviewedAt: string | null }
interface Run { id: string; projectId: string; sourceRevisionId: string; sourceHash: string; contextEpoch: number; status: string; coverageJson: string; sceneId: string }
interface Coverage { version: 1; chunks: Array<{ start_utf16: number; end_utf16: number; done: boolean }>; aliases?: Record<string, string> }
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, canonical(item)]));
  return value;
}
const columns = `i.id, i.project_id AS projectId, i.run_id AS runId, i.proposal_key AS proposalId, i.kind,
  i.payload_json AS payloadJson, i.status, i.review_note AS reviewNote, i.reviewed_at AS reviewedAt`;
const approvalScope = "proposal_approval";
interface ApprovalReceipt {
  runId: string;
  commitId: string;
  canonRevision: number;
  contextEpoch: number;
  items: Array<{ itemId: string; proposalId: string; commitId: string; versionId: string | null; passageId: string | null }>;
}

function targetProposal(item: Proposal) {
  const target = item.kind === "knowledge" ? item.payload?.target as { proposal_id?: unknown } | null : null;
  return typeof target?.proposal_id === "string" ? target.proposal_id : null;
}

function resolveAlias(id: string, spans: Coverage | null) {
  return spans?.aliases && Object.hasOwn(spans.aliases, id) ? spans.aliases[id] : id;
}

function dependencies(item: Proposal, spans: Coverage | null) {
  const target = targetProposal(item);
  const explicit = Array.isArray(item.depends_on) ? item.depends_on.filter((id): id is string => typeof id === "string") : [];
  return [...new Set([...explicit, ...(target ? [target] : [])].map(id => resolveAlias(id, spans)))];
}

function knowledgeTarget(item: Proposal, reference: (id: string) => VersionReference) {
  if (item.kind !== "knowledge") return undefined;
  const proposal = targetProposal(item);
  return proposal ? reference(proposal) : (item.payload.target as { version_id: string }).version_id;
}

function canonicalKind(kind: string) {
  return kind !== "summary" && kind !== "contradiction";
}

function dependencyError(message: string): AppServiceError {
  return new AppServiceError({ code: "DEPENDENCY_UNRESOLVED", status: 422, message });
}

export function createProposalReviewService(sqlite: Database.Database) {
  const repo = createManuscriptRepository(sqlite);
  const passageService = createPassageService(sqlite);

  function approvedVersions(run: Run) {
    return new Map(sqlite.prepare<[string, string], { proposalId: string; versionId: string }>(`
      SELECT i.proposal_key AS proposalId, v.id AS versionId
      FROM extraction_items i JOIN extraction_item_history h ON h.project_id=i.project_id AND h.item_id=i.id
      JOIN canon_versions v ON v.project_id=i.project_id AND v.commit_id=i.approved_commit_id
        AND v.id=json_extract(h.payload_json, '$.approval.versionId')
      JOIN canon_heads ch ON ch.project_id=v.project_id AND ch.version_id=v.id AND ch.lifecycle='active' AND ch.freshness='valid'
      WHERE i.run_id=? AND i.project_id=? AND i.status='approved' AND h.action='approved'`).all(run.id, run.projectId)
      .map(row => [row.proposalId, row.versionId]));
  }
  function token(row: Row) {
    const latest = sqlite.prepare("SELECT id FROM extraction_item_history WHERE project_id=? AND item_id=? ORDER BY rowid DESC LIMIT 1").pluck().get(row.projectId, row.id);
    return hash(JSON.stringify([row.id, row.payloadJson, row.status, row.reviewNote, row.reviewedAt, latest ?? null]));
  }
  function getRun(id: string): Run {
    const row = sqlite.prepare<[string], Run>(`SELECT r.id,r.project_id AS projectId,r.source_revision_id AS sourceRevisionId,
      r.source_hash AS sourceHash,r.context_epoch AS contextEpoch,r.status,r.coverage_json AS coverageJson,sr.scene_id AS sceneId
      FROM extraction_runs r JOIN scene_revisions sr ON sr.id=r.source_revision_id AND sr.project_id=r.project_id WHERE r.id=?`).get(id);
    if (!row) throw notFound("Extraction run was not found.");
    return row;
  }
  function getItem(id: unknown): Row {
    const itemId = assertValidOpaqueId(id, "itemId");
    const row = sqlite.prepare<[string], Row>(`SELECT ${columns} FROM extraction_items i WHERE i.id=?`).get(itemId);
    if (!row) throw notFound("Proposal was not found.");
    return row;
  }
  function context(run: Run) {
    const project = repo.getActiveProject(run.projectId);
    const scene = repo.getActiveScene(run.sceneId);
    const chapter = scene && repo.getActiveChapter(scene.chapterId);
    const book = chapter && repo.getActiveBook(chapter.bookId);
    const revision = repo.getSceneRevision(run.projectId, run.sceneId, run.sourceRevisionId);
    const lastApprovalEpoch = sqlite.prepare<[string, string], number>(`
      SELECT MAX(json_extract(h.payload_json, '$.approval.contextEpoch'))
      FROM extraction_items i JOIN extraction_item_history h ON h.project_id=i.project_id AND h.item_id=i.id
      WHERE i.project_id=? AND i.run_id=? AND i.status='approved' AND h.action='approved'`).pluck().get(run.projectId, run.id);
    const approvalEpoch = Math.max(run.contextEpoch, lastApprovalEpoch ?? run.contextEpoch);
    const sourceCurrent = Boolean(project && scene?.projectId === run.projectId && chapter?.projectId === run.projectId &&
      book?.projectId === run.projectId && revision && scene.currentRevisionId === run.sourceRevisionId &&
      revision.contentHash === run.sourceHash && hash(revision.proseText) === run.sourceHash);
    return { current: sourceCurrent && project?.contextEpoch === approvalEpoch && run.status !== "stale",
      sourceCurrent, approvalEpoch, project, scene, revision };
  }

  function summaryInput(run: Run, item: Proposal) {
    const { payload, effective } = item;
    const sourceExit = repo.getActiveScene(run.sceneId)?.worldExitId;
    const ordinals = createCanonRepository(sqlite, run.projectId).getWorldOrdinals();
    const start = typeof effective?.world_from_id === "string" ? ordinals.get(effective.world_from_id) : undefined;
    if (effective?.hide_boundary_id != null || effective?.world_to_id != null ||
        (start !== undefined && (!sourceExit || start > (ordinals.get(sourceExit) ?? -Infinity)))) {
      throw badRequest("A summary cannot add an independent visibility window beyond its source coverage.");
    }
    return {
      projectId: run.projectId, sourceRevisionId: run.sourceRevisionId, text: payload.text, audience: item.audience,
      povEntityId: (payload.pov_entity as { entity_id?: string } | null)?.entity_id,
      revealBoundaryId: effective?.reveal_boundary_id, coversThroughBoundaryId: payload.covers_through_boundary_id,
      worldThroughId: payload.world_through_id,
    };
  }
  function coverage(run: Run): Coverage | null {
    try {
      const result = JSON.parse(run.coverageJson) as Coverage;
      if (result?.version !== 1 || !Array.isArray(result.chunks) || result.chunks.length > 200 || result.chunks.some((chunk) =>
        !chunk || !Number.isSafeInteger(chunk.start_utf16) || !Number.isSafeInteger(chunk.end_utf16) || chunk.start_utf16 < 0 || chunk.end_utf16 <= chunk.start_utf16 || typeof chunk.done !== "boolean")) return null;
      if (result.aliases !== undefined && (!result.aliases || typeof result.aliases !== "object" || Array.isArray(result.aliases) || Object.values(result.aliases).some((value) => typeof value !== "string"))) return null;
      return result;
    }
    catch { return null; }
  }
  function assess(run: Run, item: Proposal, contextValue: ReturnType<typeof context>, spans: Coverage | null,
    canonState?: { heads: ReturnType<ReturnType<typeof createCanonRepository>["listHeadVersions"]>; ordinals: Map<string, number>; approved: Map<string, string> },
  ): string[] {
    const notes = new Set<string>();
    const revision = contextValue.revision;
    if (!contextValue.current) notes.add("Source revision or context is stale");
    let coveredThrough = 0;
    if (spans) for (const chunk of [...spans.chunks].sort((a, b) => a.start_utf16 - b.start_utf16)) {
      if (chunk.start_utf16 > coveredThrough || !revision || chunk.end_utf16 > revision.proseText.length) { notes.add("Coverage incomplete"); break; }
      coveredThrough = Math.max(coveredThrough, chunk.end_utf16);
    }
    if (!spans || !revision || run.status !== "completed" || !spans.chunks.length || spans.chunks.some((chunk) => !chunk.done) || coveredThrough !== revision.proseText.length) notes.add("Coverage incomplete");
    const output = { schema_version: 1, source: { scene_id: run.sceneId, revision_id: run.sourceRevisionId, sha256: run.sourceHash },
      coverage: spans?.chunks.map(({ start_utf16, end_utf16 }) => ({ start_utf16, end_utf16 })) ?? [], items: [item] };
    if (!validateExtractionOutput(output)) { notes.add("Invalid proposal schema"); return [...notes]; }
    for (const evidence of item.evidence) {
      const a = evidence.start_utf16, b = evidence.end_utf16, text = revision?.proseText ?? "";
      const split = (p: number) => p > 0 && p < text.length && /[\uD800-\uDBFF]/.test(text[p - 1]) && /[\uDC00-\uDFFF]/.test(text[p]);
      if (!revision || evidence.revision_id !== run.sourceRevisionId || evidence.sha256 !== run.sourceHash || a >= b || b > text.length || split(a) || split(b) || text.slice(a, b) !== evidence.quote || !spans?.chunks.some((chunk) => chunk.done && a >= chunk.start_utf16 && b <= chunk.end_utf16)) notes.add("Invalid evidence");
    }
    function refs(value: unknown) {
      if (Array.isArray(value)) { value.forEach(refs); return; }
      if (!value || typeof value !== "object") return;
      const entry = value as Record<string, unknown>;
      if ("entity_id" in entry && "unresolved_name" in entry) {
        const entity = typeof entry.entity_id === "string" ? repo.getAnyEntity(entry.entity_id) : undefined;
        if (entity && entity.projectId !== run.projectId) notes.add("Cross-project reference");
        else if (!entity || entity.deletedAt) notes.add("Unresolved entity");
        else {
          const ids = sqlite.prepare("SELECT id FROM entities WHERE project_id=? AND deleted_at IS NULL").pluck().all(run.projectId) as string[];
          if (ids.some((id) => id !== entity.id && safeContextId(run.projectId, id, "entity") === entry.entity_id)) notes.add("Ambiguous entity reference");
        }
      }
      for (const [key, value] of Object.entries(entry)) {
        const table = ["world_from_id", "world_to_id", "world_through_id"].includes(key) ? "world_time_points"
          : ["reveal_boundary_id", "hide_boundary_id", "covers_through_boundary_id"].includes(key) ? "scene_boundaries"
          : ["version_id", "replaces_version_id"].includes(key) ? "canon_versions" : null;
        if (table && typeof value === "string") {
          const found = sqlite.prepare(`SELECT project_id AS projectId FROM ${table} WHERE id=?`).get(value) as { projectId: string } | undefined;
          if (found && found.projectId !== run.projectId) notes.add("Cross-project reference");
          else if (!found) notes.add("Unresolved reference");
          else if (table === "canon_versions" && !sqlite.prepare("SELECT 1 FROM canon_heads WHERE project_id=? AND version_id=? AND lifecycle='active' AND freshness='valid'").get(run.projectId, value)) notes.add("Unresolved reference");
          else if (table === "scene_boundaries" && createCanonRepository(sqlite, run.projectId).getBoundary(value)?.seriesOrder == null) notes.add("Unresolved reference");
          if (found && found.projectId === run.projectId && table === "canon_versions") {
            const ids = sqlite.prepare("SELECT version_id FROM canon_heads WHERE project_id=?").pluck().all(run.projectId) as string[];
            if (ids.some((id) => id !== value && safeContextId(run.projectId, id, "cv") === value)) notes.add("Ambiguous version reference");
          }
        }
        if (key === "related_version_ids" && Array.isArray(value)) for (const id of value) {
          const found = sqlite.prepare("SELECT project_id AS projectId FROM canon_versions WHERE id=?").get(id) as { projectId: string } | undefined;
          if (found && found.projectId !== run.projectId) notes.add("Cross-project reference");
          else if (!found || !sqlite.prepare("SELECT 1 FROM canon_heads WHERE project_id=? AND version_id=? AND lifecycle='active' AND freshness='valid'").get(run.projectId, id)) notes.add("Unresolved reference");
        }
        refs(value);
      }
    }
    refs(item);
    if (item.kind === "state" && !getCanonPredicate("state", String(item.payload.attribute))) notes.add("Unresolved predicate");
    if (item.kind === "relationship" && !getCanonPredicate("relationship", String(item.payload.predicate))) notes.add("Unresolved predicate");
    const effective = item.effective;
    if (!effective && item.kind !== "summary" && item.kind !== "contradiction") notes.add("Unresolved effective interval");
    if (effective && effective.reveal_boundary_id === null) notes.add("Unresolved reveal boundary");
    if (effective?.temporal_mode === "world" && typeof effective.world_from_id !== "string") notes.add("Unresolved world start");
    if (effective?.temporal_mode === "atemporal" && (["state", "relationship", "event", "knowledge"].includes(item.kind) || effective.world_from_id !== null || effective.world_to_id !== null)) notes.add("Invalid temporal interval");
    if (typeof effective?.world_from_id === "string" && typeof effective.world_to_id === "string") {
      const get = sqlite.prepare("SELECT ordinal FROM world_time_points WHERE project_id=? AND id=?");
      const a = get.get(run.projectId, effective.world_from_id) as { ordinal: number } | undefined, b = get.get(run.projectId, effective.world_to_id) as { ordinal: number } | undefined;
      if (a && b && a.ordinal >= b.ordinal) notes.add("Invalid world interval");
    }
    if (typeof effective?.reveal_boundary_id === "string" && typeof effective.hide_boundary_id === "string") {
      const canon = createCanonRepository(sqlite, run.projectId), a = canon.getBoundary(effective.reveal_boundary_id), b = canon.getBoundary(effective.hide_boundary_id);
      if (a?.seriesOrder != null && b?.seriesOrder != null && compareBoundaryPositions([a.seriesOrder, a.edge], [b.seriesOrder, b.edge]) >= 0) notes.add("Invalid reveal interval");
    }
    let fact: CanonFact | undefined;
    if (!notes.size) {
      try {
        if (item.kind === "summary") passageService.validateExtractedSummary(summaryInput(run, item));
        else if (canonicalKind(item.kind)) fact = proposalFact(item, run.sourceRevisionId, [], knowledgeTarget(item, id => {
          const alias = resolveAlias(id, spans);
          return (canonState?.approved ?? approvedVersions(run)).get(alias) ?? { operationId: alias };
        }));
      } catch (error) {
        if (!(error instanceof AppServiceError)) throw error;
        notes.add(error.message);
      }
    }
    const previousId = item.payload.replaces_version_id;
    const canon = createCanonRepository(sqlite, run.projectId);
    const ordinals = canonState?.ordinals ?? canon.getWorldOrdinals();
    const heads = (fact && (fact.kind === "state" || fact.kind === "relationship" || typeof previousId === "string"))
      ? canonState?.heads ?? canon.listHeadVersions() : [];
    const previous = heads.find(head => head.id === previousId);
    const validClosure = previous && fact && canCloseInterval(previous, fact, ordinals);
    if (fact && typeof previousId === "string" && !validClosure) {
      notes.add("Replacement does not name a current preceding interval in the same slot");
    }
    if ((item.kind === "state" || item.kind === "relationship") && typeof effective?.world_from_id === "string") {
      const reference = (name: string) => { const value = item.payload[name]; return value && typeof value === "object" ? (value as { entity_id?: unknown }).entity_id : null; };
      const slot = canonSlotKey({ kind: item.kind, predicate: String(item.kind === "state" ? item.payload.attribute : item.payload.predicate),
        subjectEntityId: (item.kind === "state" ? reference("entity") : reference("subject")) as string | null,
        objectEntityId: (item.kind === "state" ? null : reference("object")) as string | null });
      const from = ordinals.get(effective.world_from_id), to = typeof effective.world_to_id === "string" ? ordinals.get(effective.world_to_id) : null;
      if (slot && from !== undefined && to !== undefined) for (const existing of heads) {
        if (existing.lifecycle !== "active" || canonSlotKey(existing) !== slot || !existing.worldFromId) continue;
        if (existing.id === previousId && validClosure) continue;
        const existingFrom = ordinals.get(existing.worldFromId), existingTo = existing.worldToId ? ordinals.get(existing.worldToId) : null;
        if (existingFrom === undefined || existingTo === undefined || from >= (existingTo ?? Infinity) || existingFrom >= (to ?? Infinity)) continue;
        notes.add(existing.freshness === "valid" ? "Potential canon interval conflict" : "Existing canon needs review");
      }
    }
    return [...notes];
  }
  function allRows(runId: string): Row[] {
    return sqlite.prepare<[string], Row>(`SELECT ${columns} FROM extraction_items i WHERE i.run_id=? ORDER BY i.proposal_key`).all(runId);
  }
  function projections(run: Run, rows: Row[]) {
    const ctx = context(run), spans = coverage(run), byKey = new Map(rows.map((row) => [row.proposalId, row]));
    const canon = createCanonRepository(sqlite, run.projectId), heads = canon.listHeadVersions(), ordinals = canon.getWorldOrdinals();
    const unavailable = new Set(createProvenanceRepository(sqlite).listUnavailableCanonSources(run.projectId, null));
    const approved = approvedVersions(run);
    const payloads = new Map(rows.map((row) => { const parsed: unknown = JSON.parse(row.payloadJson); return [row.proposalId, (parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {}) as Proposal] as const; }));
    const own = new Map(rows.map((row) => [row.proposalId, assess(run, payloads.get(row.proposalId)!, ctx, spans, { heads, ordinals, approved })]));
    for (const row of rows) if (row.status === "needs_resolution") for (const reason of ["Ambiguous entity reference", "Ambiguous version reference"]) {
      if (row.reviewNote.includes(reason)) own.get(row.proposalId)!.push(reason);
    }
    const duplicates = new Map<string, string[]>();
    for (const row of rows) {
      if (row.status === "rejected") continue;
      const item = payloads.get(row.proposalId)!;
      if (own.get(row.proposalId)!.includes("Invalid proposal schema") || !Array.isArray(item.evidence) || !Array.isArray(item.depends_on)) continue;
      const signature = JSON.stringify(canonical([item.kind, item.payload, item.effective, (item as unknown as Record<string, unknown>).audience,
        (item as unknown as Record<string, unknown>).certainty, [...item.depends_on].sort(), item.evidence.map((e) => [e.start_utf16, e.end_utf16]).sort()]));
      const keys = duplicates.get(signature) ?? []; keys.push(row.proposalId); duplicates.set(signature, keys);
    }
    for (const ids of duplicates.values()) if (ids.length > 1) for (const id of ids) own.get(id)!.push("Duplicate proposal");
    return rows.map((row) => {
      const proposal = payloads.get(row.proposalId)!;
      const ref = (key: string) => { const value = proposal.payload?.[key]; return value && typeof value === "object" ? (value as { entity_id?: string }).entity_id ?? null : null; };
      const slot = proposal.kind === "state" || proposal.kind === "relationship" ? canonSlotKey({ kind: proposal.kind,
        predicate: String(proposal.kind === "state" ? proposal.payload?.attribute : proposal.payload?.predicate),
        subjectEntityId: proposal.kind === "state" ? ref("entity") : ref("subject"), objectEntityId: proposal.kind === "state" ? null : ref("object") }) : undefined;
      const at = typeof proposal.effective?.world_from_id === "string" ? ordinals.get(proposal.effective.world_from_id) : undefined;
      const previousCanon = slot && at !== undefined ? heads.filter((head) => {
        if (head.lifecycle !== "active" || head.freshness !== "valid" || unavailable.has(head.id) || canonSlotKey(head) !== slot || !head.worldFromId) return false;
        const start = ordinals.get(head.worldFromId), end = head.worldToId ? ordinals.get(head.worldToId) : null;
        return start !== undefined && end !== undefined && start <= at && (end === null || at <= end);
      }).map((head) => ({ versionId: head.id, value: JSON.parse(head.valueJson) as unknown, worldFromId: head.worldFromId, worldToId: head.worldToId })) : [];
      const group = new Set<string>(), blockers = new Set(own.get(row.proposalId));
      const visiting = new Set<string>();
      function walk(id: string) {
        if (visiting.has(id)) { blockers.add("Dependency cycle"); return; }
        if (group.has(id)) return;
        const dependency = byKey.get(id);
        if (!dependency) { blockers.add("Missing dependency"); return; }
        if (!canonicalKind(dependency.kind)) { blockers.add(`Dependency ${id} does not produce a canon version`); return; }
        if (dependency.status === "approved") {
          const version = approved.get(id);
          if (!version || unavailable.has(version)) blockers.add(`Dependency ${id} has no current approved version`);
          return;
        }
        group.add(id); visiting.add(id);
        if (dependency.status === "rejected" || dependency.status === "stale") blockers.add(`Dependency ${id} is ${dependency.status}`);
        if ((own.get(id)?.length ?? 0) > 0) blockers.add(`Dependency ${id} requires resolution`);
        for (const child of dependencies(payloads.get(id)!, spans)) walk(child);
        visiting.delete(id);
      }
      for (const dep of dependencies(proposal, spans)) walk(dep);
      const status = !ctx.current && ["pending", "needs_resolution"].includes(row.status) ? "stale" : row.status;
      const closure = heads.find(head => head.id === proposal.payload?.replaces_version_id);
      return { id: row.id, proposalId: row.proposalId, kind: row.kind, payload: proposal, status, storedStatus: row.status,
        reviewNote: row.reviewNote, reviewedAt: row.reviewedAt, reviewToken: token(row), blockers: [...blockers],
        dependencyGroup: [...group].sort(), previousCanon, eligibleForGroupReview: status !== "rejected" && status !== "stale" && status !== "approved" && blockers.size === 0,
        intervalClosure: closure && typeof proposal.effective?.world_from_id === "string" ? {
          versionId: closure.id, worldFromId: closure.worldFromId, oldEndId: closure.worldToId, newEndId: proposal.effective.world_from_id,
        } : null,
        approvalAvailable: status === "pending" && blockers.size === 0 && [...group].every(id => byKey.get(id)?.status === "pending") };
    });
  }
  return {
    inspect(runId: unknown, projectIdInput: unknown, options: { limit?: unknown; offset?: unknown } = {}) {
      const id = assertValidOpaqueId(runId, "runId"), projectId = assertValidOpaqueId(projectIdInput, "projectId");
      const limit = options.limit ?? 100, offset = options.offset ?? 0;
      if (!Number.isSafeInteger(limit) || (limit as number) < 1 || (limit as number) > 100 || !Number.isSafeInteger(offset) || (offset as number) < 0) throw badRequest("Invalid proposal page.");
      return sqlite.transaction(() => {
        const run = getRun(id);
        if (run.projectId !== projectId) throw crossProjectReference();
        const rows = allRows(id);
        const ctx = context(run);
        return { runId: id, sceneId: run.sceneId, sourceRevisionId: run.sourceRevisionId, sourceHash: run.sourceHash,
          contextEpoch: ctx.approvalEpoch, current: ctx.current, runStatus: run.status, total: rows.length,
          limit, offset, items: projections(run, rows).slice(offset as number, (offset as number) + (limit as number)) };
      })();
    },
    history(itemId: unknown, projectIdInput: unknown) {
      const projectId = assertValidOpaqueId(projectIdInput, "projectId"), item = getItem(itemId);
      if (item.projectId !== projectId) throw crossProjectReference();
      return sqlite.prepare(`SELECT id,action,payload_json AS payloadJson,status,review_note AS reviewNote,created_at AS createdAt
        FROM extraction_item_history WHERE project_id=? AND item_id=? ORDER BY rowid`).all(projectId, item.id).map((raw) => {
          const row = raw as { id: string; action: string; payloadJson: string; status: string; reviewNote: string; createdAt: string }; return { ...row, payload: JSON.parse(row.payloadJson), payloadJson: undefined };
        });
    },
    approve(runId: unknown, input: unknown) {
      const id = assertValidOpaqueId(runId, "runId");
      if (!input || typeof input !== "object" || Array.isArray(input)) throw badRequest("Approval request must be an object.");
      const body = input as Record<string, unknown>;
      if (Object.keys(body).some(key => !["projectId", "expectedContextEpoch", "sourceRevisionId", "sourceHash", "items", "idempotencyKey"].includes(key))) {
        throw badRequest("Unsupported approval field.");
      }
      const projectId = assertValidOpaqueId(body.projectId, "projectId");
      const sourceRevisionId = assertValidOpaqueId(body.sourceRevisionId, "sourceRevisionId");
      const key = assertValidOpaqueId(body.idempotencyKey, "idempotencyKey");
      const expected = body.expectedContextEpoch as number;
      if (!Number.isSafeInteger(expected) || expected < 0) throw badRequest("expectedContextEpoch is required.");
      if (typeof body.sourceHash !== "string" || !/^[a-f0-9]{64}$/.test(body.sourceHash)) throw badRequest("sourceHash is required.");
      if (!Array.isArray(body.items) || !body.items.length || body.items.length > 100) throw badRequest("Select between one and 100 proposals.");
      const selection = new Map<string, string>();
      for (const item of body.items) {
        if (!item || typeof item !== "object" || Array.isArray(item) || Object.keys(item).some(key => key !== "proposalId" && key !== "reviewToken")) {
          throw badRequest("Each selected proposal requires its review token.");
        }
        const proposalId = assertValidOpaqueId(item.proposalId, "proposalId");
        if (selection.has(proposalId) || typeof item.reviewToken !== "string" || !/^[a-f0-9]{64}$/.test(item.reviewToken)) {
          throw badRequest("Select distinct proposals with valid review tokens.");
        }
        selection.set(proposalId, item.reviewToken);
      }
      const requestHash = hash(JSON.stringify({ id, projectId, sourceRevisionId, sourceHash: body.sourceHash,
        expected, items: [...selection].sort(([a], [b]) => a.localeCompare(b)) }));
      return runImmediateTransaction(sqlite, () => {
        const prior = repo.getIdempotencyRequest(projectId, approvalScope, key);
        if (prior) {
          if (prior.requestHash !== requestHash || prior.status !== "completed" || !prior.responseJson) throw idempotencyConflict();
          return JSON.parse(prior.responseJson) as ApprovalReceipt;
        }
        const run = getRun(id);
        if (run.projectId !== projectId) throw crossProjectReference();
        const ctx = context(run);
        if (!ctx.project) throw notFound("Project was not found.");
        if (!ctx.sourceCurrent || run.sourceRevisionId !== sourceRevisionId || run.sourceHash !== body.sourceHash) {
          throw new AppServiceError({ code: "SOURCE_REVISION_STALE", status: 409, message: "Approval requires the current saved source revision and its exact hash." });
        }
        if (ctx.project.contextEpoch !== expected) throw contextStale(expected, ctx.project.contextEpoch);
        if (!ctx.current) throw contextStale(ctx.approvalEpoch, ctx.project.contextEpoch);
        if (run.status !== "completed") throw stateConflict("Complete extraction before approving proposals.");

        const spans = coverage(run);
        const views = new Map(projections(run, allRows(id)).map(item => [item.proposalId, item]));
        const selected = [...selection].map(([proposalId, reviewToken]) => {
          const item = views.get(proposalId);
          if (!item) throw notFound("A selected proposal was not found in this run.");
          if (item.storedStatus !== "pending" || item.reviewToken !== reviewToken) throw stateConflict("A proposal changed since it was selected. Refresh and select it again.");
          return item;
        });
        for (const item of selected) {
          if (item.blockers.includes("Invalid evidence")) throw new AppServiceError({ code: "INVALID_EVIDENCE", status: 422, message: "Proposal evidence must match the saved UTF-16 quote and completed coverage." });
          if (item.blockers.includes("Cross-project reference")) throw crossProjectReference();
          if (item.blockers.includes("Dependency cycle")) throw new AppServiceError({ code: "DEPENDENCY_CYCLE", status: 422, message: "Proposal dependencies contain a cycle." });
          if (item.blockers.some(note => note.startsWith("Dependency ") || note === "Missing dependency") ||
              item.dependencyGroup.some(dependency => !selection.has(dependency))) {
            throw dependencyError("Select every required pending dependency or use its current approved version.");
          }
          if (item.blockers.some(note => /interval conflict|preceding interval|canon needs review/i.test(note))) {
            throw new AppServiceError({ code: "CANON_INTERVAL_CONFLICT", status: 409, message: "A proposal conflicts with existing canon intervals.", details: { blockers: item.blockers } });
          }
          if (!item.approvalAvailable) throw stateConflict("Resolve the selected proposal's blockers before approving.", { blockers: item.blockers });
        }

        const canon = createCanonRepository(sqlite, projectId);
        const approved = approvedVersions(run);
        const heads = new Map(canon.listHeadVersions().map(head => [head.id, head]));
        const ordinals = canon.getWorldOrdinals();
        const sideActions: Array<"approve_passage" | "acknowledge_diagnostic"> = [];
        if (selected.some(item => item.kind === "summary")) sideActions.push("approve_passage");
        if (selected.some(item => item.kind === "contradiction")) sideActions.push("acknowledge_diagnostic");
        function versionReference(proposalId: string): VersionReference {
          const canonicalId = resolveAlias(proposalId, spans);
          const existing = approved.get(canonicalId);
          if (existing) return existing;
          const pending = views.get(canonicalId);
          if (!pending || !selection.has(canonicalId) || !canonicalKind(pending.kind)) throw dependencyError("A dependency must produce a current canon version.");
          return { operationId: pending.id };
        }
        const operations: CanonOperation[] = [];
        const closing = new Set<string>();
        for (const item of selected) {
          if (!canonicalKind(item.kind)) continue;
          const references = dependencies(item.payload, spans).map(versionReference);
          const fact = proposalFact(item.payload, run.sourceRevisionId, references, knowledgeTarget(item.payload, versionReference));
          const previousId = item.payload.payload.replaces_version_id;
          if (typeof previousId === "string") {
            const previous = heads.get(previousId);
            if (!previous || closing.has(previousId)) throw new AppServiceError({
              code: "CANON_INTERVAL_CONFLICT", status: 409, message: "Select at most one closure of each current preceding interval.",
            });
            closing.add(previousId);
            operations.push(closeInterval(previous, fact, ordinals, {
              dependencies: canon.listDependencies(previousId),
              evidence: canon.listEvidence(previousId),
              participants: canon.listParticipants(previousId),
            }));
          }
          operations.push({ op: "create", operationId: item.id, fact });
        }
        const diagnosticVersions = selected.filter(item => item.kind === "contradiction")
          .flatMap(item => item.payload.payload.related_version_ids as string[]);
        passageService.assertDependencies(projectId, diagnosticVersions);
        const commit = createCanonService(sqlite).commitApproval({
          projectId, expectedContextEpoch: expected, idempotencyKey: `approval_${randomUUID()}`,
          message: "Approve reviewed extraction proposals", operations,
        }, sideActions);
        const versionIds = new Map(commit.heads.flatMap(head => head.operationId ? [[head.operationId, head.versionId] as const] : []));
        const reviewedAt = new Date().toISOString();
        const update = sqlite.prepare(`UPDATE extraction_items SET status='approved', approved_commit_id=?, reviewed_at=?
          WHERE id=? AND project_id=? AND run_id=? AND status='pending'`);
        const insertHistory = sqlite.prepare(`INSERT INTO extraction_item_history
          (id,project_id,item_id,action,payload_json,status,review_note,created_at) VALUES (?,?,?,'approved',?,'approved',?,?)`);
        const items = selected.map(item => {
          const action = item.kind === "summary" ? "approve_passage" : item.kind === "contradiction" ? "acknowledge_diagnostic" : "approve";
          const commitId = commit.approvalCommits?.[action];
          if (!commitId) throw new Error("Missing approval commit receipt.");
          const versionId = versionIds.get(item.id) ?? null;
          const dependencyIds = canonicalKind(item.kind) ? [] : dependencies(item.payload, spans).map(proposalId => {
            const reference = versionReference(proposalId);
            const version = typeof reference === "string" ? reference : versionIds.get(reference.operationId);
            if (!version) throw dependencyError("No approved version was produced for a required proposal.");
            return version;
          });
          const passageId = item.kind === "summary" ? passageService.approveExtractedSummary(summaryInput(run, item.payload), dependencyIds) : null;
          if (item.kind === "contradiction") passageService.assertDependencies(projectId, dependencyIds);
          if (update.run(commitId, reviewedAt, item.id, projectId, id).changes !== 1) throw stateConflict("Proposal changed during approval.");
          const result = { itemId: item.id, proposalId: item.proposalId, commitId, versionId, passageId };
          insertHistory.run(`hist_${randomUUID()}`, projectId, item.id, JSON.stringify({ ...item.payload,
            approval: { ...result, contextEpoch: commit.contextEpoch } }), item.reviewNote, reviewedAt);
          return result;
        });
        const result: ApprovalReceipt = { runId: id, commitId: commit.commitId, canonRevision: commit.canonRevision, contextEpoch: commit.contextEpoch, items };
        repo.insertCompletedIdempotencyRequest({ projectId, scope: approvalScope, key, requestHash, responseCode: 200, responseJson: JSON.stringify(result) });
        return result;
      });
    },
    review(itemId: unknown, input: unknown) {
      if (!input || typeof input !== "object" || Array.isArray(input)) throw badRequest("Review request must be an object.");
      const body = input as Record<string, unknown>;
      if (Object.keys(body).some((key) => !["projectId", "action", "expectedContextEpoch", "expectedItemStatus", "expectedReviewToken", "editedPayload", "reviewNote", "idempotencyKey"].includes(key))) throw badRequest("Unsupported review field.");
      const projectId = assertValidOpaqueId(body.projectId, "projectId"), key = assertValidOpaqueId(body.idempotencyKey, "idempotencyKey");
      const id = assertValidOpaqueId(itemId, "itemId"), action = body.action;
      if (action !== "review" && action !== "edit" && action !== "reject") throw badRequest("Choose review, edit or reject. Use group approval to approve proposals.");
      if (!Number.isSafeInteger(body.expectedContextEpoch) || (body.expectedContextEpoch as number) < 0) throw badRequest("expectedContextEpoch is required.");
      if (typeof body.expectedReviewToken !== "string" || !/^[a-f0-9]{64}$/.test(body.expectedReviewToken)) throw badRequest("expectedReviewToken is required.");
      if (typeof body.expectedItemStatus !== "string") throw badRequest("expectedItemStatus is required.");
      const note = body.reviewNote ?? "";
      if (typeof note !== "string" || note.length > 4000 || note.includes("\0")) throw badRequest("Review note is invalid.");
      if ((action === "edit") !== (body.editedPayload !== undefined)) throw badRequest("Only an edit accepts editedPayload.");
      const requestHash = hash(JSON.stringify({ id, ...body }));
      return runImmediateTransaction(sqlite, () => {
        const prior = repo.getIdempotencyRequest(projectId, "proposal_review", key);
        if (prior) { if (prior.requestHash !== requestHash || prior.status !== "completed" || !prior.responseJson) throw idempotencyConflict(); return JSON.parse(prior.responseJson); }
        const row = getItem(id);
        if (row.projectId !== projectId) throw crossProjectReference();
        const run = getRun(row.runId), ctx = context(run);
        if (!ctx.project) throw notFound("Project was not found.");
        if (ctx.project.contextEpoch !== body.expectedContextEpoch) throw contextStale(body.expectedContextEpoch as number, ctx.project.contextEpoch);
        if (row.status !== body.expectedItemStatus || token(row) !== body.expectedReviewToken) throw stateConflict("Proposal changed since it was loaded. Refresh the inbox.");
        if (!["pending", "needs_resolution", "stale"].includes(row.status)) throw stateConflict("This proposal is already closed.");
        if (action !== "reject" && (!ctx.current || run.status !== "completed")) throw contextStale(run.contextEpoch, ctx.project.contextEpoch);
        const payload = action === "edit" ? body.editedPayload as Proposal : JSON.parse(row.payloadJson) as Proposal;
        if (action === "edit" && (!payload || payload.proposal_id !== row.proposalId || payload.kind !== row.kind)) throw badRequest("Proposal identity and kind cannot be changed.");
        const problems = assess(run, payload, ctx, coverage(run));
        if (action === "edit" && problems.includes("Invalid proposal schema")) throw badRequest("Edited proposal does not match the extraction schema.");
        if (action === "edit" && problems.includes("Invalid evidence")) throw badRequest("Edited evidence must match the pinned source and coverage.");
        if (action === "edit" && problems.includes("Cross-project reference")) throw crossProjectReference();
        const all = allRows(run.id).map((candidate) => candidate.id === row.id ? { ...candidate, payloadJson: JSON.stringify(payload), status: problems.length ? "needs_resolution" : "pending" } : candidate);
        const assessed = projections(run, all).find((candidate) => candidate.id === row.id)!;
        if (action === "edit" && assessed.blockers.includes("Dependency cycle")) throw badRequest("Proposal dependencies cannot contain a cycle.");
        const status = action === "reject" ? "rejected" : action === "review" ? row.status : problems.length ? "needs_resolution" : "pending";
        const payloadJson = JSON.stringify(payload), reviewedAt = new Date().toISOString();
        if (!sqlite.prepare("SELECT 1 FROM extraction_item_history WHERE item_id=? LIMIT 1").get(id)) sqlite.prepare(`INSERT INTO extraction_item_history (id,project_id,item_id,action,payload_json,status,review_note) VALUES (?,?,?,'submitted',?,?,?)`).run(`hist_${randomUUID()}`, projectId, id, row.payloadJson, row.status, row.reviewNote);
        sqlite.prepare("UPDATE extraction_items SET payload_json=?,status=?,review_note=?,reviewed_at=? WHERE id=? AND project_id=?").run(payloadJson, status, action === "review" ? row.reviewNote : note, reviewedAt, id, projectId);
        sqlite.prepare("INSERT INTO extraction_item_history (id,project_id,item_id,action,payload_json,status,review_note,created_at) VALUES (?,?,?,?,?,?,?,?)")
          .run(`hist_${randomUUID()}`, projectId, id, action === "review" ? "reviewed" : action === "edit" ? "edited" : "rejected", payloadJson, status, note, reviewedAt);
        const result = { itemId: id, status, reviewToken: token(getItem(id)), reviewedAt };
        repo.insertCompletedIdempotencyRequest({ projectId, scope: "proposal_review", key, requestHash, responseCode: 200, responseJson: JSON.stringify(result) });
        return result;
      });
    },
  };
}
