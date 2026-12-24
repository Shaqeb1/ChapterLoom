import { parseCanonValue, type CanonKind } from "./canon-command.ts";
import { canonSlotKey, type CanonSlot } from "./canon-intervals.ts";
import { dependencyEligibleVersions, type DependencyEdge } from "./dependency-eligibility.ts";
import { compareBoundaryPositions, type BoundaryPosition } from "./hierarchy.ts";
import { safeContextId } from "./ids.ts";

export type SceneStateMode = "strict_pov" | "reader_safe";
type Stance = "knows" | "believes" | "suspects" | "disbelieves";

export interface StateProjection {
  sourceVersionId: string;
  kind: Exclude<CanonKind, "knowledge">;
  predicate: string | null;
  subjectRef: string | null;
  objectRef: string | null;
  value: Record<string, string>;
}

export interface SceneStateProjection {
  facts: StateProjection[];
  knowledge: Array<{ sourceVersionId: string; stance: Stance; target: StateProjection }>;
  slot?: { status: "unknown" } | { status: "resolved"; fact: StateProjection };
}

export interface TemporalCanonHead extends CanonSlot {
  id: string;
  kind: CanonKind;
  targetVersionId: string | null;
  valueJson: string;
  temporalMode: "world" | "atemporal";
  worldFromId: string | null;
  worldToId: string | null;
  revealBoundaryId: string;
  hideBoundaryId: string | null;
  audience: "public" | "restricted" | "author";
  lifecycle: "active" | "retracted";
  freshness: "valid" | "stale";
}

interface Candidate extends TemporalCanonHead {
  world: { starts: number; ends: number | null } | "atemporal" | null;
  reveal: { starts: BoundaryPosition; ends: BoundaryPosition | null } | null;
  value: Record<string, string> | null;
}

type SlotResolution = { status: "unknown" | "stale" | "conflict" | "invalid_anchor" } |
  { status: "resolved"; candidate: Candidate };

export interface ResolutionInput {
  projectId: string;
  world: number;
  reader: BoundaryPosition;
  mode: SceneStateMode;
  povEntityId: string | null;
  slot?: CanonSlot;
  heads: TemporalCanonHead[];
  ordinals: ReadonlyMap<string, number>;
  boundaries: ReadonlyMap<string, BoundaryPosition>;
  unavailableSourceVersions: ReadonlySet<string>;
  activeEntityIds: ReadonlySet<string>;
  dependencies: DependencyEdge[];
}

export type WithheldReason = "author_only" | "not_revealed" | "outside_world" | "pov_access" |
  "stale" | "conflict" | "invalid_anchor" | "another_pov" | "target_ineligible" | "retracted";

export interface AuthorStateInspection {
  withheld: Array<{ versionId: string; kind: CanonKind; predicate: string; value: Record<string, string>; reason: WithheldReason }>;
  slot?: { status: SlotResolution["status"] | "withheld" };
}

function readWorld(head: TemporalCanonHead, ordinals: ReadonlyMap<string, number>): Candidate["world"] {
  if (head.temporalMode === "atemporal") return "atemporal";
  const starts = head.worldFromId === null ? undefined : ordinals.get(head.worldFromId);
  const ends = head.worldToId === null ? null : ordinals.get(head.worldToId);
  if (starts === undefined || ends === undefined || (ends !== null && starts >= ends)) return null;
  return { starts, ends };
}

function readReveal(head: TemporalCanonHead, boundaries: ReadonlyMap<string, BoundaryPosition>): Candidate["reveal"] {
  const starts = boundaries.get(head.revealBoundaryId);
  const ends = head.hideBoundaryId === null ? null : boundaries.get(head.hideBoundaryId);
  if (!starts || ends === undefined || (ends && compareBoundaryPositions(starts, ends) >= 0)) return null;
  return { starts, ends };
}

function readValue(head: TemporalCanonHead): Candidate["value"] {
  try {
    return parseCanonValue(head.kind, head.predicate, JSON.parse(head.valueJson));
  } catch {
    // Legacy or imported payloads still have to conform before their contents are shared.
    return null;
  }
}

function worldApplies(candidate: Candidate, world: number): boolean {
  const span = candidate.world;
  if (span === "atemporal") return true;
  return span !== null && span.starts <= world &&
    (candidate.kind === "event" || span.ends === null || world < span.ends);
}

