import { AppServiceError, crossProjectReference, notFound } from "./errors.ts";

export type BoundaryEdge = 0 | 1;
export type BoundaryPosition = readonly [number, BoundaryEdge];

export function compareBoundaryPositions(a: BoundaryPosition, b: BoundaryPosition): number {
  return a[0] - b[0] || a[1] - b[1];
}

export interface ReorderMoveInput {
  id: string;
  parentId: string;
  position: number;
}

export interface HierarchyBookState {
  id: string;
  orderIndex: number;
}

export interface HierarchyChapterState {
  id: string;
  bookId: string;
  orderIndex: number;
}

export interface HierarchySceneState {
  id: string;
  chapterId: string;
  orderIndex: number;
  title?: string;
  entryBoundaryId: string;
  exitBoundaryId: string;
}

export interface ReorderConflict {
  kind:
    | "REVERSED_REVEAL_INTERVAL"
    | "REVERSED_PASSAGE_COVERAGE"
    | "INVALID_PASSAGE_COVERAGE"
    | "MISSING_BOUNDARY_ANCHOR";
  recordId: string;
  logicalId?: string;
  predicate?: string;
  revealBoundaryId?: string;
  revealLabel?: string;
  hideBoundaryId?: string;
  hideLabel?: string;
  coversThroughBoundaryId?: string;
  coversThroughLabel?: string;
  message: string;
}

export interface CanonBoundaryCheckRow {
  versionId: string;
  logicalId: string;
  predicate?: string;
  revealBoundaryId: string;
  hideBoundaryId: string | null;
}

export interface PassageBoundaryCheckRow {
  passageId: string;
  approval: string;
  sourceSceneId: string;
  revealBoundaryId: string;
  coversThroughBoundaryId: string;
}

export interface ProposedHierarchyPlan {
  books: Array<{ id: string; orderIndex: number }>;
  chapters: Array<{ id: string; bookId: string; orderIndex: number }>;
  scenes: Array<{
    id: string;
    chapterId: string;
    orderIndex: number;
    seriesOrder: number;
    entryBoundaryId: string;
    exitBoundaryId: string;
  }>;
  boundaryPositions: Map<string, BoundaryPosition>;
  boundaryLabels: Map<string, string>;
  sceneEntryPositions: Map<string, BoundaryPosition>;
}

