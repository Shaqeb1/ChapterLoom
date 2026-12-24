import { createHash } from "node:crypto";
import type Database from "better-sqlite3";
import { runImmediateTransaction } from "../db/connection.ts";
import { parseCanonCommand, parseCanonFact, type CanonFact, type CanonOperation, type VersionReference } from "../domain/canon-command.ts";
import { findCanonIntervalConflicts } from "../domain/canon-intervals.ts";
import { getCanonPredicate } from "../domain/canon-predicates.ts";
import {
  AppServiceError,
  badRequest,
  contextStale,
  crossProjectReference,
  idempotencyConflict,
  invalidChronology,
  notFound,
} from "../domain/errors.ts";
import { compareBoundaryPositions, type BoundaryPosition } from "../domain/hierarchy.ts";
import { createOpaqueId, type EntityKind } from "../domain/ids.ts";
import { createCanonRepository, type CanonHead } from "../repositories/canon-repository.ts";
import { createManuscriptRepository } from "../repositories/manuscript-repository.ts";
import { createProvenanceRepository } from "../repositories/provenance-repository.ts";

const commitScope = "canon_commit";

interface CanonCommitResult {
  commitId: string;
  canonRevision: number;
  contextEpoch: number;
  heads: Array<CanonHead & { operationId?: string }>;
}

type ApprovalAction = "approve" | "approve_passage" | "acknowledge_diagnostic";
type ApprovalCommits = Partial<Record<ApprovalAction, string>>;

interface Change {
  head: CanonHead;
  operationId?: string;
  previousVersionId: string | null;
  fact?: CanonFact;
}

interface VersionWrite {
  head: CanonHead;
  fact: CanonFact;
  targetVersionId: string | null;
  dependencyIds: string[];
}

function evidenceError(message: string): AppServiceError {
  return new AppServiceError({ code: "INVALID_EVIDENCE", status: 422, message });
}

function dependencyError(message: string): AppServiceError {
  return new AppServiceError({ code: "DEPENDENCY_UNRESOLVED", status: 422, message });
}

function dependencyCycle(): AppServiceError {
  return new AppServiceError({ code: "DEPENDENCY_CYCLE", status: 422, message: "Canon dependencies contain a cycle." });
}

// Return dependencies first. The explicit stack also handles long persisted dependency chains.
function orderDependencies(roots: Iterable<string>, dependenciesOf: (id: string) => string[]): string[] {
  const ordered: string[] = [];
  const done = new Set<string>();
  const visiting = new Set<string>();
  for (const root of roots) {
    const stack = [{ id: root, expanded: false }];
    while (stack.length) {
      const { id, expanded } = stack.pop()!;
      if (done.has(id)) continue;
      if (expanded) {
        visiting.delete(id);
        done.add(id);
        ordered.push(id);
      } else {
        if (visiting.has(id)) throw dependencyCycle();
        visiting.add(id);
        stack.push({ id, expanded: true });
        for (const dependency of dependenciesOf(id)) stack.push({ id: dependency, expanded: false });
      }
    }
  }
  return ordered;
}

