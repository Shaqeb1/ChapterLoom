import type { EntityKind } from "./ids.ts";

type PredicatePolicy = {
  kind: "state" | "relationship";
  cardinality: "singular" | "set";
  slot: "subject" | "object" | "pair";
  payload: "value" | "identity" | "membership";
  subjectKind?: EntityKind;
  objectKind?: EntityKind;
};

const predicates = {
  hand_injury: { kind: "state", cardinality: "singular", slot: "subject", payload: "value", subjectKind: "character" },
  location: { kind: "relationship", cardinality: "singular", slot: "subject", payload: "identity", objectKind: "location" },
  trust_level: { kind: "relationship", cardinality: "singular", slot: "pair", payload: "value" },
  owns: { kind: "relationship", cardinality: "singular", slot: "object", payload: "identity", objectKind: "item" },
  member_of: { kind: "relationship", cardinality: "set", slot: "pair", payload: "membership" },
} as const satisfies Record<string, PredicatePolicy>;

export function getCanonPredicate(kind: string, predicate: string): PredicatePolicy | undefined {
  if (!Object.hasOwn(predicates, predicate)) return;
  const policy = predicates[predicate as keyof typeof predicates];
  if (policy.kind === kind) return policy;
}

export function listCanonPredicates(kind: "state" | "relationship"): string[] {
  return Object.keys(predicates).filter((predicate) => getCanonPredicate(kind, predicate));
}