export function applyHierarchyMoves(params: {
  projectId: string;
  projectStartBoundaryId: string;
  books: HierarchyBookState[];
  chapters: HierarchyChapterState[];
  scenes: HierarchySceneState[];
  foreignEntityIds: Set<string>;
  archivedEntityIds: Set<string>;
  moves: ReorderMoveInput[];
}): ProposedHierarchyPlan {
  const { projectId, projectStartBoundaryId, books, chapters, scenes, foreignEntityIds, archivedEntityIds, moves } =
    params;

  const bookOrder = books
    .slice()
    .sort((a, b) => a.orderIndex - b.orderIndex || a.id.localeCompare(b.id, "en"))
    .map((b) => b.id);
  const bookSet = new Set(bookOrder);

  const chapterById = new Map<string, { id: string; bookId: string }>();
  const chaptersByBook = new Map<string, string[]>();
  for (const bookId of bookOrder) {
    chaptersByBook.set(bookId, []);
  }
  for (const ch of chapters.slice().sort((a, b) => a.orderIndex - b.orderIndex || a.id.localeCompare(b.id, "en"))) {
    chapterById.set(ch.id, { id: ch.id, bookId: ch.bookId });
    const list = chaptersByBook.get(ch.bookId);
    if (list) list.push(ch.id);
  }

  const sceneById = new Map<
    string,
    { id: string; chapterId: string; title: string; entryBoundaryId: string; exitBoundaryId: string }
  >();
  const scenesByChapter = new Map<string, string[]>();
  for (const chId of chapterById.keys()) {
    scenesByChapter.set(chId, []);
  }
  for (const sc of scenes.slice().sort((a, b) => a.orderIndex - b.orderIndex || a.id.localeCompare(b.id, "en"))) {
    sceneById.set(sc.id, {
      id: sc.id,
      chapterId: sc.chapterId,
      title: sc.title ?? sc.id,
      entryBoundaryId: sc.entryBoundaryId,
      exitBoundaryId: sc.exitBoundaryId,
    });
    const list = scenesByChapter.get(sc.chapterId);
    if (list) list.push(sc.id);
  }

  const seenMovedIds = new Set<string>();
  for (const move of moves) {
    if (seenMovedIds.has(move.id)) {
      throw new AppServiceError({
        code: "DUPLICATE_MOVE_TARGET",
        status: 422,
        message: "Duplicate node ID in reorder moves list.",
        details: { id: move.id },
      });
    }
    seenMovedIds.add(move.id);

    if (foreignEntityIds.has(move.id)) {
      throw crossProjectReference("Moved item belongs to a different project.");
    }
    if (foreignEntityIds.has(move.parentId)) {
      throw crossProjectReference("Target parent belongs to a different project.");
    }

    const isBook = bookSet.has(move.id);
    const isChapter = chapterById.has(move.id);
    const isScene = sceneById.has(move.id);

    if (!isBook && !isChapter && !isScene) {
      if (archivedEntityIds.has(move.id)) {
        throw notFound("Archived manuscript nodes cannot be reordered directly.", { id: move.id });
      }
      throw notFound("Reorder target was not found in this project.", { id: move.id });
    }

    if (isBook) {
      if (move.parentId !== projectId) {
        if (bookSet.has(move.parentId) || chapterById.has(move.parentId) || sceneById.has(move.parentId)) {
          throw new AppServiceError({
            code: "INVALID_PARENT",
            status: 422,
            message: "Books must remain direct children of the project.",
            details: { id: move.id, parentId: move.parentId },
          });
        }
        throw notFound("Target project parent was not found.", { parentId: move.parentId });
      }
      const idx = bookOrder.indexOf(move.id);
      bookOrder.splice(idx, 1);
      if (move.position < 0 || move.position > bookOrder.length) {
        throw new AppServiceError({
          code: "INVALID_MOVE_POSITION",
          status: 422,
          message: "Move position is out of bounds for books.",
          details: { id: move.id, position: move.position, maxPosition: bookOrder.length },
        });
      }
      bookOrder.splice(move.position, 0, move.id);
    } else if (isChapter) {
      if (!bookSet.has(move.parentId)) {
        if (
          move.parentId === projectId ||
          chapterById.has(move.parentId) ||
          sceneById.has(move.parentId)
        ) {
          throw new AppServiceError({
            code: "INVALID_PARENT",
            status: 422,
            message: "Chapters must belong to an active book in the same project.",
            details: { id: move.id, parentId: move.parentId },
          });
        }
        if (archivedEntityIds.has(move.parentId)) {
          throw notFound("Target book is archived.", { parentId: move.parentId });
        }
        throw notFound("Target book was not found in this project.", { parentId: move.parentId });
      }
      const chState = chapterById.get(move.id)!;
      const sourceList = chaptersByBook.get(chState.bookId)!;
      sourceList.splice(sourceList.indexOf(move.id), 1);

      const targetList = chaptersByBook.get(move.parentId)!;
      if (move.position < 0 || move.position > targetList.length) {
        throw new AppServiceError({
          code: "INVALID_MOVE_POSITION",
          status: 422,
          message: "Move position is out of bounds for target book chapters.",
          details: { id: move.id, parentId: move.parentId, position: move.position, maxPosition: targetList.length },
        });
      }
      targetList.splice(move.position, 0, move.id);
      chState.bookId = move.parentId;
    } else {
      // Scene move
      if (!chapterById.has(move.parentId)) {
        if (
          move.parentId === projectId ||
          bookSet.has(move.parentId) ||
          sceneById.has(move.parentId)
        ) {
          throw new AppServiceError({
            code: "INVALID_PARENT",
            status: 422,
            message: "Scenes must belong to an active chapter in the same project.",
            details: { id: move.id, parentId: move.parentId },
          });
        }
        if (archivedEntityIds.has(move.parentId)) {
          throw notFound("Target chapter is archived.", { parentId: move.parentId });
        }
        throw notFound("Target chapter was not found in this project.", { parentId: move.parentId });
      }
      const scState = sceneById.get(move.id)!;
      const sourceList = scenesByChapter.get(scState.chapterId)!;
      sourceList.splice(sourceList.indexOf(move.id), 1);

      const targetList = scenesByChapter.get(move.parentId)!;
      if (move.position < 0 || move.position > targetList.length) {
        throw new AppServiceError({
          code: "INVALID_MOVE_POSITION",
          status: 422,
          message: "Move position is out of bounds for target chapter scenes.",
          details: { id: move.id, parentId: move.parentId, position: move.position, maxPosition: targetList.length },
        });
      }
      targetList.splice(move.position, 0, move.id);
      scState.chapterId = move.parentId;
    }
  }

  const proposedBooks: ProposedHierarchyPlan["books"] = [];
  const proposedChapters: ProposedHierarchyPlan["chapters"] = [];
  const proposedScenes: ProposedHierarchyPlan["scenes"] = [];
  const boundaryPositions = new Map<string, BoundaryPosition>();
  const boundaryLabels = new Map<string, string>();
  const sceneEntryPositions = new Map<string, BoundaryPosition>();

  boundaryPositions.set(projectStartBoundaryId, [0, 0]);
  boundaryLabels.set(projectStartBoundaryId, "Project Start (#0)");

  let seriesOrder = 0;
  for (let bIdx = 0; bIdx < bookOrder.length; bIdx++) {
    const bookId = bookOrder[bIdx];
    proposedBooks.push({ id: bookId, orderIndex: bIdx });

    const chIds = chaptersByBook.get(bookId) ?? [];
    for (let cIdx = 0; cIdx < chIds.length; cIdx++) {
      const chapterId = chIds[cIdx];
      proposedChapters.push({ id: chapterId, bookId, orderIndex: cIdx });

      const scIds = scenesByChapter.get(chapterId) ?? [];
      for (let sIdx = 0; sIdx < scIds.length; sIdx++) {
        const sceneId = scIds[sIdx];
        const sc = sceneById.get(sceneId)!;
        seriesOrder += 1;
        const entryPos: BoundaryPosition = [seriesOrder, 0];
        const exitPos: BoundaryPosition = [seriesOrder, 1];
        proposedScenes.push({
          id: sceneId,
          chapterId,
          orderIndex: sIdx,
          seriesOrder,
          entryBoundaryId: sc.entryBoundaryId,
          exitBoundaryId: sc.exitBoundaryId,
        });
        boundaryPositions.set(sc.entryBoundaryId, entryPos);
        boundaryPositions.set(sc.exitBoundaryId, exitPos);
        boundaryLabels.set(sc.entryBoundaryId, `${sc.title} (#${seriesOrder} entry)`);
        boundaryLabels.set(sc.exitBoundaryId, `${sc.title} (#${seriesOrder} exit)`);
        sceneEntryPositions.set(sceneId, entryPos);
      }
    }
  }

  return {
    books: proposedBooks,
    chapters: proposedChapters,
    scenes: proposedScenes,
    boundaryPositions,
    boundaryLabels,
    sceneEntryPositions,
  };
}

