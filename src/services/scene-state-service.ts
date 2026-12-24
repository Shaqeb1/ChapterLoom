import type Database from "better-sqlite3";
import { getCanonPredicate } from "../domain/canon-predicates.ts";
import type { CanonSlot } from "../domain/canon-intervals.ts";
import { AppServiceError, badRequest, crossProjectReference, notFound } from "../domain/errors.ts";
import type { BoundaryPosition } from "../domain/hierarchy.ts";
import { assertValidOpaqueId } from "../domain/ids.ts";
import { inspectSceneState, projectSceneState, type SceneStateMode } from "../domain/scene-state.ts";
import { createCanonRepository } from "../repositories/canon-repository.ts";
import { createManuscriptRepository } from "../repositories/manuscript-repository.ts";
import { createProvenanceRepository } from "../repositories/provenance-repository.ts";

interface SceneStateRequest {
  sceneId: unknown;
  projectId?: unknown;
  boundary?: unknown;
  mode?: unknown;
  povEntityId?: unknown;
  slot?: { kind?: unknown; predicate?: unknown; subjectEntityId?: unknown; objectEntityId?: unknown };
}

interface SceneStateSnapshot {
  sceneId: string;
  sourceRevisionId: string;
  contextEpoch: number;
  boundary: "entry" | "exit";
  mode: SceneStateMode;
}

export function readSceneStateQuery(sceneId: string, query: URLSearchParams): SceneStateRequest {
  const slot = {
    kind: query.get("slotKind"), predicate: query.get("slotPredicate"),
    subjectEntityId: query.get("slotSubjectEntityId"), objectEntityId: query.get("slotObjectEntityId"),
  };
  return {
    sceneId, projectId: query.get("projectId") ?? undefined,
    boundary: query.get("boundary") ?? undefined, mode: query.get("mode") ?? undefined,
    povEntityId: query.get("povEntityId") ?? undefined,
    slot: Object.values(slot).some((value) => value !== null) ? slot : undefined,
  };
}

function parseSlot(input: SceneStateRequest["slot"]): CanonSlot | undefined {
  if (!input) return;
  const { kind, predicate } = input;
  if ((kind !== "state" && kind !== "relationship") || typeof predicate !== "string") {
    throw badRequest("A state slot requires a canon kind and predicate.");
  }
  const policy = getCanonPredicate(kind, predicate);
  if (!policy) throw badRequest("A state slot requires a registered predicate for its kind.");
  const subjectEntityId = input.subjectEntityId == null ? null : assertValidOpaqueId(input.subjectEntityId, "slotSubjectEntityId");
  const objectEntityId = input.objectEntityId == null ? null : assertValidOpaqueId(input.objectEntityId, "slotObjectEntityId");
  if ((policy.slot !== "object" && !subjectEntityId) || (policy.slot !== "subject" && !objectEntityId)) {
    throw badRequest("The selected predicate requires its slot's entity references.");
  }
  return { kind, predicate, subjectEntityId, objectEntityId };
}