export function createCanonService(sqlite: Database.Database) {
  const manuscript = createManuscriptRepository(sqlite);
  const provenance = createProvenanceRepository(sqlite);

  function commit(input: unknown, approvalActions?: Exclude<ApprovalAction, "approve">[]): CanonCommitResult & { approvalCommits?: ApprovalCommits } {
      const command = parseCanonCommand(input, approvalActions !== undefined);
      if (!command.operations.length && !approvalActions?.length) throw badRequest("Approval must produce a canon or review receipt.");
      const { projectId, expectedContextEpoch, idempotencyKey, message, operations } = command;
      const requestHash = createHash("sha256").update(JSON.stringify(approvalActions ? { command, approvalActions } : command)).digest("hex");

      return runImmediateTransaction(sqlite, () => {
        const project = manuscript.getActiveProject(projectId);
        if (!project) throw notFound("Project was not found.", { projectId });

        const receipt = manuscript.getIdempotencyRequest(projectId, commitScope, idempotencyKey);
        if (receipt) {
          if (receipt.requestHash !== requestHash || receipt.status !== "completed" || !receipt.responseJson) {
            throw idempotencyConflict();
          }
          return JSON.parse(receipt.responseJson) as CanonCommitResult;
        }

        const repo = createCanonRepository(sqlite, projectId);
        if (repo.hasCommitKey(idempotencyKey)) {
          throw idempotencyConflict("This canon commit key already exists and its request receipt is unavailable.");
        }
        if (project.contextEpoch !== expectedContextEpoch) throw contextStale(expectedContextEpoch, project.contextEpoch);

        function owned<T extends { projectId: string }>(record: T | undefined, label: string): T {
          if (!record) throw notFound(`${label} was not found.`);
          if (record.projectId !== projectId) throw crossProjectReference(`${label} belongs to a different project.`);
          return record;
        }

        const byOperationId = new Map<string, string>();
        const operatedLogicalIds = new Set<string>();

        function prepareChange(operation: CanonOperation): Change {
          if (operation.op === "create") {
            return {
              head: { logicalId: createOpaqueId("fact"), versionId: createOpaqueId("cv"), versionNo: 1, lifecycle: "active", freshness: "valid" },
              operationId: operation.operationId,
              previousVersionId: null,
              fact: operation.fact,
            };
          }
          const { logicalId, baseVersionId } = operation;
          if (operatedLogicalIds.has(logicalId)) throw badRequest("Each logical fact may be changed once per commit.");
          operatedLogicalIds.add(logicalId);
          const current = repo.getHead(logicalId);
          if (!current) {
            if (repo.logicalIdExistsElsewhere(logicalId)) throw crossProjectReference("Canon fact belongs to a different project.");
            throw notFound("Canon fact was not found.");
          }
          if (current.versionId !== baseVersionId) {
            owned(repo.getVersion(baseVersionId), "Base canon version");
            throw new AppServiceError({
              code: "CANON_HEAD_CONFLICT", status: 409, message: "The base version is no longer the current head.",
              details: { logicalId, currentVersionId: current.versionId },
            });
          }
          if (current.lifecycle === "retracted" && operation.op !== "append") {
            throw new AppServiceError({ code: "CANON_HEAD_CONFLICT", status: 409, message: "This canon fact is retracted." });
          }
          if (operation.op === "retract") {
            return { head: { ...current, lifecycle: "retracted" }, previousVersionId: current.versionId };
          }

          const stored = owned(repo.getVersion(current.versionId), "Base canon version");
          let fact: CanonFact;
          if (operation.op === "append") {
            fact = operation.fact;
            if (fact.kind !== stored.kind) throw badRequest("A new version must keep the logical fact's canon kind.");
          } else {
            const { projectId: _project, lifecycle: _lifecycle, freshness: _freshness, targetVersionId, valueJson, ...content } = stored;
            const previousEvidence = repo.listEvidence(current.versionId);
            const { provenance } = operation;
            const sourceRevisionId = provenance.sourceRevisionId === undefined ? stored.sourceRevisionId : provenance.sourceRevisionId;
            const evidence = provenance.evidence ?? previousEvidence;
            if ((stored.sourceRevisionId && !sourceRevisionId) || (previousEvidence.length && !evidence.length)) {
              throw evidenceError("Revalidation must preserve or replace the fact's source and evidence.");
            }
            fact = parseCanonFact({
              ...content,
              targetVersion: provenance.targetVersion ?? targetVersionId,
              value: JSON.parse(valueJson),
              sourceRevisionId,
              evidence,
              dependencies: provenance.dependencies ?? repo.listDependencies(current.versionId).filter((id) => id !== targetVersionId),
              participants: repo.listParticipants(current.versionId),
            });
          }
          return {
            head: { ...current, versionId: createOpaqueId("cv"), versionNo: repo.latestVersionNo(logicalId) + 1, lifecycle: "active", freshness: "valid" },
            operationId: operation.operationId,
            previousVersionId: current.versionId,
            fact,
          };
        }

        const changes = operations.map(prepareChange);
        const newFacts = new Map<string, CanonFact>();
        for (const { head, operationId, fact } of changes) {
          if (fact) newFacts.set(head.versionId, fact);
          if (!operationId) continue;
          if (byOperationId.has(operationId)) throw badRequest("Duplicate canon operation ID.");
          byOperationId.set(operationId, head.versionId);
        }

        function resolveReference(ref: VersionReference): string {
          if (typeof ref === "string") {
            owned(repo.getVersion(ref), "Referenced canon version");
            return ref;
          }
          const versionId = byOperationId.get(ref.operationId);
          if (!versionId) throw dependencyError("A version reference points to an unknown operation.");
          return versionId;
        }

        const ordinals = repo.getWorldOrdinals();
        const currentRevisions = new Map<string, NonNullable<ReturnType<typeof repo.getRevision>>>();
        function currentRevision(id: string) {
          const cached = currentRevisions.get(id);
          if (cached) return cached;
          const revision = owned(repo.getRevision(id), "Source revision");
          if (!revision.active || revision.currentRevisionId !== id) {
            throw new AppServiceError({ code: "SOURCE_REVISION_STALE", status: 409, message: "Canon evidence must refer to a current revision of an active scene." });
          }
          if (createHash("sha256").update(revision.proseText, "utf8").digest("hex") !== revision.contentHash) {
            throw evidenceError("The saved source does not match its recorded content hash.");
          }
          currentRevisions.set(id, revision);
          return revision;
        }

        function assertSources(fact: Pick<CanonFact, "sourceRevisionId" | "evidence">) {
          if (fact.sourceRevisionId) currentRevision(fact.sourceRevisionId);
          for (const span of fact.evidence) {
            const revision = currentRevision(span.sourceRevisionId);
            const { startUtf16, endUtf16, quote, contentHash } = span;
            const splitCharacter = (index: number) => /[\uDC00-\uDFFF]/.test(revision.proseText[index] ?? "");
            if (revision.contentHash !== contentHash || endUtf16 > revision.proseText.length ||
                splitCharacter(startUtf16) || splitCharacter(endUtf16) || revision.proseText.slice(startUtf16, endUtf16) !== quote) {
              throw evidenceError("Evidence hash or UTF-16 quotation does not match the saved source revision.");
            }
          }
        }

        function boundaryPosition(id: string): BoundaryPosition {
          const boundary = owned(repo.getBoundary(id), "Narrative boundary");
          if (boundary.seriesOrder === null) throw invalidChronology("A canon anchor must belong to the active manuscript.");
          return [boundary.seriesOrder, boundary.edge];
        }

        function ordinal(id: string): number {
          const value = ordinals.get(id);
          if (value === undefined) {
            owned(repo.getWorldPointOwner(id), "World-time point");
            throw invalidChronology("World-time point has no valid ordinal.");
          }
          return value;
        }

        function assertEntity(id: string | null, expectedKind?: EntityKind) {
          if (id === null) return;
          const entity = owned(manuscript.getAnyEntity(id), "Canon entity");
          if (entity.deletedAt !== null) throw notFound("Canon entity is archived.");
          if (expectedKind && entity.kind !== expectedKind) throw badRequest(`This canon predicate requires a ${expectedKind} entity.`);
        }

        const writes = new Map<string, VersionWrite>();
        for (const { head, fact } of changes) {
          if (!fact) continue;
          const policy = getCanonPredicate(fact.kind, fact.predicate);
          assertEntity(fact.subjectEntityId, policy?.subjectKind);
          assertEntity(fact.objectEntityId, policy?.objectKind);
          const participantKeys = new Set<string>();
          for (const participant of fact.participants) {
            assertEntity(participant.entityId);
            const key = JSON.stringify([participant.entityId, participant.role]);
            if (participantKeys.has(key)) throw badRequest("Duplicate canon event participant and role.");
            participantKeys.add(key);
          }
          const reveal = boundaryPosition(fact.revealBoundaryId);
          if (fact.hideBoundaryId && compareBoundaryPositions(reveal, boundaryPosition(fact.hideBoundaryId)) >= 0) {
            throw invalidChronology("A canon reveal boundary must precede its hide boundary.");
          }
          const from = fact.worldFromId === null ? null : ordinal(fact.worldFromId);
          if (fact.worldToId && (from === null || from >= ordinal(fact.worldToId))) {
            throw invalidChronology("A canon world start must precede its exclusive end.");
          }
          assertSources(fact);
          if (fact.sourceRevisionId && !fact.evidence.some(({ sourceRevisionId }) => sourceRevisionId === fact.sourceRevisionId)) {
            throw evidenceError("A pinned source revision requires evidence from that revision.");
          }

          const targetVersionId = fact.targetVersion === null ? null : resolveReference(fact.targetVersion);
          const dependencyIds = new Set(fact.dependencies.map(resolveReference));
          if (targetVersionId) {
            const target = newFacts.get(targetVersionId) ?? owned(repo.getVersion(targetVersionId), "Knowledge target");
            if (target.kind === "knowledge") throw dependencyError("Knowledge must target a fact or claim.");
            dependencyIds.add(targetVersionId);
          }
          writes.set(head.versionId, { head, fact, targetVersionId, dependencyIds: [...dependencyIds] });
        }

        const insertOrder = orderDependencies(writes.keys(), (id) => writes.get(id)?.dependencyIds ?? []);
        let canonRevision = Math.max(project.canonRevision, repo.latestCommitRevision()) + 1;
        const commitId = createOpaqueId("cmt");
        const action = approvalActions
          ? operations.length ? "approve" : approvalActions[0]
          : operations.every((operation) => operation.op === operations[0].op) ? operations[0].op : "edit";
        repo.insertCommit(commitId, canonRevision, action, message, idempotencyKey);
        for (const id of insertOrder) {
          const write = writes.get(id);
          if (!write) continue;
          const { head, fact, targetVersionId, dependencyIds } = write;
          repo.insertVersion(head, fact, targetVersionId, commitId);
          for (const span of fact.evidence) repo.insertEvidence(createOpaqueId("ev"), id, span);
          for (const dependencyId of dependencyIds) repo.insertDependency(id, dependencyId);
          for (const participant of fact.participants) repo.insertParticipant(id, participant);
        }
        for (const { head } of changes) repo.writeHead(head, commitId);
        provenance.invalidateCanonVersions(projectId, changes.flatMap(({ previousVersionId }) => previousVersionId ?? []), commitId);

        // Check exact references in the resulting snapshot, including changes made by this command.
        orderDependencies(writes.keys(), (id) => {
          const version = owned(repo.getVersion(id), "Referenced canon version");
          if (version.lifecycle !== "active" || version.freshness !== "valid") {
            throw dependencyError("A dependency must refer to the current active and fresh canon version.");
          }
          if (!writes.has(id)) {
            assertSources({ sourceRevisionId: version.sourceRevisionId, evidence: repo.listEvidence(id) });
          }
          const dependencies = repo.listDependencies(id);
          if (version.targetVersionId && !dependencies.includes(version.targetVersionId)) dependencies.push(version.targetVersionId);
          return dependencies;
        });

        if (writes.size) {
          const conflicts = findCanonIntervalConflicts(manuscript.listValidCanonHeadWorldIntervals(projectId), ordinals, (interval) => writes.has(interval.id));
          if (conflicts.length) {
            throw new AppServiceError({
              code: "CANON_INTERVAL_CONFLICT", status: 409,
              message: "Canon intervals overlap within the same value or membership slot.", details: { conflicts },
            });
          }
        }

        const approvalCommits: ApprovalCommits = {};
        if (approvalActions) {
          approvalCommits[action as ApprovalAction] = commitId;
          for (const sideAction of approvalActions) {
            if (sideAction === action) continue;
            const id = createOpaqueId("cmt");
            repo.insertCommit(id, ++canonRevision, sideAction, message, id);
            approvalCommits[sideAction] = id;
          }
        }
        const contextEpoch = repo.advanceProject(canonRevision);
        const result = {
          commitId, canonRevision, contextEpoch,
          heads: changes.map(({ head, operationId }) => operationId ? { ...head, operationId } : head),
          ...(approvalActions ? { approvalCommits } : {}),
        };
        manuscript.insertCompletedIdempotencyRequest({
          projectId, scope: commitScope, key: idempotencyKey, requestHash, responseCode: 201, responseJson: JSON.stringify(result),
        });
        return result;
      });
  }
  return {
    commit(input: unknown): CanonCommitResult { return commit(input); },
    commitApproval(input: unknown, sideActions: Exclude<ApprovalAction, "approve">[]) {
      return commit(input, sideActions);
    },
  };
}