export function validateBoundaryOrder(params: {
  boundaryPositions: Map<string, BoundaryPosition>;
  boundaryLabels?: Map<string, string>;
  sceneEntryPositions: Map<string, BoundaryPosition>;
  canonVersions: CanonBoundaryCheckRow[];
  contextPassages: PassageBoundaryCheckRow[];
}): ReorderConflict[] {
  const conflicts: ReorderConflict[] = [];
  const labelFor = (id: string | null | undefined) =>
    id ? (params.boundaryLabels?.get(id) ?? id) : "unbounded";

  for (const cv of params.canonVersions) {
    const revealPos = params.boundaryPositions.get(cv.revealBoundaryId);
    const hidePos = cv.hideBoundaryId ? params.boundaryPositions.get(cv.hideBoundaryId) : undefined;

    if (!revealPos || (cv.hideBoundaryId && !hidePos)) {
      conflicts.push({
        kind: "MISSING_BOUNDARY_ANCHOR",
        recordId: cv.versionId,
        logicalId: cv.logicalId,
        predicate: cv.predicate,
        revealBoundaryId: cv.revealBoundaryId,
        revealLabel: labelFor(cv.revealBoundaryId),
        hideBoundaryId: cv.hideBoundaryId ?? undefined,
        hideLabel: cv.hideBoundaryId ? labelFor(cv.hideBoundaryId) : undefined,
        message: `Active canon version ${cv.logicalId}${cv.predicate ? ` (${cv.predicate})` : ""} references a missing or archived boundary anchor.`,
      });
      continue;
    }

    if (hidePos && compareBoundaryPositions(revealPos, hidePos) >= 0) {
      const revealLabel = labelFor(cv.revealBoundaryId);
      const hideLabel = labelFor(cv.hideBoundaryId);
      conflicts.push({
        kind: "REVERSED_REVEAL_INTERVAL",
        recordId: cv.versionId,
        logicalId: cv.logicalId,
        predicate: cv.predicate,
        revealBoundaryId: cv.revealBoundaryId,
        revealLabel,
        hideBoundaryId: cv.hideBoundaryId ?? undefined,
        hideLabel,
        message: `Canon version ${cv.logicalId}${cv.predicate ? ` (${cv.predicate})` : ""} would reveal at ${revealLabel} at/after hide at ${hideLabel}.`,
      });
    }
  }

  for (const passage of params.contextPassages) {
    if (passage.approval === "rejected") continue;
    const revealPos = params.boundaryPositions.get(passage.revealBoundaryId);
    const coversPos = params.boundaryPositions.get(passage.coversThroughBoundaryId);
    const sourceEntryPos = params.sceneEntryPositions.get(passage.sourceSceneId);

    if (revealPos && coversPos && compareBoundaryPositions(revealPos, coversPos) > 0) {
      const revealLabel = labelFor(passage.revealBoundaryId);
      const coversLabel = labelFor(passage.coversThroughBoundaryId);
      conflicts.push({
        kind: "REVERSED_PASSAGE_COVERAGE",
        recordId: passage.passageId,
        revealBoundaryId: passage.revealBoundaryId,
        revealLabel,
        coversThroughBoundaryId: passage.coversThroughBoundaryId,
        coversThroughLabel: coversLabel,
        message: `Passage ${passage.passageId} would reveal at ${revealLabel} after its coverage ends at ${coversLabel}.`,
      });
    }

    if (sourceEntryPos && coversPos && compareBoundaryPositions(coversPos, sourceEntryPos) < 0) {
      const coversLabel = labelFor(passage.coversThroughBoundaryId);
      conflicts.push({
        kind: "INVALID_PASSAGE_COVERAGE",
        recordId: passage.passageId,
        coversThroughBoundaryId: passage.coversThroughBoundaryId,
        coversThroughLabel: coversLabel,
        message: `Passage ${passage.passageId} coverage (${coversLabel}) would precede its source scene.`,
      });
    }
  }

  return conflicts;
}
