import { getCanonPredicate } from "./canon-predicates.ts";

export interface CanonSlot {
  kind: string;
  predicate: string;
  subjectEntityId: string | null;
  objectEntityId: string | null;
}

export interface CanonWorldInterval extends CanonSlot {
  id: string;
  logicalId: string;
  worldFromId: string;
  worldToId: string | null;
}

interface WorldBounds {
  fromOrdinal: number;
  toOrdinal: number | null;
}

interface CanonIntervalOverlap {
  kind: "CANON_INTERVAL_OVERLAP";
  predicate: string;
  versionIds: [string, string];
  intervals: Array<WorldBounds & { versionId: string; logicalId: string }>;
  message: string;
}

export function canonSlotKey(interval: CanonSlot): string | undefined {
  const { kind, predicate, subjectEntityId, objectEntityId } = interval;
  switch (getCanonPredicate(kind, predicate)?.slot) {
    case "subject":
      return JSON.stringify([predicate, subjectEntityId]);
    case "object":
      return JSON.stringify([predicate, objectEntityId]);
    case "pair":
      return JSON.stringify([predicate, subjectEntityId, objectEntityId]);
  }
}

function worldBounds(interval: CanonWorldInterval, ordinals: ReadonlyMap<string, number>): WorldBounds {
  // The interval endpoints reference points in the same project by composite foreign key.
  return {
    fromOrdinal: ordinals.get(interval.worldFromId)!,
    toOrdinal: interval.worldToId === null ? null : ordinals.get(interval.worldToId)!,
  };
}

function overlaps(a: WorldBounds, b: WorldBounds): boolean {
  return a.fromOrdinal < (b.toOrdinal ?? Infinity) && b.fromOrdinal < (a.toOrdinal ?? Infinity);
}

export function findCanonIntervalConflicts(
  intervals: CanonWorldInterval[],
  proposedOrdinals: ReadonlyMap<string, number>,
  isAffected: (interval: CanonWorldInterval) => boolean,
): CanonIntervalOverlap[] {
  const intervalsBySlot = new Map<string, CanonWorldInterval[]>();
  for (const interval of intervals) {
    const slot = canonSlotKey(interval);
    if (slot === undefined) continue;
    const group = intervalsBySlot.get(slot) ?? [];
    group.push(interval);
    intervalsBySlot.set(slot, group);
  }

  const conflicts: CanonIntervalOverlap[] = [];
  for (const group of intervalsBySlot.values()) {
    for (const changed of group.filter(isAffected)) {
      const changedBounds = worldBounds(changed, proposedOrdinals);
      for (const other of group) {
        if (changed.id === other.id || (isAffected(other) && other.id < changed.id)) continue;

        const otherBounds = worldBounds(other, proposedOrdinals);
        if (!overlaps(changedBounds, otherBounds)) continue;

        conflicts.push({
          kind: "CANON_INTERVAL_OVERLAP",
          predicate: changed.predicate,
          versionIds: [changed.id, other.id],
          intervals: [
            { versionId: changed.id, logicalId: changed.logicalId, ...changedBounds },
            { versionId: other.id, logicalId: other.logicalId, ...otherBounds },
          ],
          message: `${changed.predicate} intervals ${changed.logicalId} and ${other.logicalId} would overlap.`,
        });
      }
    }
  }
  return conflicts;
}
