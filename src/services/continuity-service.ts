import { createHash } from "node:crypto";
import type Database from "better-sqlite3";
import { runImmediateTransaction } from "../db/connection.ts";
import { findCanonIntervalConflicts } from "../domain/canon-intervals.ts";
import { dependencyEligibleVersions } from "../domain/dependency-eligibility.ts";
import { badRequest, contextStale, idempotencyConflict, notFound } from "../domain/errors.ts";
import { compareBoundaryPositions, type BoundaryPosition } from "../domain/hierarchy.ts";
import { assertValidOpaqueId, createOpaqueId } from "../domain/ids.ts";
import { canonDependencyEdges } from "../domain/scene-state.ts";
import { createCanonRepository } from "../repositories/canon-repository.ts";
import { createManuscriptRepository } from "../repositories/manuscript-repository.ts";
import { createPassageRepository } from "../repositories/passage-repository.ts";
import { createProvenanceRepository } from "../repositories/provenance-repository.ts";
import { readCanonCatalog, type CanonCatalogItem } from "./canon-catalog-service.ts";
import { createPassageService, type AuthorPassage } from "./passage-service.ts";

interface SourcePin {
  sceneId: string;
  revisionId: string;
  currentRevisionId: string | null;
}

export interface ContinuityDependency {
  previous: { id: string; label: string };
  candidate: { id: string; label: string } | null;
  knowledgeTarget: boolean;
}

export type ContinuityEntry = {
  kind: "canon";
  item: CanonCatalogItem;
  sources: SourcePin[];
  reasons: string[];
  dependencies: ContinuityDependency[];
  canRevalidate: boolean;
} | {
  kind: "passage";
  item: AuthorPassage;
  source: SourcePin;
  reasons: string[];
  dependencies: ContinuityDependency[];
  canRevalidate: boolean;
};

interface Diagnostic {
  id: string;
  kind: "interval_overlap" | "opposing_claims";
  reason: string;
  versions: Array<{ id: string; label: string }>;
  acknowledged: boolean;
}

function diagnosticId(input: unknown) {
  return `diag_${createHash("sha256").update(JSON.stringify(input)).digest("hex")}`;
}

function label(fact: Pick<CanonCatalogItem["fact"], "kind" | "predicate" | "value">) {
  return [fact.predicate || fact.kind, ...Object.values(fact.value)].join(" · ");
}

function position(boundary: ReturnType<ReturnType<typeof createCanonRepository>["getBoundary"]>): BoundaryPosition | null {
  return boundary?.seriesOrder == null ? null : [boundary.seriesOrder, boundary.edge];
}