function readerCanSee(candidate: Candidate, reader: BoundaryPosition): boolean {
  const span = candidate.reveal;
  return candidate.audience !== "author" && span !== null && compareBoundaryPositions(span.starts, reader) <= 0 &&
    (span.ends === null || compareBoundaryPositions(reader, span.ends) < 0);
}

function resolveSlot(versions: Candidate[], world: number, fresh: ReadonlySet<string>): SlotResolution {
  if (versions.some((candidate) => candidate.world === null)) return { status: "invalid_anchor" };
  const applicable = versions.filter((candidate) => worldApplies(candidate, world));
  if (applicable.some((candidate) => candidate.reveal === null)) return { status: "invalid_anchor" };
  if (applicable.some((candidate) => !fresh.has(candidate.id))) return { status: "stale" };
  if (applicable.length > 1) return { status: "conflict" };
  return applicable.length ? { status: "resolved", candidate: applicable[0] } : { status: "unknown" };
}

function freshVersions(candidates: Candidate[], input: ResolutionInput): Set<string> {
  const eligible = new Set(candidates.filter((candidate) =>
    candidate.freshness === "valid" && candidate.world !== null && candidate.reveal !== null && candidate.value !== null &&
    !input.unavailableSourceVersions.has(candidate.id) &&
    (candidate.subjectEntityId === null || input.activeEntityIds.has(candidate.subjectEntityId)) &&
    (candidate.objectEntityId === null || input.activeEntityIds.has(candidate.objectEntityId)),
  ).map((candidate) => candidate.id));
  return dependencyEligibleVersions(eligible, canonDependencyEdges(candidates, input.dependencies));
}

export function canonDependencyEdges(heads: TemporalCanonHead[], dependencies: DependencyEdge[]): DependencyEdge[] {
  return [...dependencies, ...heads.flatMap((head) => head.targetVersionId
    ? [{ versionId: head.id, dependencyId: head.targetVersionId }] : [])];
}

/** Effective canon disclosure used by retrieval. Stored IDs stay internal to the read snapshot. */
export function passageCanonEligibility(input: ResolutionInput) {
  const { candidates, visible } = evaluateSceneState(input);
  const eligibleVersionIds = dependencyEligibleVersions(visible, canonDependencyEdges(input.heads, input.dependencies));
  return {
    eligibleVersionIds,
    names: candidates.flatMap((fact) => fact.kind === "name" && eligibleVersionIds.has(fact.id) && fact.subjectEntityId && fact.value?.text
      ? [{ entityRef: fact.subjectEntityId, text: fact.value.text }] : []),
  };
}

