import { AppServiceError, badRequest } from "./errors.ts";
import { assertValidOpaqueId } from "./ids.ts";
import { getCanonPredicate } from "./canon-predicates.ts";

const kinds = ["state", "relationship", "event", "proposition", "knowledge", "name", "lore", "style"] as const;
const audiences = ["public", "restricted", "author"] as const;
const temporalModes = ["world", "atemporal"] as const;
const epistemicStances = ["knows", "believes", "suspects", "disbelieves"] as const;

export type CanonKind = typeof kinds[number];
export type VersionReference = string | { operationId: string };

export interface CanonEvidenceInput {
  sourceRevisionId: string;
  contentHash: string;
  startUtf16: number;
  endUtf16: number;
  quote: string;
}

export interface CanonParticipant {
  entityId: string;
  role: string;
}

export interface CanonFact {
  kind: CanonKind;
  predicate: string;
  subjectEntityId: string | null;
  objectEntityId: string | null;
  targetVersion: VersionReference | null;
  value: Record<string, string>;
  temporalMode: typeof temporalModes[number];
  worldFromId: string | null;
  worldToId: string | null;
  revealBoundaryId: string;
  hideBoundaryId: string | null;
  audience: typeof audiences[number];
  sourceRevisionId: string | null;
  evidence: CanonEvidenceInput[];
  dependencies: VersionReference[];
  participants: CanonParticipant[];
}

type Base = { logicalId: string; baseVersionId: string };
type Provenance = Partial<Pick<CanonFact, "sourceRevisionId" | "evidence" | "dependencies" | "targetVersion">>;
export type CanonOperation =
  | { op: "create"; operationId?: string; fact: CanonFact }
  | ({ op: "append"; operationId?: string; fact: CanonFact } & Base)
  | ({ op: "revalidate"; operationId?: string; provenance: Provenance } & Base)
  | ({ op: "retract" } & Base);

interface CanonCommand {
  projectId: string;
  expectedContextEpoch: number;
  idempotencyKey: string;
  message: string;
  operations: CanonOperation[];
}

function fields(input: unknown, label: string, allowed: string[]): Record<string, unknown> {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw badRequest(`${label} must be an object.`);
  }
  if (Object.keys(input).some((key) => !allowed.includes(key))) {
    throw badRequest(`${label} contains an unsupported field.`);
  }
  return input as Record<string, unknown>;
}

function choice<T extends string>(input: unknown, label: string, options: readonly T[]): T {
  if (typeof input !== "string" || !options.includes(input as T)) {
    throw badRequest(`${label} must be one of ${options.join(", ")}.`);
  }
  return input as T;
}

function integer(input: unknown, label: string): number {
  if (typeof input !== "number" || !Number.isSafeInteger(input) || input < 0) {
    throw badRequest(`${label} must be a non-negative safe integer.`);
  }
  return input;
}

function text(input: unknown, label: string, maxLength: number, empty = false): string {
  if (typeof input !== "string" || input.length > maxLength || input.includes("\0") || (!empty && !input.trim())) {
    throw badRequest(`${label} must be ${empty ? "text" : "non-empty text"} up to ${maxLength} characters.`);
  }
  return input;
}

function array<T>(input: unknown, label: string, parse: (item: unknown) => T, limit = 100): T[] {
  if (!Array.isArray(input) || input.length > limit) {
    throw badRequest(`${label} must be an array of up to ${limit} entries.`);
  }
  return input.map(parse);
}

function optionalId(input: unknown, label: string): string | null {
  return input === undefined || input === null ? null : assertValidOpaqueId(input, label);
}

function parseReference(input: unknown): VersionReference {
  if (typeof input === "string") return assertValidOpaqueId(input, "versionId");
  const ref = fields(input, "version reference", ["operationId"]);
  return { operationId: assertValidOpaqueId(ref.operationId, "operationId") };
}