export function createContinuityService(sqlite: Database.Database) {
  const manuscript = createManuscriptRepository(sqlite);
  const provenance = createProvenanceRepository(sqlite);

  function getProject(projectId: string) {
    const project = manuscript.getActiveProject(projectId);
    if (!project) throw notFound("Project was not found.");
    return project;
  }

  function acknowledgement(projectId: string, id: string) {
    return sqlite.prepare<[string, string], { commitId: string; canonRevision: number }>(`
      SELECT id AS commitId, revision AS canonRevision FROM canon_commits
      WHERE project_id=? AND idempotency_key=? AND action='acknowledge_diagnostic'
    `).get(projectId, id);
  }

  function snapshot(projectId: string) {
    const canon = createCanonRepository(sqlite, projectId);
    const heads = canon.listHeadVersions();
    const catalog = readCanonCatalog(sqlite, projectId);
    const versions = new Map(catalog.items.map(item => [item.versionId, item]));
    const byLogicalId = new Map(catalog.items.map(item => [item.logicalId, item]));
    const ordinals = canon.getWorldOrdinals();
    const unavailable = new Set(provenance.listUnavailableCanonSources(projectId, null));
    const boundaries = new Map<string, BoundaryPosition | null>();
    function boundary(id: string) {
      if (!boundaries.has(id)) boundaries.set(id, position(canon.getBoundary(id)));
      return boundaries.get(id)!;
    }
    const sources = new Map<string, SourcePin>();
    function source(id: string) {
      if (!sources.has(id)) {
        const row = manuscript.getAnySceneRevisionById(id);
        const revision = canon.getRevision(id);
        if (row?.projectId === projectId) {
          sources.set(id, { sceneId: row.sceneId, revisionId: id, currentRevisionId: revision?.active ? revision.currentRevisionId : null });
        }
      }
      return sources.get(id);
    }

    const activeEntities = new Set(canon.listActiveEntityIds());
    const rootReasons = new Map<string, string[]>();
    const anchorsInvalid = new Set<string>();
    for (const item of catalog.items) {
      const { fact, versionId } = item;
      const reasons: string[] = [];
      const pins = new Set([fact.sourceRevisionId, ...fact.evidence.map(span => span.sourceRevisionId)].filter((id): id is string => id !== null));
      const currentPins = [...pins].map(source);
      if (currentPins.some(pin => !pin?.currentRevisionId)) reasons.push("A source scene is archived or unavailable.");
      if (currentPins.some(pin => pin?.currentRevisionId && pin.currentRevisionId !== pin.revisionId)) reasons.push("The saved scene revision changed after the evidence was recorded.");
      if (unavailable.has(versionId) && !reasons.length) reasons.push("The source revision or its evidence is unavailable.");
      const reveal = boundary(fact.revealBoundaryId);
      const hide = fact.hideBoundaryId ? boundary(fact.hideBoundaryId) : null;
      if (!reveal || (fact.hideBoundaryId && (!hide || compareBoundaryPositions(reveal, hide) >= 0))) {
        reasons.push("A reveal or hide boundary is unavailable or out of order. Review its anchors in Canon.");
        anchorsInvalid.add(versionId);
      }
      if ([fact.subjectEntityId, fact.objectEntityId, ...fact.participants.map(row => row.entityId)]
        .some(id => id !== null && !activeEntities.has(id))) {
        reasons.push("A referenced entity or participant is archived. Review the fact in Canon.");
        anchorsInvalid.add(versionId);
      }
      rootReasons.set(versionId, reasons);
    }
    const edges = canonDependencyEdges(heads, canon.listHeadDependencies());
    const ready = dependencyEligibleVersions(new Set(heads.filter(head =>
      head.lifecycle === "active" && head.freshness === "valid" && !rootReasons.get(head.id)?.length,
    ).map(head => head.id)), edges);
    const historicalVersion = sqlite.prepare<[string, string], {
      logicalId: string; kind: CanonCatalogItem["fact"]["kind"]; predicate: string; valueJson: string;
    }>(`SELECT logical_id AS logicalId, kind, predicate, value_json AS valueJson
      FROM canon_versions WHERE project_id=? AND id=?`);
    function dependency(id: string, knowledgeTarget: boolean): ContinuityDependency {
      const previous = versions.get(id);
      const historical = previous ? undefined : historicalVersion.get(projectId, id);
      const logicalId = previous?.logicalId ?? historical?.logicalId;
      const current = logicalId ? byLogicalId.get(logicalId) : undefined;
      const previousLabel = previous ? label(previous.fact) : historical
        ? label({ ...historical, value: JSON.parse(historical.valueJson) }) : id;
      return {
        knowledgeTarget,
        previous: { id, label: previousLabel },
        candidate: current && ready.has(current.versionId) ? { id: current.versionId, label: label(current.fact) } : null,
      };
    }
    function addDependencyReasons(dependencies: ContinuityDependency[], reasons: string[]) {
      if (dependencies.some(row => row.candidate?.id !== row.previous.id)) {
        reasons.push("An exact canon dependency was replaced, retracted or needs review. Review the listed versions.");
      }
    }
    const entries: ContinuityEntry[] = [];
    for (const item of catalog.items) {
      if (item.lifecycle !== "active" || ready.has(item.versionId)) continue;
      const { fact } = item;
      const dependencies = [...new Set([...fact.dependencies, ...(fact.targetVersion ? [fact.targetVersion] : [])])]
        .map(id => dependency(id, id === fact.targetVersion));
      const reasons = [...rootReasons.get(item.versionId) ?? []];
      addDependencyReasons(dependencies, reasons);
      if (!reasons.length) reasons.push("This version was marked stale and needs explicit review.");
      const pins = [...new Set([fact.sourceRevisionId, ...fact.evidence.map(span => span.sourceRevisionId)])]
        .flatMap(id => { const pin = id && source(id); return pin ? [pin] : []; });
      entries.push({
        kind: "canon", item, reasons, sources: pins, dependencies,
        canRevalidate: !anchorsInvalid.has(item.versionId) && pins.every(pin => pin.currentRevisionId !== null) &&
          dependencies.every(row => row.candidate !== null),
      });
    }
    const superseded = new Set(sqlite.prepare<[string, string], string>(`
      SELECT message FROM canon_commits WHERE project_id=? AND action='retire_passage'
      UNION ALL
      SELECT json_extract(CASE WHEN json_valid(message) THEN message END, '$.replacesPassageId')
      FROM canon_commits WHERE project_id=? AND action='approve_passage'
    `).pluck().all(projectId, projectId));
    const passageSources = createPassageRepository(sqlite, projectId).sources();
    for (const item of createPassageService(sqlite).list(projectId).passages) {
      if (item.approval !== "approved" || superseded.has(item.id)) continue;
      const pin = source(item.sourceRevisionId);
      if (!pin) continue;
      const reasons: string[] = [];
      if (!pin.currentRevisionId) reasons.push("The source scene is archived or unavailable.");
      else if (pin.currentRevisionId !== pin.revisionId) reasons.push("The saved scene revision changed after the passage was approved.");
      let contributingActive = true;
      for (const src of passageSources.get(item.id) ?? []) {
        if (!src.active || !src.currentRevisionId) {
          contributingActive = false;
          if (!reasons.includes("A contributing scene is archived or unavailable.")) {
            reasons.push("A contributing scene is archived or unavailable.");
          }
        } else if (src.currentRevisionId !== src.sceneRevisionId) {
          if (!reasons.includes("A contributing scene revision changed after the passage was approved.")) {
            reasons.push("A contributing scene revision changed after the passage was approved.");
          }
        }
      }
      if (!item.sourceWorldExitId || item.worldThroughId !== item.sourceWorldExitId || item.coversThroughBoundaryId !== item.sourceExitId) {
        reasons.push("The passage's coverage differs from the source scene's current exit.");
      }
      const reveal = boundary(item.revealBoundaryId);
      const exit = item.sourceExitId ? boundary(item.sourceExitId) : null;
      const validReveal = reveal && exit && compareBoundaryPositions(reveal, exit) <= 0;
      if (!validReveal) reasons.push("The reveal boundary is unavailable or follows the current source exit. Review the passage in Passages.");
      const validPov = !item.povEntityId || activeEntities.has(item.povEntityId);
      if (!validPov) reasons.push("The viewpoint character is archived. Review the passage in Passages.");
      const dependencies = item.dependencyIds.map(id => dependency(id, false));
      addDependencyReasons(dependencies, reasons);
      if (!reasons.length && item.freshness === "valid") continue;
      if (!reasons.length) reasons.push("This passage was marked stale and needs review against its saved source.");
      entries.push({
        kind: "passage", item, reasons, source: pin, dependencies,
        canRevalidate: Boolean(pin.currentRevisionId && contributingActive && item.sourceWorldExitId && validReveal && validPov && dependencies.every(row => row.candidate)),
      });
    }

    const diagnostics: Diagnostic[] = [];
    const acknowledged = new Set(sqlite.prepare<[string], string>(
      "SELECT idempotency_key FROM canon_commits WHERE project_id=? AND action='acknowledge_diagnostic' AND idempotency_key LIKE 'diag_%'",
    ).pluck().all(projectId));
    function diagnostic(kind: Diagnostic["kind"], details: unknown, reason: string, versionIds: string[]) {
      const id = diagnosticId([projectId, kind, details]);
      diagnostics.push({ id, kind, reason, acknowledged: acknowledged.has(id),
        versions: versionIds.map(id => ({ id, label: label(versions.get(id)!.fact) })) });
    }
    for (const conflict of findCanonIntervalConflicts(
      manuscript.listValidCanonHeadWorldIntervals(projectId).filter(row => ready.has(row.id)), ordinals, () => true,
    )) {
      const bounds = conflict.intervals.map(row => `[${row.fromOrdinal}, ${row.toOrdinal ?? "open"})`).join(" and ");
      diagnostic("interval_overlap", conflict.intervals,
        `Approved ${conflict.predicate} intervals ${bounds} overlap in the same slot in world time.`,
        conflict.versionIds);
    }
    const claims = new Map<string, { true: CanonCatalogItem[]; false: CanonCatalogItem[] }>();
    for (const item of catalog.items) {
      if (item.fact.kind !== "proposition" || !ready.has(item.versionId)) continue;
      const { claim, truth } = item.fact.value;
      if (!claim || (truth !== "true" && truth !== "false")) continue;
      const key = claim.normalize("NFC").replace(/\s+/g, " ").trim();
      const group = claims.get(key) ?? { true: [], false: [] };
      group[truth].push(item);
      claims.set(key, group);
    }
    function window({ fact }: CanonCatalogItem) {
      return {
        from: fact.worldFromId === null ? null : ordinals.get(fact.worldFromId),
        to: fact.worldToId === null ? null : ordinals.get(fact.worldToId),
        reveal: boundary(fact.revealBoundaryId)!,
        hide: fact.hideBoundaryId ? boundary(fact.hideBoundaryId) : null,
      };
    }
    for (const group of claims.values()) for (const positive of group.true) for (const negative of group.false) {
      const a = window(positive), b = window(negative);
      if ((a.from ?? -Infinity) >= (b.to ?? Infinity) || (b.from ?? -Infinity) >= (a.to ?? Infinity) ||
          (a.hide && compareBoundaryPositions(b.reveal, a.hide) >= 0) || (b.hide && compareBoundaryPositions(a.reveal, b.hide) >= 0)) continue;
      const ids = [positive.versionId, negative.versionId];
      diagnostic("opposing_claims", [ids, a, b],
        "Two approved propositions use the same claim with opposite truth values. Their world intervals and reveal windows overlap. Check whether the distinction is intentional.", ids);
    }
    return { entries, diagnostics: diagnostics.sort((a, b) => Number(a.acknowledged) - Number(b.acknowledged) || a.id.localeCompare(b.id)) };
  }

  return {
    inspect(project: unknown, offset = 0, diagnosticOffset = 0) {
      const projectId = assertValidOpaqueId(project, "projectId");
      if (![offset, diagnosticOffset].every(value => Number.isSafeInteger(value) && value >= 0)) throw badRequest("Invalid continuity page.");
      const pageSize = 20;
      return sqlite.transaction(() => {
        const current = getProject(projectId);
        const { entries, diagnostics } = snapshot(projectId);
        return { contextEpoch: current.contextEpoch, pageSize, total: entries.length, diagnosticTotal: diagnostics.length,
          entries: entries.slice(offset, offset + pageSize), diagnostics: diagnostics.slice(diagnosticOffset, diagnosticOffset + pageSize) };
      })();
    },
    acknowledge(input: Record<string, unknown>) {
      if (Object.keys(input).some(key => key !== "projectId" && key !== "diagnosticId" && key !== "expectedContextEpoch")) {
        throw badRequest("Unsupported diagnostic acknowledgement field.");
      }
      const projectId = assertValidOpaqueId(input.projectId, "projectId");
      const id = assertValidOpaqueId(input.diagnosticId, "diagnosticId");
      const expected = input.expectedContextEpoch as number;
      if (!/^diag_[a-f0-9]{64}$/.test(id) || !Number.isSafeInteger(expected) || expected < 0) throw badRequest("Provide a diagnostic and its context epoch.");
      return runImmediateTransaction(sqlite, () => {
        const current = getProject(projectId);
        const prior = acknowledgement(projectId, id);
        if (prior) return { ...prior, contextEpoch: current.contextEpoch };
        if (current.contextEpoch !== expected) throw contextStale(expected, current.contextEpoch);
        const diagnostic = snapshot(projectId).diagnostics.find(item => item.id === id);
        if (!diagnostic) throw notFound("This diagnostic is no longer present.");
        const canon = createCanonRepository(sqlite, projectId);
        if (canon.hasCommitKey(id)) throw idempotencyConflict();
        const canonRevision = Math.max(current.canonRevision, canon.latestCommitRevision()) + 1;
        const commitId = createOpaqueId("cmt");
        canon.insertCommit(commitId, canonRevision, "acknowledge_diagnostic",
          JSON.stringify({ kind: diagnostic.kind, relatedVersionIds: diagnostic.versions.map(row => row.id) }), id);
        return { commitId, canonRevision, contextEpoch: canon.advanceProject(canonRevision, false) };
      });
    },
  };
}