function evaluateSceneState(input: ResolutionInput) {
  const candidates: Candidate[] = input.heads.filter((head) => head.lifecycle === "active").map((head) => ({
    ...head,
    world: readWorld(head, input.ordinals),
    reveal: readReveal(head, input.boundaries),
    value: readValue(head),
  }));
  const fresh = freshVersions(candidates, input);
  const byId = new Map(candidates.map((candidate) => [candidate.id, candidate]));
  const slots = new Map<string, Candidate[]>();
  const worldFacts = new Set<string>();
  for (const candidate of candidates) {
    const slot = canonSlotKey(candidate);
    if (slot !== undefined) {
      const versions = slots.get(slot) ?? [];
      versions.push(candidate);
      slots.set(slot, versions);
    } else if (candidate.kind !== "knowledge" && candidate.kind !== "state" && candidate.kind !== "relationship" &&
               fresh.has(candidate.id) && worldApplies(candidate, input.world) &&
               (candidate.kind !== "proposition" || candidate.value?.truth === "true")) {
      worldFacts.add(candidate.id);
    }
  }

  const slotResults = new Map<string, SlotResolution>();
  for (const [key, versions] of slots) {
    const result = resolveSlot(versions, input.world, fresh);
    slotResults.set(key, result);
    if (result.status === "resolved") worldFacts.add(result.candidate.id);
  }

  const versionRef = (id: string) => safeContextId(input.projectId, id, "cv");
  const refs = new Map<string, string>();
  const entityRef = (id: string | null): string | null => {
    if (id === null) return null;
    const existing = refs.get(id);
    if (existing) return existing;
    const ref = safeContextId(input.projectId, id, "entity");
    refs.set(id, ref);
    return ref;
  };

  function project(candidate: Candidate, kind: StateProjection["kind"]): StateProjection {
    const value = candidate.value!;
    return {
      sourceVersionId: versionRef(candidate.id),
      kind,
      predicate: kind === "state" || kind === "relationship" || kind === "name" ? candidate.predicate : null,
      subjectRef: entityRef(candidate.subjectEntityId),
      objectRef: entityRef(candidate.objectEntityId),
      value: kind === "proposition" ? { claim: value.claim } : value,
    };
  }

  const knows = new Set<string>();
  const visible = new Set<string>();
  const knowledge: SceneStateProjection["knowledge"] = [];
  if (input.mode === "strict_pov") {
    for (const record of candidates) {
      if (record.kind !== "knowledge" || record.subjectEntityId !== input.povEntityId || !record.targetVersionId ||
          !fresh.has(record.id) || !worldApplies(record, input.world) || !readerCanSee(record, input.reader)) continue;
      const target = byId.get(record.targetVersionId);
      if (!target || target.kind === "knowledge" || !fresh.has(target.id) || !readerCanSee(target, input.reader)) continue;

      const stance = record.predicate as Stance; // SQL limits knowledge predicates to these four values.
      if (stance === "knows") {
        if (!worldFacts.has(target.id)) continue;
        knows.add(target.id);
      }
      knowledge.push({ sourceVersionId: versionRef(record.id), stance, target: project(target, target.kind) });
      visible.add(record.id);
    }
  }

  const facts: StateProjection[] = [];
  let requested: StateProjection | undefined;
  const requestedKey = input.slot ? canonSlotKey(input.slot) : undefined;
  for (const candidate of candidates) {
    if (candidate.kind === "knowledge" || !worldFacts.has(candidate.id) || !readerCanSee(candidate, input.reader) ||
        (input.mode === "strict_pov" && candidate.audience !== "public" && !knows.has(candidate.id))) continue;
    const projection = project(candidate, candidate.kind);
    facts.push(projection);
    visible.add(candidate.id);
    if (requestedKey !== undefined && canonSlotKey(candidate) === requestedKey) requested = projection;
  }
  const projection: SceneStateProjection = {
    facts,
    knowledge,
    ...(input.slot && { slot: requested ? { status: "resolved", fact: requested } : { status: "unknown" } }),
  };
  return { projection, candidates, fresh, visible, slotResults, requestedKey };
}

export function projectSceneState(input: ResolutionInput): SceneStateProjection {
  return evaluateSceneState(input).projection;
}

export function inspectSceneState(input: ResolutionInput): AuthorStateInspection {
  const { projection, candidates, fresh, visible, slotResults, requestedKey } = evaluateSceneState(input);
  const byId = new Map(candidates.map((candidate) => [candidate.id, candidate]));

  function reason(candidate: Candidate): WithheldReason {
    if (!candidate.world || !candidate.reveal) return "invalid_anchor";
    if (!worldApplies(candidate, input.world)) return "outside_world";
    const key = canonSlotKey(candidate);
    const slot = key === undefined ? undefined : slotResults.get(key)?.status;
    if (slot === "conflict" || slot === "stale" || slot === "invalid_anchor") return slot;
    if (!fresh.has(candidate.id)) return "stale";
    if (candidate.audience === "author") return "author_only";
    if (!readerCanSee(candidate, input.reader)) return "not_revealed";
    if (candidate.kind === "knowledge") {
      return candidate.subjectEntityId === input.povEntityId ? "target_ineligible" : "another_pov";
    }
    if (candidate.kind === "proposition" && candidate.value?.truth !== "true") return "target_ineligible";
    return "pov_access";
  }

  const withheld = input.heads.flatMap((head) => {
    if (visible.has(head.id)) return [];
    const candidate = byId.get(head.id);
    return [{ versionId: head.id, kind: head.kind, predicate: head.predicate,
      value: candidate?.value ?? readValue(head) ?? {}, reason: candidate ? reason(candidate) : "retracted" as const }];
  });
  const selected = requestedKey === undefined ? undefined : slotResults.get(requestedKey);
  const status = selected?.status === "resolved" && projection.slot?.status !== "resolved" ? "withheld" : selected?.status ?? "unknown";
  return { withheld, ...(input.slot && { slot: { status } }) };
}