function parseEvidence(input: unknown): CanonEvidenceInput {
  const row = fields(input, "evidence", ["sourceRevisionId", "contentHash", "startUtf16", "endUtf16", "quote"]);
  const startUtf16 = integer(row.startUtf16, "startUtf16");
  const endUtf16 = integer(row.endUtf16, "endUtf16");
  if (typeof row.contentHash !== "string" || !/^[a-f0-9]{64}$/.test(row.contentHash) || endUtf16 <= startUtf16) {
    throw new AppServiceError({ code: "INVALID_EVIDENCE", status: 422, message: "Evidence requires a source hash and a non-empty UTF-16 span." });
  }
  return {
    sourceRevisionId: assertValidOpaqueId(row.sourceRevisionId, "sourceRevisionId"),
    contentHash: row.contentHash,
    startUtf16,
    endUtf16,
    quote: text(row.quote, "evidence quote", 20_000, true),
  };
}

function parseParticipant(input: unknown): CanonParticipant {
  const row = fields(input, "participant", ["entityId", "role"]);
  return {
    entityId: assertValidOpaqueId(row.entityId, "participant entityId"),
    role: text(row.role ?? "participant", "participant role", 120),
  };
}

export function parseCanonValue(kind: CanonKind, predicate: string, input: unknown): Record<string, string> {
  if (kind === "state" || kind === "relationship") {
    const policy = getCanonPredicate(kind, predicate);
    if (!policy) throw badRequest(`Unsupported predicate for canon kind ${kind}.`);
    if (policy.payload === "value") {
      const value = fields(input, "value", ["value"]);
      return { value: text(value.value, "value.value", 2000) };
    }
    if (policy.payload === "membership") {
      const value = fields(input, "value", ["role"]);
      return value.role === undefined ? {} : { role: text(value.role, "value.role", 120) };
    }
    fields(input, "value", []);
    return {};
  }
  if (kind === "event") {
    const value = fields(input, "value", ["title", "description"]);
    return { title: text(value.title, "value.title", 200), description: text(value.description, "value.description", 20_000, true) };
  }
  if (kind === "proposition") {
    const value = fields(input, "value", ["claim", "truth"]);
    return { claim: text(value.claim, "value.claim", 20_000), truth: choice(value.truth, "value.truth", ["true", "false", "unknown"]) };
  }
  if (kind === "knowledge") {
    const value = fields(input, "value", ["note"]);
    return value.note === undefined ? {} : { note: text(value.note, "value.note", 20_000, true) };
  }
  const value = fields(input, "value", ["text"]);
  return { text: text(value.text, "value.text", 20_000) };
}

export function parseCanonFact(input: unknown): CanonFact {
  const row = fields(input, "canon fact", [
    "kind", "predicate", "subjectEntityId", "objectEntityId", "targetVersion", "value", "temporalMode",
    "worldFromId", "worldToId", "revealBoundaryId", "hideBoundaryId", "audience", "sourceRevisionId",
    "evidence", "dependencies", "participants",
  ]);
  const kind = choice(row.kind, "kind", kinds);
  const predicate = text(row.predicate ?? "", "predicate", 120, kind === "event" || kind === "proposition");
  if (kind === "knowledge") choice(predicate, "predicate", epistemicStances);
  if (kind === "name") choice(predicate, "predicate", ["display_name", "alias"]);

  const subjectEntityId = optionalId(row.subjectEntityId, "subjectEntityId");
  const objectEntityId = optionalId(row.objectEntityId, "objectEntityId");
  const targetVersion = row.targetVersion == null ? null : parseReference(row.targetVersion);
  if ((["state", "relationship", "name", "knowledge"].includes(kind) && !subjectEntityId) ||
      (kind === "relationship") !== Boolean(objectEntityId) || (kind === "knowledge") !== Boolean(targetVersion)) {
    throw badRequest("The entity and target references must match the canon kind.");
  }

  const temporalMode = choice(row.temporalMode, "temporalMode", temporalModes);
  const worldFromId = optionalId(row.worldFromId, "worldFromId");
  const worldToId = optionalId(row.worldToId, "worldToId");
  if ((temporalMode === "world" && !worldFromId) ||
      (temporalMode === "atemporal" && (worldFromId || worldToId || ["state", "relationship", "knowledge", "event"].includes(kind)))) {
    throw badRequest("World facts require a start point and atemporal facts have no world interval.");
  }

  const participants = array(row.participants ?? [], "participants", parseParticipant);
  if (kind !== "event" && participants.length > 0) {
    throw badRequest("Only events can have participants.");
  }

  return {
    kind, predicate, subjectEntityId, objectEntityId, targetVersion,
    value: parseCanonValue(kind, predicate, row.value), temporalMode, worldFromId, worldToId,
    revealBoundaryId: assertValidOpaqueId(row.revealBoundaryId, "revealBoundaryId"),
    hideBoundaryId: optionalId(row.hideBoundaryId, "hideBoundaryId"),
    audience: choice(row.audience, "audience", audiences),
    sourceRevisionId: optionalId(row.sourceRevisionId, "sourceRevisionId"),
    evidence: array(row.evidence ?? [], "evidence", parseEvidence),
    dependencies: array(row.dependencies ?? [], "dependencies", parseReference),
    participants,
  };
}

