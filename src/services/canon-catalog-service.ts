import type Database from "better-sqlite3";
import type { CanonEvidenceInput, CanonFact } from "../domain/canon-command.ts";
import { notFound } from "../domain/errors.ts";
import { assertValidOpaqueId } from "../domain/ids.ts";
import { createCanonRepository, type CanonHead } from "../repositories/canon-repository.ts";
import { createManuscriptRepository } from "../repositories/manuscript-repository.ts";

export interface CatalogEvidence extends CanonEvidenceInput {
  sceneId: string;
  current: boolean;
}

export interface CanonCatalogItem extends CanonHead {
  fact: Omit<CanonFact, "evidence" | "dependencies" | "targetVersion"> & {
    evidence: CatalogEvidence[];
    dependencies: string[];
    targetVersion: string | null;
  };
}

export interface CanonCatalog {
  contextEpoch: number;
  items: CanonCatalogItem[];
}

function byVersion<T extends { versionId: string }>(rows: T[]) {
  const groups = new Map<string, Array<Omit<T, "versionId">>>();
  for (const { versionId, ...row } of rows) {
    const group = groups.get(versionId) ?? [];
    group.push(row);
    groups.set(versionId, group);
  }
  return groups;
}

/** Author library with raw values and evidence. It is not a context projection. */
export function readCanonCatalog(sqlite: Database.Database, projectIdInput: unknown): CanonCatalog {
  const projectId = assertValidOpaqueId(projectIdInput, "projectId");
  return sqlite.transaction(() => {
    const project = createManuscriptRepository(sqlite).getActiveProject(projectId);
    if (!project) throw notFound("Project was not found.");
    const repo = createCanonRepository(sqlite, projectId);
    const dependencies = byVersion(repo.listHeadDependencies());
    const evidence = byVersion(repo.listHeadEvidence());
    const participants = byVersion(repo.listHeadParticipants());
    const items: CanonCatalogItem[] = repo.listHeadVersions().map(({
      id, logicalId, versionNo, lifecycle, freshness, targetVersionId, valueJson, projectId: _project, ...fact
    }) => ({
      versionId: id, logicalId, versionNo, lifecycle, freshness,
      fact: {
        ...fact, targetVersion: targetVersionId, value: JSON.parse(valueJson) as CanonFact["value"],
        dependencies: (dependencies.get(id) ?? []).map(({ dependencyId }) => dependencyId),
        evidence: (evidence.get(id) ?? []).map((row) => ({ ...row, current: row.current === 1 })),
        participants: participants.get(id) ?? [],
      },
    }));
    return { contextEpoch: project.contextEpoch, items };
  })();
}