export function createSceneStateService(sqlite: Database.Database) {
  const manuscript = createManuscriptRepository(sqlite);
  const provenance = createProvenanceRepository(sqlite);

  function evaluate<T extends object>(
    input: SceneStateRequest,
    build: (snapshot: Parameters<typeof projectSceneState>[0], scene: SceneStateSnapshot) => T,
  ): SceneStateSnapshot & T {
      const sceneId = assertValidOpaqueId(input.sceneId, "sceneId");
      const expectedProjectId = input.projectId === undefined ? undefined : assertValidOpaqueId(input.projectId, "projectId");
      const boundary = input.boundary ?? "entry";
      const mode = input.mode ?? "strict_pov";
      const requestedPov = input.povEntityId === undefined ? null : assertValidOpaqueId(input.povEntityId, "povEntityId");
      const slot = parseSlot(input.slot);
      if (boundary !== "entry" && boundary !== "exit") throw badRequest("boundary must be entry or exit.");
      if (mode !== "strict_pov" && mode !== "reader_safe") throw badRequest("mode must be strict_pov or reader_safe.");

      // All catalog, chronology and revision reads belong to a single SQLite read snapshot.
      return sqlite.transaction((): SceneStateSnapshot & T => {
        const scene = manuscript.getActiveScene(sceneId);
        if (!scene) throw notFound("Scene was not found.");
        const projectId = scene.projectId;
        if (expectedProjectId && projectId !== expectedProjectId) throw crossProjectReference("Scene belongs to a different project.");
        const project = manuscript.getActiveProject(projectId);
        const chapter = manuscript.getActiveChapter(scene.chapterId);
        const book = chapter && manuscript.getActiveBook(chapter.bookId);
        if (!project || !chapter || !book || chapter.projectId !== projectId || book.projectId !== projectId || !scene.currentRevisionId) {
          throw notFound("The scene has no active manuscript location or revision.");
        }

        function requireEntity(id: string) {
          const entity = manuscript.getAnyEntity(id);
          if (!entity || entity.deletedAt !== null) throw notFound("Entity was not found.");
          if (entity.projectId !== projectId) throw crossProjectReference("Entity belongs to a different project.");
          return entity;
        }
        if (slot?.subjectEntityId) requireEntity(slot.subjectEntityId);
        if (slot?.objectEntityId) requireEntity(slot.objectEntityId);

        const povEntityId = mode === "strict_pov" ? requestedPov ?? scene.povEntityId : null;
        if (mode === "reader_safe" && requestedPov) requireEntity(requestedPov);
        if (mode === "strict_pov" && (!povEntityId || requireEntity(povEntityId).kind !== "character")) {
          throw new AppServiceError({ code: "POV_REQUIRED", status: 422, message: "Strict POV state requires an active character." });
        }

        const repo = createCanonRepository(sqlite, projectId);
        const anchor = manuscript.getSceneBoundaries(projectId, sceneId).find((row) => row.kind === boundary);
        if (!anchor || scene.seriesOrder === null) {
          throw new AppServiceError({ code: "INVALID_ANCHOR", status: 422, message: "The scene has no usable reader boundary." });
        }
        const ordinals = repo.getWorldOrdinals();
        const pointId = boundary === "entry" ? scene.worldEntryId : scene.worldExitId;
        const world = pointId === null ? undefined : ordinals.get(pointId);
        if (world === undefined) {
          throw new AppServiceError({ code: "WORLD_TIME_REQUIRED", status: 422, message: "Set the scene's world time before resolving this boundary." });
        }

        const heads = repo.listHeadVersions();
        const boundaryIds = new Set(heads.flatMap((head) => head.hideBoundaryId
          ? [head.revealBoundaryId, head.hideBoundaryId] : [head.revealBoundaryId]));
        const boundaries = new Map<string, BoundaryPosition>();
        for (const id of boundaryIds) {
          const position = repo.getBoundary(id);
          if (position?.projectId === projectId && position.seriesOrder !== null) {
            boundaries.set(id, [position.seriesOrder, position.edge]);
          }
        }

        const snapshot: SceneStateSnapshot = { sceneId, sourceRevisionId: scene.currentRevisionId, contextEpoch: project.contextEpoch, boundary, mode };
        return {
          ...snapshot,
          ...build({
            projectId, world, reader: [scene.seriesOrder, boundary === "entry" ? 0 : 1], mode, povEntityId, slot,
            heads, ordinals, boundaries,
            unavailableSourceVersions: new Set(provenance.listUnavailableCanonSources(projectId, boundary === "entry" ? sceneId : null)),
            activeEntityIds: new Set(repo.listActiveEntityIds()),
            dependencies: repo.listHeadDependencies(),
          }, snapshot),
        };
      })();
  }

  return {
    resolve(input: SceneStateRequest) { return evaluate(input, projectSceneState); },
    inspect(input: SceneStateRequest) { return evaluate(input, inspectSceneState); },
    withSnapshot: evaluate,
  };
}