function parseOperation(input: unknown): CanonOperation {
  const op = choice((input as { op?: unknown } | null)?.op, "op", ["create", "append", "retract", "revalidate"] as const);
  const baseFields = ["op", "logicalId", "baseVersionId"];
  if (op === "create") {
    const row = fields(input, "create operation", ["op", "operationId", "fact"]);
    return { op, operationId: optionalId(row.operationId, "operationId") ?? undefined, fact: parseCanonFact(row.fact) };
  }
  if (op === "retract") {
    const row = fields(input, "retract operation", baseFields);
    return { op, logicalId: assertValidOpaqueId(row.logicalId, "logicalId"), baseVersionId: assertValidOpaqueId(row.baseVersionId, "baseVersionId") };
  }
  const row = fields(input, `${op} operation`, [...baseFields, "operationId", op === "append" ? "fact" : "provenance"]);
  const base = {
    logicalId: assertValidOpaqueId(row.logicalId, "logicalId"),
    baseVersionId: assertValidOpaqueId(row.baseVersionId, "baseVersionId"),
    operationId: optionalId(row.operationId, "operationId") ?? undefined,
  };
  if (op === "append") return { op, ...base, fact: parseCanonFact(row.fact) };

  const changes = fields(row.provenance ?? {}, "provenance", ["sourceRevisionId", "evidence", "dependencies", "targetVersion"]);
  const provenance: Provenance = {};
  if (changes.sourceRevisionId !== undefined) provenance.sourceRevisionId = optionalId(changes.sourceRevisionId, "sourceRevisionId");
  if (changes.evidence !== undefined) provenance.evidence = array(changes.evidence, "evidence", parseEvidence);
  if (changes.dependencies !== undefined) provenance.dependencies = array(changes.dependencies, "dependencies", parseReference);
  if (changes.targetVersion !== undefined) provenance.targetVersion = parseReference(changes.targetVersion);
  return { op, ...base, provenance };
}

export function parseCanonCommand(input: unknown, proposalApproval = false): CanonCommand {
  const row = fields(input, "canon commit", ["projectId", "expectedContextEpoch", "idempotencyKey", "message", "operations"]);
  const operations = array(row.operations, "operations", parseOperation, proposalApproval ? 200 : 100);
  if (!operations.length && !proposalApproval) throw badRequest("A canon commit must contain at least one operation.");
  return {
    projectId: assertValidOpaqueId(row.projectId, "projectId"),
    expectedContextEpoch: integer(row.expectedContextEpoch, "expectedContextEpoch"),
    idempotencyKey: assertValidOpaqueId(row.idempotencyKey, "idempotencyKey"),
    message: text(row.message ?? "", "message", 2000, true),
    operations,
  };
}
