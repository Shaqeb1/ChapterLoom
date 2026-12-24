import { parseCanonFact, type CanonFact, type CanonOperation, type VersionReference } from "./canon-command.ts";
import { canonSlotKey } from "./canon-intervals.ts";
import { getCanonPredicate } from "./canon-predicates.ts";
import { AppServiceError, badRequest } from "./errors.ts";
import type { CanonHeadVersion } from "../repositories/canon-repository.ts";

export interface Proposal {
  proposal_id: string;
  kind: string;
  audience: unknown;
  payload: Record<string, unknown>;
  evidence: Array<{ revision_id: string; sha256: string; start_utf16: number; end_utf16: number; quote: string }>;
  depends_on: string[];
  effective: Record<string, unknown> | null;
}

function entity(input: unknown) {
  return (input as { entity_id?: string } | null)?.entity_id ?? null;
}

export function proposalFact(proposal: Proposal, sourceRevisionId: string, dependencies: VersionReference[], targetVersion?: VersionReference) {
  const { kind, payload, effective } = proposal;
  const policy = getCanonPredicate(kind, String(payload.predicate));
  const content = (() => {
    switch (kind) {
      case "state":
        return { predicate: payload.attribute, subjectEntityId: entity(payload.entity), value: { value: payload.value } };
      case "relationship":
        return {
          predicate: payload.predicate, subjectEntityId: entity(payload.subject), objectEntityId: entity(payload.object),
          value: policy?.payload === "identity" ? {} : policy?.payload === "membership" ? { role: payload.value } : { value: payload.value },
        };
      case "event":
        return { value: { title: payload.title, description: payload.description },
          participants: (payload.participants as Array<{ entity: unknown; role: string }>).map(row => ({ entityId: entity(row.entity), role: row.role })) };
      case "proposition": return { value: { claim: payload.claim, truth: payload.truth } };
      case "knowledge": return { predicate: payload.stance, subjectEntityId: entity(payload.knower), value: {}, targetVersion };
      case "name":
        return { predicate: payload.name_type === "display" ? "display_name" : "alias", subjectEntityId: entity(payload.entity), value: { text: payload.label } };
      case "lore": return { predicate: "lore", subjectEntityId: entity(payload.subject), value: { text: payload.claim } };
      default: throw badRequest("Unsupported proposal kind for a canon version.");
    }
  })();
  return parseCanonFact({
    kind, ...content, audience: proposal.audience, sourceRevisionId, dependencies,
    temporalMode: effective?.temporal_mode, worldFromId: effective?.world_from_id, worldToId: effective?.world_to_id,
    revealBoundaryId: effective?.reveal_boundary_id, hideBoundaryId: effective?.hide_boundary_id,
    evidence: proposal.evidence.map(span => ({
      sourceRevisionId: span.revision_id, contentHash: span.sha256,
      startUtf16: span.start_utf16, endUtf16: span.end_utf16, quote: span.quote,
    })),
  });
}

export function canCloseInterval(previous: CanonHeadVersion, next: CanonFact, ordinals: ReadonlyMap<string, number>) {
  const slot = canonSlotKey(next);
  const sameSlot = next.kind === "knowledge"
    ? previous.kind === "knowledge" && previous.subjectEntityId === next.subjectEntityId && previous.targetVersionId === next.targetVersion
    : slot !== undefined && canonSlotKey(previous) === slot;
  const start = previous.worldFromId === null ? undefined : ordinals.get(previous.worldFromId);
  const end = previous.worldToId === null ? Infinity : ordinals.get(previous.worldToId);
  const change = next.worldFromId === null ? undefined : ordinals.get(next.worldFromId);
  return previous.lifecycle === "active" && previous.freshness === "valid" && sameSlot &&
    start !== undefined && change !== undefined && end !== undefined && start < change && change < end;
}

export function closeInterval(
  previous: CanonHeadVersion, next: CanonFact, ordinals: ReadonlyMap<string, number>,
  provenance: Pick<CanonFact, "evidence" | "dependencies" | "participants">,
): CanonOperation {
  if (!canCloseInterval(previous, next, ordinals)) {
    throw new AppServiceError({ code: "CANON_INTERVAL_CONFLICT", status: 409,
      message: "The replacement must name a current preceding interval in the same slot and start inside that interval." });
  }
  const { id, logicalId, versionNo: _version, projectId: _project, lifecycle: _lifecycle, freshness: _freshness,
    targetVersionId, valueJson, ...previousFact } = previous;
  return { op: "append", logicalId, baseVersionId: id, fact: {
    ...previousFact, ...provenance, worldToId: next.worldFromId, targetVersion: targetVersionId, value: JSON.parse(valueJson),
  } };
}
