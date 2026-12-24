import { createHash, randomUUID } from "node:crypto";
import { badRequest } from "./errors.ts";

export type IdPrefix =
  | "prj"
  | "bk"
  | "ch"
  | "scn"
  | "bnd"
  | "rev"
  | "ent"
  | "wtp"
  | "cmt"
  | "fact"
  | "cv"
  | "ev"
  | "psg"
  | "al"
  | "at"
  | "bt"
  | "ws"
  | "sn"
  | "ptp";

export const ENTITY_KINDS = ["character", "location", "faction", "item", "plotline"] as const;
export type EntityKind = (typeof ENTITY_KINDS)[number];

const OPAQUE_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;

export function createOpaqueId(prefix: IdPrefix): string {
  return `${prefix}_${randomUUID()}`;
}

export function safeContextId(projectId: string, id: string, prefix: "scn" | "rev" | "cv" | "psg" | "entity"): string {
  const generated = new RegExp(`^${prefix}_[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$`);
  if (prefix !== "entity" && generated.test(id)) return id;
  const opaque = createHash("sha256").update(JSON.stringify([projectId, id])).digest("hex").slice(0, 24);
  return `${prefix === "cv" ? "version" : prefix}_${opaque}`;
}

export function isValidOpaqueId(value: unknown): value is string {
  return typeof value === "string" && OPAQUE_ID_PATTERN.test(value);
}

export function assertValidOpaqueId(value: unknown, fieldName: string): string {
  if (!isValidOpaqueId(value)) {
    throw badRequest(`${fieldName} must be a non-empty opaque identifier.`, { field: fieldName });
  }
  return value;
}

export function assertValidTitle(value: unknown, fieldName = "title", maxLength = 200): string {
  if (typeof value !== "string") {
    throw badRequest(`${fieldName} must be a string.`, { field: fieldName });
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    throw badRequest(`${fieldName} cannot be empty.`, { field: fieldName });
  }
  if (trimmed.length > maxLength) {
    throw badRequest(`${fieldName} exceeds ${maxLength} characters.`, { field: fieldName, maxLength });
  }
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) {
    throw badRequest(`${fieldName} contains unsupported control characters.`, { field: fieldName });
  }
  return trimmed;
}

export function assertOptionalGenre(value: unknown): string {
  if (value === undefined) return "";
  if (typeof value !== "string") {
    throw badRequest("genre must be a string.", { field: "genre" });
  }
  const trimmed = value.trim();
  if (trimmed.length > 120) {
    throw badRequest("genre exceeds 120 characters.", { field: "genre", maxLength: 120 });
  }
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) {
    throw badRequest("genre contains unsupported control characters.", { field: "genre" });
  }
  return trimmed;
}

export function assertValidEntityKind(value: unknown): EntityKind {
  if (typeof value !== "string" || !(ENTITY_KINDS as readonly string[]).includes(value)) {
    throw badRequest(`kind must be one of: ${ENTITY_KINDS.join(", ")}.`, { field: "kind" });
  }
  return value as EntityKind;
}

export function assertOptionalAuthorNotes(value: unknown): string {
  if (value === undefined) return "";
  if (typeof value !== "string") {
    throw badRequest("authorNotes must be a string.", { field: "authorNotes" });
  }
  if (value.includes("\0")) {
    throw badRequest("authorNotes cannot contain NUL bytes.", { field: "authorNotes" });
  }
  if (value.length > 20_000) {
    throw badRequest("authorNotes exceeds 20000 characters.", { field: "authorNotes", maxLength: 20_000 });
  }
  return value;
}

export function assertValidWorldOrdinal(value: unknown, fieldName = "ordinal"): number {
  if (typeof value !== "number" || !Number.isInteger(value) || !Number.isSafeInteger(value)) {
    throw badRequest(`${fieldName} must be an integer coordinate.`, { field: fieldName });
  }
  return value;
}

export function assertOptionalAuthorBeats(value: unknown): string {
  if (value === undefined) return "";
  if (typeof value !== "string") {
    throw badRequest("authorBeats must be a string.", { field: "authorBeats" });
  }
  if (value.includes("\0")) {
    throw badRequest("authorBeats cannot contain NUL bytes.", { field: "authorBeats" });
  }
  if (value.length > 10_000) {
    throw badRequest("authorBeats exceeds 10000 characters.", { field: "authorBeats", maxLength: 10_000 });
  }
  return value;
}

export const SCENE_STATUSES = ["outline", "drafting", "revision", "locked"] as const;
export type SceneStatus = (typeof SCENE_STATUSES)[number];

export const SCENE_BEAT_STATUSES = ["planned", "drafting", "complete"] as const;
export type SceneBeatStatus = (typeof SCENE_BEAT_STATUSES)[number];

export const AUTHOR_MARKER_CATEGORIES = [
  "plot_hole",
  "research",
  "dialogue_pass",
  "cut_candidate",
] as const;
export type AuthorMarkerCategory = (typeof AUTHOR_MARKER_CATEGORIES)[number];

export function assertValidSceneStatus(value: unknown): SceneStatus {
  if (typeof value !== "string" || !SCENE_STATUSES.includes(value as SceneStatus)) {
    throw badRequest(`status must be one of: ${SCENE_STATUSES.join(", ")}.`, { field: "status" });
  }
  return value as SceneStatus;
}

export function assertValidSceneBeatStatus(value: unknown): SceneBeatStatus {
  if (typeof value !== "string" || !SCENE_BEAT_STATUSES.includes(value as SceneBeatStatus)) {
    throw badRequest(`status must be one of: ${SCENE_BEAT_STATUSES.join(", ")}.`, { field: "status" });
  }
  return value as SceneBeatStatus;
}

const COLOR_TAG_PATTERN = /^(?:[a-z][a-z0-9_-]{0,31}|#[0-9a-fA-F]{6})$/;

export function assertOptionalColorTag(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") {
    throw badRequest("colorTag must be a string or null.", { field: "colorTag" });
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  if (!COLOR_TAG_PATTERN.test(trimmed)) {
    throw badRequest("colorTag must be a named tag or #RRGGBB hex color.", { field: "colorTag" });
  }
  return trimmed.startsWith("#") ? trimmed.toLowerCase() : trimmed;
}

export function assertOptionalAttributeValue(value: unknown): string {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string") {
    throw badRequest("attribute value must be a string.", { field: "attrValue" });
  }
  if (value.includes("\0")) {
    throw badRequest("attribute value cannot contain NUL bytes.", { field: "attrValue" });
  }
  if (value.length > 2_000) {
    throw badRequest("attribute value exceeds 2000 characters.", { field: "attrValue", maxLength: 2_000 });
  }
  return value;
}

export function assertOptionalSynopsis(value: unknown): string {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string") {
    throw badRequest("synopsis must be a string.", { field: "synopsis" });
  }
  if (value.includes("\0")) {
    throw badRequest("synopsis cannot contain NUL bytes.", { field: "synopsis" });
  }
  if (value.length > 4_000) {
    throw badRequest("synopsis exceeds 4000 characters.", { field: "synopsis", maxLength: 4_000 });
  }
  return value;
}
