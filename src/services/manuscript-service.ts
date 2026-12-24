import { createHash } from "node:crypto";
import type Database from "better-sqlite3";
import { runImmediateTransaction } from "../db/connection.ts";
import { findCanonIntervalConflicts } from "../domain/canon-intervals.ts";
import {
  deriveDocumentState,
  INITIAL_TIPTAP_DOCUMENT,
  validateTiptapDocument,
  type TiptapDocument,
} from "../domain/document.ts";
import {
  AppServiceError,
  badRequest,
  chronologyConflict,
  contextStale,
  crossProjectReference,
  idempotencyConflict,
  invalidChronology,
  notFound,
  reorderConflict,
  revisionConflict,
  stateConflict,
} from "../domain/errors.ts";
import {
  applyHierarchyMoves,
  validateBoundaryOrder,
  type ReorderMoveInput,
} from "../domain/hierarchy.ts";
import {
  assertOptionalAttributeValue,
  assertOptionalAuthorBeats,
  assertOptionalAuthorNotes,
  assertOptionalColorTag,
  assertOptionalGenre,
  assertOptionalSynopsis,
  assertValidEntityKind,
  assertValidOpaqueId,
  assertValidSceneBeatStatus,
  assertValidSceneStatus,
  assertValidTitle,
  assertValidWorldOrdinal,
  createOpaqueId,
  type EntityKind,
  type SceneBeatStatus,
  type SceneStatus,
} from "../domain/ids.ts";
import {
  literalSearchPattern,
  MANUSCRIPT_SEARCH_QUERY_LIMIT,
  MANUSCRIPT_SEARCH_RESULT_LIMIT,
  matchingExcerpt,
  type ManuscriptSearchResponse,
} from "../domain/manuscript-search.ts";
import {
  createManuscriptRepository,
  type BookRow,
  type ChapterRow,
  type ProjectRow,
  type SceneBoundaryRow,
  type SceneRevisionRow,
  type SceneRow,
} from "../repositories/manuscript-repository.ts";
import { createProvenanceRepository } from "../repositories/provenance-repository.ts";

export interface ProjectDto {
  id: string;
  title: string;
  genre: string;
  defaultContextMode: string;
  contextEpoch: number;
  canonRevision: number;
  projectStartBoundaryId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface BookDto {
  id: string;
  projectId: string;
  title: string;
  orderIndex: number;
  archived: boolean;
}

export interface ChapterDto {
  id: string;
  projectId: string;
  bookId: string;
  title: string;
  orderIndex: number;
  archived: boolean;
}

export interface WorldTimePointDto {
  id: string;
  projectId: string;
  ordinal: number;
  label: string;
  referencedBySceneCount: number;
  referencedByCanonCount: number;
}

export interface SceneTreeNodeDto {
  id: string;
  projectId: string;
  bookId: string;
  chapterId: string;
  title: string;
  orderIndex: number;
  seriesOrder: number | null;
  povEntityId: string | null;
  worldEntryId: string | null;
  worldExitId: string | null;
  worldEntryOrdinal: number | null;
  worldEntryLabel: string | null;
  worldExitOrdinal: number | null;
  worldExitLabel: string | null;
  currentRevisionId: string | null;
  entryBoundaryId: string | null;
  exitBoundaryId: string | null;
  status: SceneStatus;
  colorTag: string | null;
  synopsis: string;
  wordCount: number;
  updatedAt: string;
  archived: boolean;
}

export interface ProjectTreeChapterDto extends ChapterDto {
  scenes: SceneTreeNodeDto[];
}

export interface ProjectTreeBookDto extends BookDto {
  chapters: ProjectTreeChapterDto[];
}

export interface ProjectTreeDto {
  project: ProjectDto;
  contextEpoch: number;
  books: ProjectTreeBookDto[];
  archived: {
    books: BookDto[];
    chapters: ChapterDto[];
    scenes: SceneTreeNodeDto[];
  };
}

export interface SceneRevisionDto {
  id: string;
  projectId: string;
  sceneId: string;
  parentRevisionId: string | null;
  document: TiptapDocument;
  proseText: string;
  contentHash: string;
  wordCount: number;
  reason: string;
  createdAt: string;
}

export interface EntityAliasDto {
  id: string;
  projectId: string;
  entityId: string;
  alias: string;
  createdAt: string;
}

export interface EntityAttributeDto {
  id: string;
  projectId: string;
  entityId: string;
  attrKey: string;
  attrValue: string;
  sortOrder: number;
}

export interface EntityDto {
  id: string;
  projectId: string;
  kind: EntityKind;
  authorLabel: string;
  authorNotes: string;
  archived: boolean;
  aliases: EntityAliasDto[];
  attributes: EntityAttributeDto[];
}

export interface SceneBeatDto {
  id: string;
  projectId: string;
  sceneId: string;
  ordinal: number;
  summary: string;
  status: SceneBeatStatus;
  worldTimePointId: string | null;
  createdAt: string;
}

export interface SceneAttachmentDto {
  projectId: string;
  sceneId: string;
  entityId: string;
  kind: EntityKind;
  authorLabel: string;
  authorNotes: string;
  attachedBy: "author" | "detected";
}

export interface SceneDetailDto {
  scene: SceneTreeNodeDto & { authorBeats: string };
  currentRevision: SceneRevisionDto;
  boundaries: {
    entry: { id: string; kind: "entry" };
    exit: { id: string; kind: "exit" };
  };
  attachments: SceneAttachmentDto[];
  beats: SceneBeatDto[];
  contextEpoch: number;
}

export interface CreatedProjectResult {
  project: ProjectDto;
  book: BookDto;
  chapter: ChapterDto;
  scene: SceneTreeNodeDto;
  boundaries: {
    projectStart: { id: string; kind: "project_start" };
    entry: { id: string; kind: "entry" };
    exit: { id: string; kind: "exit" };
  };
  initialRevision: SceneRevisionDto;
}

export interface SaveSceneDocumentResult {
  sceneId: string;
  revisionId: string;
  contentHash: string;
  wordCount: number;
  contextEpoch: number;
  savedAt: string;
  reason: "autosave" | "snapshot" | "ai_accepted";
}

export interface ListSceneRevisionsResult {
  sceneId: string;
  projectId: string;
  currentRevisionId: string | null;
  total: number;
  limit: number;
  offset: number;
  hasMore: boolean;
  revisions: Array<SceneRevisionDto & { isCurrent: boolean }>;
}

export interface RestoreSceneRevisionResult {
  sceneId: string;
  revisionId: string;
  restoredFromRevisionId: string;
  document: TiptapDocument;
  proseText: string;
  contentHash: string;
  wordCount: number;
  contextEpoch: number;
  savedAt: string;
}

export interface ArchiveSceneResult {
  sceneId: string;
  archivedAt: string;
  contextEpoch: number;
  tree: ProjectTreeDto;
}

export interface UnarchiveSceneResult {
  scene: SceneTreeNodeDto;
  contextEpoch: number;
  tree: ProjectTreeDto;
}

function toProjectDto(row: ProjectRow, projectStartBoundaryId: string | null): ProjectDto {
  return {
    id: row.id,
    title: row.title,
    genre: row.genre,
    defaultContextMode: row.defaultContextMode,
    contextEpoch: row.contextEpoch,
    canonRevision: row.canonRevision,
    projectStartBoundaryId,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function toBookDto(row: BookRow): BookDto {
  return {
    id: row.id,
    projectId: row.projectId,
    title: row.title,
    orderIndex: row.orderIndex,
    archived: row.deletedAt !== null,
  };
}

function toChapterDto(row: ChapterRow): ChapterDto {
  return {
    id: row.id,
    projectId: row.projectId,
    bookId: row.bookId,
    title: row.title,
    orderIndex: row.orderIndex,
    archived: row.deletedAt !== null,
  };
}

function toSceneNodeDto(
  row: SceneRow,
  bookId: string,
  entryBoundaryId: string | null,
  exitBoundaryId: string | null,
  worldPointsById?: ReadonlyMap<string, { ordinal: number; label: string }>,
  wordCount = 0,
): SceneTreeNodeDto {
  const entryPoint = row.worldEntryId ? worldPointsById?.get(row.worldEntryId) : undefined;
  const exitPoint = row.worldExitId ? worldPointsById?.get(row.worldExitId) : undefined;
  return {
    id: row.id,
    projectId: row.projectId,
    bookId,
    chapterId: row.chapterId,
    title: row.title,
    orderIndex: row.orderIndex,
    seriesOrder: row.seriesOrder,
    povEntityId: row.povEntityId,
    worldEntryId: row.worldEntryId,
    worldExitId: row.worldExitId,
    worldEntryOrdinal: entryPoint?.ordinal ?? null,
    worldEntryLabel: entryPoint?.label ?? null,
    worldExitOrdinal: exitPoint?.ordinal ?? null,
    worldExitLabel: exitPoint?.label ?? null,
    currentRevisionId: row.currentRevisionId,
    entryBoundaryId,
    exitBoundaryId,
    status: (row.status as SceneStatus) ?? "drafting",
    colorTag: row.colorTag ?? null,
    synopsis: row.synopsis ?? "",
    wordCount,
    updatedAt: row.updatedAt,
    archived: row.deletedAt !== null,
  };
}

function toRevisionDto(row: SceneRevisionRow): SceneRevisionDto {
  return {
    id: row.id,
    projectId: row.projectId,
    sceneId: row.sceneId,
    parentRevisionId: row.parentRevisionId,
    document: JSON.parse(row.documentJson) as TiptapDocument,
    proseText: row.proseText,
    contentHash: row.contentHash,
    wordCount: row.wordCount,
    reason: row.reason,
    createdAt: row.createdAt,
  };
}

export function createManuscriptService(sqlite: Database.Database) {
  const repo = createManuscriptRepository(sqlite);
  const provenance = createProvenanceRepository(sqlite);

  function createProjectHierarchyInsideTx(title: string, genre: string): CreatedProjectResult {
    const now = new Date().toISOString();
    const projectId = createOpaqueId("prj");
    const projectStartBoundaryId = createOpaqueId("bnd");
    const bookId = createOpaqueId("bk");
    const chapterId = createOpaqueId("ch");
    const sceneId = createOpaqueId("scn");
    const entryBoundaryId = createOpaqueId("bnd");
    const exitBoundaryId = createOpaqueId("bnd");
    const revisionId = createOpaqueId("rev");

    // 1. Project
    const projectRow = repo.insertProject({
      id: projectId,
      title,
      genre,
      createdAt: now,
      updatedAt: now,
    });

    // 2. Project-start boundary anchor
    repo.insertProjectStartBoundary(projectStartBoundaryId, projectId);

    // 3. Initial book and chapter
    const bookRow = repo.insertBook({
      id: bookId,
      projectId,
      title: "Book 1",
      orderIndex: 0,
    });
    const chapterRow = repo.insertChapter({
      id: chapterId,
      projectId,
      bookId,
      title: "Chapter 1",
      orderIndex: 0,
    });

    // 4. Initial scene with unknown world coordinates and NULL current_revision_id first
    repo.insertSceneWithoutCurrentRevision({
      id: sceneId,
      projectId,
      chapterId,
      title: "Scene 1",
      orderIndex: 0,
      seriesOrder: 1,
      updatedAt: now,
    });

    // 5. Scene entry and exit boundaries
    repo.insertSceneBoundary({
      id: entryBoundaryId,
      projectId,
      sceneId,
      kind: "entry",
    });
    repo.insertSceneBoundary({
      id: exitBoundaryId,
      projectId,
      sceneId,
      kind: "exit",
    });

    // 6. Initial immutable revision
    const docState = deriveDocumentState(INITIAL_TIPTAP_DOCUMENT);
    const revisionRow = repo.insertInitialSceneRevision({
      id: revisionId,
      projectId,
      sceneId,
      documentJson: docState.documentJson,
      proseText: docState.proseText,
      contentHash: docState.contentHash,
      wordCount: docState.wordCount,
      createdAt: now,
    });

    // 7. Set current_revision_id last
    const finalSceneRow = repo.setSceneCurrentRevision(projectId, sceneId, revisionId, now);

    return {
      project: toProjectDto(projectRow, projectStartBoundaryId),
      book: toBookDto(bookRow),
      chapter: toChapterDto(chapterRow),
      scene: toSceneNodeDto(finalSceneRow, bookRow.id, entryBoundaryId, exitBoundaryId),
      boundaries: {
        projectStart: { id: projectStartBoundaryId, kind: "project_start" },
        entry: { id: entryBoundaryId, kind: "entry" },
        exit: { id: exitBoundaryId, kind: "exit" },
      },
      initialRevision: toRevisionDto(revisionRow),
    };
  }

  function loadWorldPointMap(projectId: string): Map<string, { ordinal: number; label: string }> {
    const points = repo.listWorldTimePointsWithUsage(projectId);
    return new Map(points.map((pt) => [pt.id, { ordinal: pt.ordinal, label: pt.label }]));
  }

  // Caller owns the transaction, reading-order recompute and epoch bump.
  function insertBlankScene(chapter: ChapterRow, title: string, now: string) {
    const sceneId = createOpaqueId("scn");
    const entryBoundaryId = createOpaqueId("bnd");
    const exitBoundaryId = createOpaqueId("bnd");
    const revisionId = createOpaqueId("rev");

    repo.insertSceneWithoutCurrentRevision({
      id: sceneId,
      projectId: chapter.projectId,
      chapterId: chapter.id,
      title,
      orderIndex: repo.getNextSceneOrderIndex(chapter.projectId, chapter.id),
      seriesOrder: null,
      updatedAt: now,
    });

    repo.insertSceneBoundary({
      id: entryBoundaryId,
      projectId: chapter.projectId,
      sceneId,
      kind: "entry",
    });
    repo.insertSceneBoundary({
      id: exitBoundaryId,
      projectId: chapter.projectId,
      sceneId,
      kind: "exit",
    });

    const docState = deriveDocumentState(INITIAL_TIPTAP_DOCUMENT);
    const revisionRow = repo.insertInitialSceneRevision({
      id: revisionId,
      projectId: chapter.projectId,
      sceneId,
      documentJson: docState.documentJson,
      proseText: docState.proseText,
      contentHash: docState.contentHash,
      wordCount: docState.wordCount,
      createdAt: now,
    });

    repo.setSceneCurrentRevision(chapter.projectId, sceneId, revisionId, now);
    return { sceneId, entryBoundaryId, exitBoundaryId, revisionRow };
  }

  function buildProjectTree(project: ProjectRow): ProjectTreeDto {
    const startBoundary = repo.getProjectStartBoundary(project.id);
    const allBooks = repo.listProjectBooks(project.id);
    const allChapters = repo.listProjectChapters(project.id);
    const allScenes = repo.listProjectScenes(project.id);
    const allBoundaries = repo.listProjectBoundaries(project.id);
    const worldPointsById = loadWorldPointMap(project.id);
    const wordCountsByScene = repo.listProjectSceneWordCounts(project.id);

    const boundariesByScene = new Map<string, { entry: string | null; exit: string | null }>();
    for (const boundary of allBoundaries) {
      if (!boundary.sceneId) continue;
      const entry = boundariesByScene.get(boundary.sceneId) ?? { entry: null, exit: null };
      if (boundary.kind === "entry") entry.entry = boundary.id;
      else if (boundary.kind === "exit") entry.exit = boundary.id;
      boundariesByScene.set(boundary.sceneId, entry);
    }

    const chapterToBook = new Map<string, string>();
    for (const ch of allChapters) {
      chapterToBook.set(ch.id, ch.bookId);
    }

    const activeBooks = allBooks.filter((b) => b.deletedAt === null);
    const archivedBooks = allBooks.filter((b) => b.deletedAt !== null).map(toBookDto);

    const activeBookIds = new Set(activeBooks.map((b) => b.id));
    const activeChapters = allChapters.filter((c) => c.deletedAt === null && activeBookIds.has(c.bookId));
    const archivedChapters = allChapters
      .filter((c) => c.deletedAt !== null || !activeBookIds.has(c.bookId))
      .map(toChapterDto);

    const activeChapterIds = new Set(activeChapters.map((c) => c.id));
    const activeScenes = allScenes.filter((s) => s.deletedAt === null && activeChapterIds.has(s.chapterId));
    const archivedScenes = allScenes
      .filter((s) => s.deletedAt !== null || !activeChapterIds.has(s.chapterId))
      .map((s) => {
        const b = boundariesByScene.get(s.id);
        return toSceneNodeDto(
          s,
          chapterToBook.get(s.chapterId) ?? "",
          b?.entry ?? null,
          b?.exit ?? null,
          worldPointsById,
          wordCountsByScene.get(s.id) ?? 0,
        );
      });

    const chaptersByBook = new Map<string, ProjectTreeChapterDto[]>();
    for (const b of activeBooks) {
      chaptersByBook.set(b.id, []);
    }

    const scenesByChapter = new Map<string, SceneTreeNodeDto[]>();
    for (const c of activeChapters) {
      scenesByChapter.set(c.id, []);
    }

    for (const sc of activeScenes) {
      const b = boundariesByScene.get(sc.id);
      const bookId = chapterToBook.get(sc.chapterId)!;
      scenesByChapter
        .get(sc.chapterId)
        ?.push(
          toSceneNodeDto(
            sc,
            bookId,
            b?.entry ?? null,
            b?.exit ?? null,
            worldPointsById,
            wordCountsByScene.get(sc.id) ?? 0,
          ),
        );
    }

    for (const scList of scenesByChapter.values()) {
      scList.sort((a, b) => a.orderIndex - b.orderIndex || a.id.localeCompare(b.id, "en"));
    }

    for (const ch of activeChapters) {
      chaptersByBook.get(ch.bookId)?.push({
        ...toChapterDto(ch),
        scenes: scenesByChapter.get(ch.id) ?? [],
      });
    }

    for (const chList of chaptersByBook.values()) {
      chList.sort((a, b) => a.orderIndex - b.orderIndex || a.id.localeCompare(b.id, "en"));
    }

    const treeBooks: ProjectTreeBookDto[] = activeBooks
      .slice()
      .sort((a, b) => a.orderIndex - b.orderIndex || a.id.localeCompare(b.id, "en"))
      .map((b) => ({
        ...toBookDto(b),
        chapters: chaptersByBook.get(b.id) ?? [],
      }));

    return {
      project: toProjectDto(project, startBoundary?.id ?? null),
      contextEpoch: project.contextEpoch,
      books: treeBooks,
      archived: {
        books: archivedBooks,
        chapters: archivedChapters,
        scenes: archivedScenes,
      },
    };
  }

  return {
    ensureFirstManuscriptSeed(): { seeded: boolean; projectId: string | null } {
      return runImmediateTransaction(sqlite, () => {
        if (repo.countAllProjects() > 0) {
          const active = repo.listActiveProjects();
          return { seeded: false, projectId: active[0]?.id ?? null };
        }
        const created = createProjectHierarchyInsideTx("Untitled Novel", "");
        return { seeded: true, projectId: created.project.id };
      });
    },

    listProjects(): ProjectDto[] {
      const rows = repo.listActiveProjects();
      return rows.map((row) => {
        const start = repo.getProjectStartBoundary(row.id);
        return toProjectDto(row, start?.id ?? null);
      });
    },

    createProject(input: { title: unknown; genre?: unknown }): CreatedProjectResult {
      const title = assertValidTitle(input.title, "title");
      const genre = assertOptionalGenre(input.genre);
      return runImmediateTransaction(sqlite, () => createProjectHierarchyInsideTx(title, genre));
    },

    updateProjectDetails(input: {
      projectId: unknown; title: unknown; genre: unknown; expectedContextEpoch: unknown;
    }): ProjectDto {
      const projectId = assertValidOpaqueId(input.projectId, "projectId");
      const title = assertValidTitle(input.title);
      if (typeof input.genre !== "string") throw badRequest("Genre must be a string.");
      const genre = assertOptionalGenre(input.genre);
      const epoch = input.expectedContextEpoch;
      if (typeof epoch !== "number" || !Number.isSafeInteger(epoch) || epoch < 0) {
        throw badRequest("A valid expectedContextEpoch is required.");
      }
      return runImmediateTransaction(sqlite, () => {
        const project = repo.getActiveProject(projectId);
        if (!project) throw notFound("Project was not found.", { projectId });
        if (project.contextEpoch !== epoch) throw contextStale(epoch, project.contextEpoch);
        if (title !== project.title || genre !== project.genre) {
          repo.updateProjectDetails(projectId, title, genre);
          repo.incrementProjectContextEpoch(projectId, new Date().toISOString());
        }
        return toProjectDto(repo.getActiveProject(projectId)!, repo.getProjectStartBoundary(projectId)?.id ?? null);
      });
    },

    getProjectTree(projectIdInput: unknown): ProjectTreeDto {
      const projectId = assertValidOpaqueId(projectIdInput, "projectId");
      const project = repo.getActiveProject(projectId);
      if (!project) {
        throw notFound("Project was not found.", { projectId });
      }
      return buildProjectTree(project);
    },

    searchManuscript(projectIdInput: unknown, queryInput: unknown): ManuscriptSearchResponse {
      const projectId = assertValidOpaqueId(projectIdInput, "projectId");
      const query = assertValidTitle(queryInput, "query", MANUSCRIPT_SEARCH_QUERY_LIMIT);
      if (!repo.getActiveProject(projectId)) {
        throw notFound("Project was not found.", { projectId });
      }

      const pattern = literalSearchPattern(query);
      const hits: ManuscriptSearchResponse["hits"] = [];
      for (const { proseText, ...scene } of repo.iterateSearchableScenes(projectId)) {
        const excerpt = matchingExcerpt(proseText, pattern);
        if (excerpt === null && !pattern.test(scene.sceneTitle)) continue;
        if (hits.length === MANUSCRIPT_SEARCH_RESULT_LIMIT) return { hits, hasMore: true };
        hits.push({ ...scene, excerpt });
      }
      return { hits, hasMore: false };
    },

    createBook(input: { projectId: unknown; title: unknown }): { book: BookDto; contextEpoch: number } {
      const projectId = assertValidOpaqueId(input.projectId, "projectId");
      const title = assertValidTitle(input.title, "title");

      return runImmediateTransaction(sqlite, () => {
        const project = repo.getActiveProject(projectId);
        if (!project) {
          throw notFound("Project was not found.", { projectId });
        }
        const now = new Date().toISOString();
        const bookRow = repo.insertBook({
          id: createOpaqueId("bk"),
          projectId,
          title,
          orderIndex: repo.getNextBookOrderIndex(projectId),
        });
        const contextEpoch = repo.incrementProjectContextEpoch(projectId, now);
        return { book: toBookDto(bookRow), contextEpoch };
      });
    },

    createChapter(input: {
      bookId: unknown;
      title: unknown;
      projectId?: unknown;
    }): { chapter: ChapterDto; contextEpoch: number } {
      const bookId = assertValidOpaqueId(input.bookId, "bookId");
      const title = assertValidTitle(input.title, "title");
      const expectedProjectId =
        input.projectId !== undefined ? assertValidOpaqueId(input.projectId, "projectId") : undefined;

      return runImmediateTransaction(sqlite, () => {
        const book = repo.getActiveBook(bookId);
        if (!book) {
          throw notFound("Book was not found.", { bookId });
        }
        if (expectedProjectId !== undefined && book.projectId !== expectedProjectId) {
          throw crossProjectReference("Book belongs to a different project.");
        }
        const project = repo.getActiveProject(book.projectId);
        if (!project) {
          throw notFound("Parent project is archived or missing.", { projectId: book.projectId });
        }

        const now = new Date().toISOString();
        const chapterRow = repo.insertChapter({
          id: createOpaqueId("ch"),
          projectId: book.projectId,
          bookId: book.id,
          title,
          orderIndex: repo.getNextChapterOrderIndex(book.projectId, book.id),
        });
        const contextEpoch = repo.incrementProjectContextEpoch(book.projectId, now);
        return { chapter: toChapterDto(chapterRow), contextEpoch };
      });
    },

    appendOutline(input: {
      projectId: unknown; bookId: unknown; chapterId?: unknown; expectedContextEpoch: unknown; cards: unknown;
    }): ProjectTreeDto {
      const projectId = assertValidOpaqueId(input.projectId, "projectId");
      const bookId = assertValidOpaqueId(input.bookId, "bookId");
      const chapterId = input.chapterId === undefined ? null : assertValidOpaqueId(input.chapterId, "chapterId");
      const epoch = input.expectedContextEpoch;
      if (typeof epoch !== "number" || !Number.isSafeInteger(epoch) || epoch < 0) {
        throw badRequest("A valid expectedContextEpoch is required.");
      }
      if (!Array.isArray(input.cards) || !input.cards.length || input.cards.length > 12) {
        throw badRequest("Choose between one and twelve scene cards.");
      }
      const cards = input.cards.map(card => {
        if (!card || typeof card !== "object" || Array.isArray(card) ||
            Object.keys(card).some(key => key !== "title" && key !== "synopsis")) {
          throw badRequest("Each card needs a title and an optional synopsis.");
        }
        return { title: assertValidTitle(card.title), synopsis: assertOptionalSynopsis(card.synopsis) };
      });

      return runImmediateTransaction(sqlite, () => {
        const book = repo.getActiveBook(bookId);
        if (!book || book.projectId !== projectId) throw notFound("Book not found in this project.");
        const project = repo.getActiveProject(book.projectId);
        if (!project) throw notFound("Project not found.");
        if (project.contextEpoch !== epoch) throw contextStale(epoch, project.contextEpoch);
        const destination = chapterId ? repo.getActiveChapter(chapterId) : null;
        if (chapterId && (!destination || destination.bookId !== book.id || destination.projectId !== project.id)) {
          throw badRequest("Select an active chapter in this book.");
        }
        const now = new Date().toISOString();
        for (const card of cards) {
          const chapter = destination ?? repo.insertChapter({
            id: createOpaqueId("ch"), projectId: project.id, bookId: book.id,
            title: card.title, orderIndex: repo.getNextChapterOrderIndex(project.id, book.id),
          });
          const { sceneId } = insertBlankScene(chapter, card.title, now);
          repo.updateSceneMetadataFields(sceneId, project.id, {
            synopsis: card.synopsis, status: "outline", updatedAt: now,
          });
        }
        // Appending cards must not mark every earlier scene as recently edited.
        repo.recomputeActiveSeriesOrder(project.id, null);
        repo.incrementProjectContextEpoch(project.id, now);
        return buildProjectTree(repo.getActiveProject(project.id)!);
      });
    },

    createScene(input: {
      chapterId: unknown;
      title: unknown;
      projectId?: unknown;
      bookId?: unknown;
    }): {
      scene: SceneTreeNodeDto;
      boundaries: { entry: { id: string; kind: "entry" }; exit: { id: string; kind: "exit" } };
      initialRevision: SceneRevisionDto;
      contextEpoch: number;
    } {
      const chapterId = assertValidOpaqueId(input.chapterId, "chapterId");
      const title = assertValidTitle(input.title, "title");
      const expectedProjectId =
        input.projectId !== undefined ? assertValidOpaqueId(input.projectId, "projectId") : undefined;
      const expectedBookId = input.bookId !== undefined ? assertValidOpaqueId(input.bookId, "bookId") : undefined;

      return runImmediateTransaction(sqlite, () => {
        const chapter = repo.getActiveChapter(chapterId);
        if (!chapter) {
          throw notFound("Chapter was not found.", { chapterId });
        }
        if (expectedProjectId !== undefined && chapter.projectId !== expectedProjectId) {
          throw crossProjectReference("Chapter belongs to a different project.");
        }
        if (expectedBookId !== undefined && chapter.bookId !== expectedBookId) {
          throw crossProjectReference("Chapter belongs to a different book.");
        }

        const book = repo.getActiveBook(chapter.bookId);
        if (!book || book.projectId !== chapter.projectId) {
          throw notFound("Parent book is archived or missing.", { bookId: chapter.bookId });
        }
        const project = repo.getActiveProject(chapter.projectId);
        if (!project) {
          throw notFound("Parent project is archived or missing.", { projectId: chapter.projectId });
        }

        const now = new Date().toISOString();
        const { sceneId, entryBoundaryId, exitBoundaryId, revisionRow } = insertBlankScene(chapter, title, now);
        repo.recomputeActiveSeriesOrder(chapter.projectId, now);
        const finalSceneRow = repo.getActiveScene(sceneId)!;
        const contextEpoch = repo.incrementProjectContextEpoch(chapter.projectId, now);

        return {
          scene: toSceneNodeDto(finalSceneRow, book.id, entryBoundaryId, exitBoundaryId),
          boundaries: {
            entry: { id: entryBoundaryId, kind: "entry" },
            exit: { id: exitBoundaryId, kind: "exit" },
          },
          initialRevision: toRevisionDto(revisionRow),
          contextEpoch,
        };
      });
    },

    getScene(
      sceneIdInput: unknown,
      expectedProjectIdInput?: unknown,
      options?: { includeArchived?: boolean },
    ): SceneDetailDto {
      const sceneId = assertValidOpaqueId(sceneIdInput, "sceneId");
      const expectedProjectId =
        expectedProjectIdInput !== undefined
          ? assertValidOpaqueId(expectedProjectIdInput, "projectId")
          : undefined;

      const scene = options?.includeArchived ? repo.getAnyScene(sceneId) : repo.getActiveScene(sceneId);
      if (!scene) {
        throw notFound("Scene was not found.", { sceneId });
      }
      if (expectedProjectId !== undefined && scene.projectId !== expectedProjectId) {
        throw crossProjectReference("Scene belongs to a different project.");
      }

      const chapter = options?.includeArchived
        ? repo.getAnyChapter(scene.chapterId)
        : repo.getActiveChapter(scene.chapterId);
      if (!chapter || chapter.projectId !== scene.projectId) {
        throw notFound("Scene parent chapter is archived or missing.", { sceneId });
      }
      const book = options?.includeArchived ? repo.getAnyBook(chapter.bookId) : repo.getActiveBook(chapter.bookId);
      if (!book || book.projectId !== scene.projectId) {
        throw notFound("Scene parent book is archived or missing.", { sceneId });
      }
      const project = repo.getActiveProject(scene.projectId);
      if (!project) {
        throw notFound("Scene parent project is archived or missing.", { sceneId });
      }
      if (!scene.currentRevisionId) {
        throw notFound("Scene has no current revision.", { sceneId });
      }

      const revision = repo.getSceneRevision(scene.projectId, scene.id, scene.currentRevisionId);
      if (!revision) {
        throw notFound("Current scene revision could not be loaded.", { sceneId });
      }

      const boundaries = repo.getSceneBoundaries(scene.projectId, scene.id);
      const entry = boundaries.find((b) => b.kind === "entry");
      const exit = boundaries.find((b) => b.kind === "exit");
      if (!entry || !exit) {
        throw notFound("Scene boundaries are missing.", { sceneId });
      }

      const attachments = repo.listSceneAttachments(scene.projectId, scene.id).map((a) => ({
        projectId: a.projectId,
        sceneId: a.sceneId,
        entityId: a.entityId,
        kind: a.kind as EntityKind,
        authorLabel: a.authorLabel,
        authorNotes: a.authorNotes,
        attachedBy: a.attachedBy as "author" | "detected",
      }));

      const worldPointsById = loadWorldPointMap(scene.projectId);
      const beats = repo.listSceneBeats(scene.projectId, scene.id).map((b) => ({
        id: b.id,
        projectId: b.projectId,
        sceneId: b.sceneId,
        ordinal: b.ordinal,
        summary: b.summary,
        status: b.status as SceneBeatStatus,
        worldTimePointId: b.worldTimePointId,
        createdAt: b.createdAt,
      }));

      return {
        scene: {
          ...toSceneNodeDto(scene, book.id, entry.id, exit.id, worldPointsById, revision.wordCount),
          authorBeats: scene.authorBeats,
        },
        currentRevision: toRevisionDto(revision),
        boundaries: {
          entry: { id: entry.id, kind: "entry" },
          exit: { id: exit.id, kind: "exit" },
        },
        attachments,
        beats,
        contextEpoch: project.contextEpoch,
      };
    },

    reorderHierarchy(input: {
      projectId: unknown;
      expectedContextEpoch: unknown;
      moves: unknown;
    }): ProjectTreeDto {
      const projectId = assertValidOpaqueId(input.projectId, "projectId");
      if (
        typeof input.expectedContextEpoch !== "number" ||
        !Number.isInteger(input.expectedContextEpoch) ||
        input.expectedContextEpoch < 0
      ) {
        throw badRequest("expectedContextEpoch must be a non-negative integer.");
      }
      if (!Array.isArray(input.moves) || input.moves.length === 0) {
        throw badRequest("moves must be a non-empty array.");
      }
      if (input.moves.length > 500) {
        throw badRequest("moves cannot exceed 500 items per request.");
      }

      const validatedMoves: ReorderMoveInput[] = input.moves.map((raw, index) => {
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
          throw badRequest(`moves[${index}] must be an object.`);
        }
        const record = raw as Record<string, unknown>;
        const id = assertValidOpaqueId(record.id, `moves[${index}].id`);
        const parentId = assertValidOpaqueId(record.parentId, `moves[${index}].parentId`);
        if (
          typeof record.position !== "number" ||
          !Number.isInteger(record.position) ||
          record.position < 0
        ) {
          throw badRequest(`moves[${index}].position must be a non-negative integer.`);
        }
        return { id, parentId, position: record.position };
      });

      const expectedContextEpoch = input.expectedContextEpoch;

      return runImmediateTransaction(sqlite, () => {
        const project = repo.getActiveProject(projectId);
        if (!project) {
          throw notFound("Project was not found.", { projectId });
        }
        if (project.contextEpoch !== expectedContextEpoch) {
          throw contextStale(expectedContextEpoch, project.contextEpoch);
        }

        const startBoundary = repo.getProjectStartBoundary(projectId);
        if (!startBoundary) {
          throw notFound("Project start anchor is missing.", { projectId });
        }

        const allBooks = repo.listProjectBooks(projectId);
        const activeBooks = allBooks.filter((b) => b.deletedAt === null);
        const activeBookIds = new Set(activeBooks.map((b) => b.id));

        const allChapters = repo.listProjectChapters(projectId);
        const activeChapters = allChapters.filter((c) => c.deletedAt === null && activeBookIds.has(c.bookId));
        const activeChapterIds = new Set(activeChapters.map((c) => c.id));

        const allScenes = repo.listProjectScenes(projectId);
        const activeScenes = allScenes.filter((s) => s.deletedAt === null && activeChapterIds.has(s.chapterId));

        const boundaries = repo.listProjectBoundaries(projectId);
        const sceneBoundaryMap = new Map<string, { entry?: string; exit?: string }>();
        for (const b of boundaries) {
          if (!b.sceneId) continue;
          const pair = sceneBoundaryMap.get(b.sceneId) ?? {};
          if (b.kind === "entry") pair.entry = b.id;
          else if (b.kind === "exit") pair.exit = b.id;
          sceneBoundaryMap.set(b.sceneId, pair);
        }

        const candidateIds = Array.from(
          new Set(validatedMoves.flatMap((m) => [m.id, m.parentId])),
        );
        const { foreignEntityIds, archivedEntityIds } = repo.findForeignAndArchivedIds(projectId, candidateIds);

        const plan = applyHierarchyMoves({
          projectId,
          projectStartBoundaryId: startBoundary.id,
          books: activeBooks.map((b) => ({ id: b.id, orderIndex: b.orderIndex })),
          chapters: activeChapters.map((c) => ({ id: c.id, bookId: c.bookId, orderIndex: c.orderIndex })),
          scenes: activeScenes.map((s) => {
            const pair = sceneBoundaryMap.get(s.id);
            if (!pair?.entry || !pair.exit) {
              throw notFound("Scene temporal anchors are missing.", { sceneId: s.id });
            }
            return {
              id: s.id,
              chapterId: s.chapterId,
              orderIndex: s.orderIndex,
              title: s.title,
              entryBoundaryId: pair.entry,
              exitBoundaryId: pair.exit,
            };
          }),
          foreignEntityIds,
          archivedEntityIds,
          moves: validatedMoves,
        });

        const canonRows = repo.listValidCanonHeadBoundaries(projectId);
        const passageRows = repo.getPassageBoundaryRowsForProject(projectId);
        const conflicts = validateBoundaryOrder({
          boundaryPositions: plan.boundaryPositions,
          boundaryLabels: plan.boundaryLabels,
          sceneEntryPositions: plan.sceneEntryPositions,
          canonVersions: canonRows,
          contextPassages: passageRows,
        });

        if (conflicts.length > 0) {
          throw reorderConflict(conflicts as unknown as Array<Record<string, unknown>>);
        }

        const now = new Date().toISOString();
        repo.applyReorderPlan(projectId, plan, now);
        repo.incrementProjectContextEpoch(projectId, now);

        const updatedProject = repo.getActiveProject(projectId)!;
        return buildProjectTree(updatedProject);
      });
    },

    saveSceneDocument(input: {
      sceneId: unknown;
      baseRevisionId: unknown;
      clientMutationId: unknown;
      document: unknown;
      projectId?: unknown;
      reason?: unknown;
    }, options?: { acceptedAi?: boolean }): SaveSceneDocumentResult {
      const sceneId = assertValidOpaqueId(input.sceneId, "sceneId");
      const baseRevisionId = assertValidOpaqueId(input.baseRevisionId, "baseRevisionId");
      const clientMutationId = assertValidOpaqueId(input.clientMutationId, "clientMutationId");
      const expectedProjectId =
        input.projectId !== undefined ? assertValidOpaqueId(input.projectId, "projectId") : undefined;
      let reason: "autosave" | "snapshot" | "ai_accepted" = options?.acceptedAi ? "ai_accepted" : "autosave";
      if (input.reason !== undefined) {
        if (input.reason !== "autosave" && input.reason !== "snapshot") {
          throw badRequest('reason must be "autosave" or "snapshot".', { field: "reason" });
        }
        reason = input.reason;
      }

      const validatedDocument = validateTiptapDocument(input.document);
      const docState = deriveDocumentState(validatedDocument);
      const requestHash = createHash("sha256")
        .update(JSON.stringify({ sceneId, baseRevisionId, reason, documentJson: docState.documentJson }), "utf8")
        .digest("hex");

      return runImmediateTransaction(sqlite, () => {
        const scene = repo.getActiveScene(sceneId);
        if (!scene) {
          throw notFound("Scene was not found.", { sceneId });
        }
        if (expectedProjectId !== undefined && scene.projectId !== expectedProjectId) {
          throw crossProjectReference("Scene belongs to a different project.");
        }

        const chapter = repo.getActiveChapter(scene.chapterId);
        if (!chapter || chapter.projectId !== scene.projectId) {
          throw notFound("Scene parent chapter is archived or missing.", { sceneId });
        }
        const book = repo.getActiveBook(chapter.bookId);
        if (!book || book.projectId !== scene.projectId) {
          throw notFound("Scene parent book is archived or missing.", { sceneId });
        }
        const project = repo.getActiveProject(scene.projectId);
        if (!project) {
          throw notFound("Scene parent project is archived or missing.", { sceneId });
        }

        const existingReceipt = repo.getIdempotencyRequest(
          scene.projectId,
          "scene_document_save",
          clientMutationId,
        );
        if (existingReceipt) {
          if (existingReceipt.requestHash !== requestHash) {
            throw idempotencyConflict();
          }
          if (existingReceipt.status === "completed" && existingReceipt.responseJson) {
            return JSON.parse(existingReceipt.responseJson) as SaveSceneDocumentResult;
          }
        }

        if (!scene.currentRevisionId) {
          throw notFound("Scene has no current revision.", { sceneId });
        }

        if (scene.currentRevisionId !== baseRevisionId) {
          const currentRevisionRow = repo.getSceneRevision(scene.projectId, scene.id, scene.currentRevisionId);
          throw revisionConflict({
            currentRevisionId: scene.currentRevisionId,
            currentRevision: currentRevisionRow ? toRevisionDto(currentRevisionRow) : undefined,
          });
        }

        const now = new Date().toISOString();
        const newRevisionId = createOpaqueId("rev");

        repo.insertSceneRevisionWithReason({
          id: newRevisionId,
          projectId: scene.projectId,
          sceneId: scene.id,
          parentRevisionId: baseRevisionId,
          documentJson: docState.documentJson,
          proseText: docState.proseText,
          contentHash: docState.contentHash,
          wordCount: docState.wordCount,
          reason,
          createdAt: now,
        });

        const swapped = repo.compareAndSwapSceneRevision(
          scene.projectId,
          scene.id,
          baseRevisionId,
          newRevisionId,
          now,
        );
        if (!swapped) {
          throw notFound("Scene could not be updated.", { sceneId });
        }

        provenance.invalidateRevision(scene.projectId, baseRevisionId);
        const contextEpoch = repo.incrementProjectContextEpoch(scene.projectId, now);

        const result: SaveSceneDocumentResult = {
          sceneId: scene.id,
          revisionId: newRevisionId,
          contentHash: docState.contentHash,
          wordCount: docState.wordCount,
          contextEpoch,
          savedAt: now,
          reason,
        };

        repo.insertCompletedIdempotencyRequest({
          projectId: scene.projectId,
          scope: "scene_document_save",
          key: clientMutationId,
          requestHash,
          responseCode: 200,
          responseJson: JSON.stringify(result),
        });

        return result;
      });
    },

    listSceneRevisions(input: {
      sceneId: unknown;
      projectId?: unknown;
      limit?: unknown;
      offset?: unknown;
    }): ListSceneRevisionsResult {
      const sceneId = assertValidOpaqueId(input.sceneId, "sceneId");
      const expectedProjectId =
        input.projectId !== undefined ? assertValidOpaqueId(input.projectId, "projectId") : undefined;

      let limit = 50;
      if (input.limit !== undefined) {
        if (typeof input.limit !== "number" || !Number.isInteger(input.limit) || input.limit < 1 || input.limit > 100) {
          throw badRequest("limit must be an integer between 1 and 100.", { field: "limit" });
        }
        limit = input.limit;
      }

      let offset = 0;
      if (input.offset !== undefined) {
        if (typeof input.offset !== "number" || !Number.isInteger(input.offset) || input.offset < 0) {
          throw badRequest("offset must be a non-negative integer.", { field: "offset" });
        }
        offset = input.offset;
      }

      const scene = repo.getAnyScene(sceneId);
      if (!scene) {
        throw notFound("Scene was not found.", { sceneId });
      }
      if (expectedProjectId !== undefined && scene.projectId !== expectedProjectId) {
        throw crossProjectReference("Scene belongs to a different project.");
      }

      const project = repo.getActiveProject(scene.projectId);
      if (!project) {
        throw notFound("Scene parent project is archived or missing.", { sceneId });
      }

      const total = repo.countSceneRevisions(scene.projectId, scene.id);
      const rows = repo.listSceneRevisions(scene.projectId, scene.id, limit, offset);
      return {
        sceneId: scene.id,
        projectId: scene.projectId,
        currentRevisionId: scene.currentRevisionId,
        total,
        limit,
        offset,
        hasMore: offset + rows.length < total,
        revisions: rows.map((row) => ({
          ...toRevisionDto(row),
          isCurrent: row.id === scene.currentRevisionId,
        })),
      };
    },

    restoreSceneRevision(input: {
      sceneId: unknown;
      revisionId: unknown;
      baseRevisionId: unknown;
      projectId?: unknown;
      clientMutationId?: unknown;
    }): RestoreSceneRevisionResult {
      const sceneId = assertValidOpaqueId(input.sceneId, "sceneId");
      const targetRevisionId = assertValidOpaqueId(input.revisionId, "revisionId");
      const baseRevisionId = assertValidOpaqueId(input.baseRevisionId, "baseRevisionId");
      const expectedProjectId =
        input.projectId !== undefined ? assertValidOpaqueId(input.projectId, "projectId") : undefined;
      const clientMutationId =
        input.clientMutationId !== undefined
          ? assertValidOpaqueId(input.clientMutationId, "clientMutationId")
          : undefined;

      return runImmediateTransaction(sqlite, () => {
        const scene = repo.getActiveScene(sceneId);
        if (!scene) {
          throw notFound("Active scene was not found.", { sceneId });
        }
        if (expectedProjectId !== undefined && scene.projectId !== expectedProjectId) {
          throw crossProjectReference("Scene belongs to a different project.");
        }

        const chapter = repo.getActiveChapter(scene.chapterId);
        if (!chapter || chapter.projectId !== scene.projectId) {
          throw notFound("Scene parent chapter is archived or missing.", { sceneId });
        }
        const book = repo.getActiveBook(chapter.bookId);
        if (!book || book.projectId !== scene.projectId) {
          throw notFound("Scene parent book is archived or missing.", { sceneId });
        }
        const project = repo.getActiveProject(scene.projectId);
        if (!project) {
          throw notFound("Scene parent project is archived or missing.", { sceneId });
        }

        const targetRevision = repo.getAnySceneRevisionById(targetRevisionId);
        if (!targetRevision) {
          throw notFound("Target revision was not found.", { revisionId: targetRevisionId });
        }
        if (targetRevision.projectId !== scene.projectId || targetRevision.sceneId !== scene.id) {
          throw crossProjectReference("Target revision does not belong to the requested scene.");
        }

        const requestHash = createHash("sha256")
          .update(JSON.stringify({ sceneId, targetRevisionId, baseRevisionId }), "utf8")
          .digest("hex");

        if (clientMutationId) {
          const existingReceipt = repo.getIdempotencyRequest(
            scene.projectId,
            "scene_revision_restore",
            clientMutationId,
          );
          if (existingReceipt) {
            if (existingReceipt.requestHash !== requestHash) {
              throw idempotencyConflict();
            }
            if (existingReceipt.status === "completed" && existingReceipt.responseJson) {
              return JSON.parse(existingReceipt.responseJson) as RestoreSceneRevisionResult;
            }
          }
        }

        if (!scene.currentRevisionId) {
          throw notFound("Scene has no current revision.", { sceneId });
        }

        if (scene.currentRevisionId !== baseRevisionId) {
          const currentRow = repo.getSceneRevision(scene.projectId, scene.id, scene.currentRevisionId);
          throw revisionConflict({
            currentRevisionId: scene.currentRevisionId,
            currentRevision: currentRow ? toRevisionDto(currentRow) : undefined,
          });
        }

        const parsedDoc = validateTiptapDocument(JSON.parse(targetRevision.documentJson) as unknown);
        const docState = deriveDocumentState(parsedDoc);
        const now = new Date().toISOString();
        const newRevisionId = createOpaqueId("rev");

        repo.insertSceneRevisionWithReason({
          id: newRevisionId,
          projectId: scene.projectId,
          sceneId: scene.id,
          parentRevisionId: baseRevisionId,
          documentJson: docState.documentJson,
          proseText: docState.proseText,
          contentHash: docState.contentHash,
          wordCount: docState.wordCount,
          reason: "restore",
          createdAt: now,
        });

        const swapped = repo.compareAndSwapSceneRevision(
          scene.projectId,
          scene.id,
          baseRevisionId,
          newRevisionId,
          now,
        );
        if (!swapped) {
          throw notFound("Scene could not be updated.", { sceneId });
        }

        provenance.invalidateRevision(scene.projectId, baseRevisionId);
        const contextEpoch = repo.incrementProjectContextEpoch(scene.projectId, now);

        const result: RestoreSceneRevisionResult = {
          sceneId: scene.id,
          revisionId: newRevisionId,
          restoredFromRevisionId: targetRevision.id,
          document: parsedDoc,
          proseText: docState.proseText,
          contentHash: docState.contentHash,
          wordCount: docState.wordCount,
          contextEpoch,
          savedAt: now,
        };

        if (clientMutationId) {
          repo.insertCompletedIdempotencyRequest({
            projectId: scene.projectId,
            scope: "scene_revision_restore",
            key: clientMutationId,
            requestHash,
            responseCode: 201,
            responseJson: JSON.stringify(result),
          });
        }

        return result;
      });
    },

    archiveScene(input: {
      sceneId: unknown;
      expectedContextEpoch?: unknown;
      projectId?: unknown;
    }): ArchiveSceneResult {
      const sceneId = assertValidOpaqueId(input.sceneId, "sceneId");
      const expectedProjectId =
        input.projectId !== undefined ? assertValidOpaqueId(input.projectId, "projectId") : undefined;
      let expectedContextEpoch: number | undefined;
      if (input.expectedContextEpoch !== undefined) {
        if (
          typeof input.expectedContextEpoch !== "number" ||
          !Number.isInteger(input.expectedContextEpoch) ||
          input.expectedContextEpoch < 0
        ) {
          throw badRequest("expectedContextEpoch must be a non-negative integer.");
        }
        expectedContextEpoch = input.expectedContextEpoch;
      }

      return runImmediateTransaction(sqlite, () => {
        const scene = repo.getAnyScene(sceneId);
        if (!scene) {
          throw notFound("Scene was not found.", { sceneId });
        }
        if (expectedProjectId !== undefined && scene.projectId !== expectedProjectId) {
          throw crossProjectReference("Scene belongs to a different project.");
        }
        if (scene.deletedAt !== null) {
          throw stateConflict("Scene is already archived.", { sceneId });
        }

        const project = repo.getActiveProject(scene.projectId);
        if (!project) {
          throw notFound("Scene parent project is archived or missing.", { sceneId });
        }
        if (expectedContextEpoch !== undefined && project.contextEpoch !== expectedContextEpoch) {
          throw contextStale(expectedContextEpoch, project.contextEpoch);
        }

        const now = new Date().toISOString();
        const archived = repo.softArchiveScene(scene.projectId, scene.id, now);
        if (!archived) {
          throw stateConflict("Scene could not be archived.", { sceneId });
        }

        repo.compactActiveScenesInChapter(scene.projectId, scene.chapterId);
        repo.recomputeActiveSeriesOrder(scene.projectId, now);
        provenance.invalidateScene(scene.projectId, scene.id);
        const contextEpoch = repo.incrementProjectContextEpoch(scene.projectId, now);
        const updatedProject = repo.getActiveProject(scene.projectId)!;

        return {
          sceneId: scene.id,
          archivedAt: now,
          contextEpoch,
          tree: buildProjectTree(updatedProject),
        };
      });
    },

    unarchiveScene(input: {
      sceneId: unknown;
      chapterId?: unknown;
      position?: unknown;
      projectId?: unknown;
    }): UnarchiveSceneResult {
      const sceneId = assertValidOpaqueId(input.sceneId, "sceneId");
      const requestedChapterId =
        input.chapterId !== undefined ? assertValidOpaqueId(input.chapterId, "chapterId") : undefined;
      const expectedProjectId =
        input.projectId !== undefined ? assertValidOpaqueId(input.projectId, "projectId") : undefined;
      let requestedPosition: number | undefined;
      if (input.position !== undefined) {
        if (typeof input.position !== "number" || !Number.isInteger(input.position) || input.position < 0) {
          throw badRequest("position must be a non-negative integer.");
        }
        requestedPosition = input.position;
      }

      return runImmediateTransaction(sqlite, () => {
        const scene = repo.getAnyScene(sceneId);
        if (!scene) {
          throw notFound("Scene was not found.", { sceneId });
        }
        if (expectedProjectId !== undefined && scene.projectId !== expectedProjectId) {
          throw crossProjectReference("Scene belongs to a different project.");
        }
        if (scene.deletedAt === null) {
          throw stateConflict("Scene is already active.", { sceneId });
        }

        const project = repo.getActiveProject(scene.projectId);
        if (!project) {
          throw notFound("Parent project is archived or missing.", { sceneId });
        }

        const targetChapterId = requestedChapterId ?? scene.chapterId;
        const targetChapterAny = repo.getAnyChapter(targetChapterId);
        if (!targetChapterAny) {
          throw notFound("Target chapter was not found.", { chapterId: targetChapterId });
        }
        if (targetChapterAny.projectId !== scene.projectId) {
          throw crossProjectReference("Target chapter belongs to a different project.");
        }
        if (targetChapterAny.deletedAt !== null) {
          throw new AppServiceError({
            code: "INVALID_PARENT",
            status: 422,
            message: "Target chapter is archived.",
            details: { chapterId: targetChapterId },
          });
        }

        const targetBook = repo.getActiveBook(targetChapterAny.bookId);
        if (!targetBook || targetBook.projectId !== scene.projectId) {
          throw new AppServiceError({
            code: "INVALID_PARENT",
            status: 422,
            message: "Target book is archived or missing.",
            details: { bookId: targetChapterAny.bookId },
          });
        }

        if (scene.worldEntryId && !repo.worldTimePointExists(scene.projectId, scene.worldEntryId)) {
          throw stateConflict("Scene world entry coordinate is no longer valid.", {
            worldEntryId: scene.worldEntryId,
          });
        }
        if (scene.worldExitId && !repo.worldTimePointExists(scene.projectId, scene.worldExitId)) {
          throw stateConflict("Scene world exit coordinate is no longer valid.", {
            worldExitId: scene.worldExitId,
          });
        }

        const boundaries = repo.getSceneBoundaries(scene.projectId, scene.id);
        const entry = boundaries.find((b) => b.kind === "entry");
        const exit = boundaries.find((b) => b.kind === "exit");
        if (!entry || !exit) {
          throw notFound("Scene temporal anchors are missing.", { sceneId });
        }
        if (!scene.currentRevisionId || !repo.getSceneRevision(scene.projectId, scene.id, scene.currentRevisionId)) {
          throw notFound("Scene current revision is missing.", { sceneId });
        }

        const startBoundary = repo.getProjectStartBoundary(scene.projectId);
        if (!startBoundary) {
          throw notFound("Project start anchor is missing.", { projectId: scene.projectId });
        }

        const allBooks = repo.listProjectBooks(scene.projectId);
        const activeBooks = allBooks.filter((b) => b.deletedAt === null);
        const activeBookIds = new Set(activeBooks.map((b) => b.id));
        const allChapters = repo.listProjectChapters(scene.projectId);
        const activeChapters = allChapters.filter((c) => c.deletedAt === null && activeBookIds.has(c.bookId));
        const activeChapterIds = new Set(activeChapters.map((c) => c.id));
        const activeScenes = repo
          .listProjectScenes(scene.projectId)
          .filter((s) => s.deletedAt === null && activeChapterIds.has(s.chapterId));

        const targetSiblings = activeScenes
          .filter((s) => s.chapterId === targetChapterId)
          .sort((a, b) => a.orderIndex - b.orderIndex || a.id.localeCompare(b.id, "en"));

        const position = requestedPosition ?? targetSiblings.length;
        if (position < 0 || position > targetSiblings.length) {
          throw new AppServiceError({
            code: "INVALID_MOVE_POSITION",
            status: 422,
            message: "Unarchive position is out of bounds for target chapter.",
            details: { position, maxPosition: targetSiblings.length },
          });
        }

        // Validate resulting boundary intervals across project before committing unarchive
        const allProjectBoundaries = repo.listProjectBoundaries(scene.projectId);
        const boundaryMap = new Map<string, { entry?: string; exit?: string }>();
        for (const b of allProjectBoundaries) {
          if (!b.sceneId) continue;
          const pair = boundaryMap.get(b.sceneId) ?? {};
          if (b.kind === "entry") pair.entry = b.id;
          else if (b.kind === "exit") pair.exit = b.id;
          boundaryMap.set(b.sceneId, pair);
        }

        const proposedScenes = [
          ...activeScenes.filter((s) => s.chapterId !== targetChapterId),
          ...targetSiblings.slice(0, position),
          { ...scene, chapterId: targetChapterId, orderIndex: position },
          ...targetSiblings.slice(position),
        ];
        // Renumber target chapter orderIndex cleanly for applyHierarchyMoves
        const targetOrderedIds = [
          ...targetSiblings.slice(0, position).map((s) => s.id),
          scene.id,
          ...targetSiblings.slice(position).map((s) => s.id),
        ];
        const targetIndexById = new Map(targetOrderedIds.map((id, idx) => [id, idx]));

        const plan = applyHierarchyMoves({
          projectId: scene.projectId,
          projectStartBoundaryId: startBoundary.id,
          books: activeBooks.map((b) => ({ id: b.id, orderIndex: b.orderIndex })),
          chapters: activeChapters.map((c) => ({ id: c.id, bookId: c.bookId, orderIndex: c.orderIndex })),
          scenes: proposedScenes.map((s) => {
            const pair = boundaryMap.get(s.id);
            if (!pair?.entry || !pair.exit) {
              throw notFound("Scene temporal anchors are missing.", { sceneId: s.id });
            }
            return {
              id: s.id,
              chapterId: s.id === scene.id ? targetChapterId : s.chapterId,
              orderIndex: targetIndexById.get(s.id) ?? s.orderIndex,
              title: s.title,
              entryBoundaryId: pair.entry,
              exitBoundaryId: pair.exit,
            };
          }),
          foreignEntityIds: new Set<string>(),
          archivedEntityIds: new Set<string>(),
          moves: [],
        });

        const conflicts = validateBoundaryOrder({
          boundaryPositions: plan.boundaryPositions,
          boundaryLabels: plan.boundaryLabels,
          sceneEntryPositions: plan.sceneEntryPositions,
          canonVersions: repo.listValidCanonHeadBoundaries(scene.projectId),
          contextPassages: repo.getPassageBoundaryRowsForProject(scene.projectId),
        });
        if (conflicts.length > 0) {
          throw reorderConflict(conflicts as unknown as Array<Record<string, unknown>>);
        }

        const now = new Date().toISOString();
        repo.unarchiveSceneIntoChapter(scene.projectId, scene.id, targetChapterId, position, now);
        repo.recomputeActiveSeriesOrder(scene.projectId, now);
        const contextEpoch = repo.incrementProjectContextEpoch(scene.projectId, now);

        const restoredSceneRow = repo.getActiveScene(scene.id)!;
        const updatedProject = repo.getActiveProject(scene.projectId)!;

        const worldPointsById = loadWorldPointMap(scene.projectId);

        return {
          scene: toSceneNodeDto(restoredSceneRow, targetBook.id, entry.id, exit.id, worldPointsById),
          contextEpoch,
          tree: buildProjectTree(updatedProject),
        };
      });
    },

    listEntityScenes(input: { entityId: unknown; projectId: unknown }) {
      const entityId = assertValidOpaqueId(input.entityId, "entityId");
      const projectId = assertValidOpaqueId(input.projectId, "projectId");
      const entity = repo.getAnyEntity(entityId);
      if (!entity || entity.deletedAt !== null || entity.projectId !== projectId || !repo.getActiveProject(projectId)) {
        throw notFound("Entry not found in this project.");
      }
      return repo.listEntityScenes(entity.projectId, entityId).map(({ povId, attachmentId, ...scene }) => ({
        ...scene, viewpoint: povId === entityId, attached: attachmentId === entityId,
      }));
    },

    listEntities(input: { projectId: unknown; kind?: unknown }): EntityDto[] {
      const projectId = assertValidOpaqueId(input.projectId, "projectId");
      const kind = input.kind !== undefined ? assertValidEntityKind(input.kind) : undefined;
      const project = repo.getActiveProject(projectId);
      if (!project) {
        throw notFound("Project was not found.", { projectId });
      }
      const allAliases = repo.listProjectEntityAliases(projectId);
      const aliasesByEntity = new Map<string, EntityAliasDto[]>();
      for (const a of allAliases) {
        const list = aliasesByEntity.get(a.entityId) ?? [];
        list.push(a);
        aliasesByEntity.set(a.entityId, list);
      }
      const allAttrs = repo.listProjectEntityAttributes(projectId);
      const attrsByEntity = new Map<string, EntityAttributeDto[]>();
      for (const attr of allAttrs) {
        const list = attrsByEntity.get(attr.entityId) ?? [];
        list.push(attr);
        attrsByEntity.set(attr.entityId, list);
      }
      return repo.listActiveEntities(projectId, kind).map((row) => ({
        id: row.id,
        projectId: row.projectId,
        kind: row.kind as EntityKind,
        authorLabel: row.authorLabel,
        authorNotes: row.authorNotes,
        archived: row.deletedAt !== null,
        aliases: aliasesByEntity.get(row.id) ?? [],
        attributes: attrsByEntity.get(row.id) ?? [],
      }));
    },

    createEntity(input: {
      projectId: unknown;
      kind: unknown;
      authorLabel: unknown;
      authorNotes?: unknown;
    }): { entity: EntityDto; contextEpoch: number } {
      const projectId = assertValidOpaqueId(input.projectId, "projectId");
      const kind = assertValidEntityKind(input.kind);
      const authorLabel = assertValidTitle(input.authorLabel, "authorLabel", 160);
      const authorNotes = assertOptionalAuthorNotes(input.authorNotes);

      return runImmediateTransaction(sqlite, () => {
        const project = repo.getActiveProject(projectId);
        if (!project) {
          throw notFound("Project was not found.", { projectId });
        }
        const now = new Date().toISOString();
        const created = repo.insertEntity({
          id: createOpaqueId("ent"),
          projectId,
          kind,
          authorLabel,
          authorNotes,
        });
        const contextEpoch = repo.incrementProjectContextEpoch(projectId, now);
        return {
          entity: {
            id: created.id,
            projectId: created.projectId,
            kind: created.kind as EntityKind,
            authorLabel: created.authorLabel,
            authorNotes: created.authorNotes,
            archived: created.deletedAt !== null,
            aliases: [],
            attributes: [],
          },
          contextEpoch,
        };
      });
    },

    updateEntity(input: {
      entityId: unknown;
      projectId?: unknown;
      kind?: unknown;
      authorLabel?: unknown;
      authorNotes?: unknown;
    }): { entity: EntityDto; contextEpoch: number } {
      const entityId = assertValidOpaqueId(input.entityId, "entityId");
      const expectedProjectId =
        input.projectId !== undefined ? assertValidOpaqueId(input.projectId, "projectId") : undefined;

      const patch: { kind?: EntityKind; authorLabel?: string; authorNotes?: string } = {};
      if (input.kind !== undefined) patch.kind = assertValidEntityKind(input.kind);
      if (input.authorLabel !== undefined) patch.authorLabel = assertValidTitle(input.authorLabel, "authorLabel", 160);
      if (input.authorNotes !== undefined) patch.authorNotes = assertOptionalAuthorNotes(input.authorNotes);
      if (patch.kind === undefined && patch.authorLabel === undefined && patch.authorNotes === undefined) {
        throw badRequest("At least one field (kind, authorLabel, authorNotes) is required.");
      }

      return runImmediateTransaction(sqlite, () => {
        const existing = repo.getAnyEntity(entityId);
        if (!existing) {
          throw notFound("Entity was not found.", { entityId });
        }
        if (expectedProjectId !== undefined && existing.projectId !== expectedProjectId) {
          throw crossProjectReference("Entity belongs to a different project.");
        }
        if (existing.deletedAt !== null) {
          throw notFound("Entity has been removed.", { entityId });
        }
        const project = repo.getActiveProject(existing.projectId);
        if (!project) {
          throw notFound("Parent project is archived or missing.", { projectId: existing.projectId });
        }

        const now = new Date().toISOString();
        const updated = repo.updateEntityFields(entityId, existing.projectId, patch);
        const contextEpoch = repo.incrementProjectContextEpoch(existing.projectId, now);
        return {
          entity: {
            id: updated.id,
            projectId: updated.projectId,
            kind: updated.kind as EntityKind,
            authorLabel: updated.authorLabel,
            authorNotes: updated.authorNotes,
            archived: updated.deletedAt !== null,
            aliases: repo.listEntityAliases(updated.projectId, updated.id),
            attributes: repo.listEntityAttributes(updated.projectId, updated.id),
          },
          contextEpoch,
        };
      });
    },

    removeEntity(input: { entityId: unknown; projectId?: unknown }): {
      entityId: string;
      removed: true;
      deletedAt: string;
      contextEpoch: number;
    } {
      const entityId = assertValidOpaqueId(input.entityId, "entityId");
      const expectedProjectId =
        input.projectId !== undefined ? assertValidOpaqueId(input.projectId, "projectId") : undefined;

      return runImmediateTransaction(sqlite, () => {
        const existing = repo.getAnyEntity(entityId);
        if (!existing) {
          throw notFound("Entity was not found.", { entityId });
        }
        if (expectedProjectId !== undefined && existing.projectId !== expectedProjectId) {
          throw crossProjectReference("Entity belongs to a different project.");
        }
        const project = repo.getActiveProject(existing.projectId);
        if (!project) {
          throw notFound("Parent project is archived or missing.", { projectId: existing.projectId });
        }

        if (existing.deletedAt !== null) {
          return {
            entityId: existing.id,
            removed: true,
            deletedAt: existing.deletedAt,
            contextEpoch: project.contextEpoch,
          };
        }

        const now = new Date().toISOString();
        repo.softDeleteEntity(existing.id, existing.projectId, now);
        const contextEpoch = repo.incrementProjectContextEpoch(existing.projectId, now);
        return {
          entityId: existing.id,
          removed: true,
          deletedAt: now,
          contextEpoch,
        };
      });
    },

    attachEntityToScene(input: {
      sceneId: unknown;
      entityId: unknown;
      projectId?: unknown;
    }): {
      sceneId: string;
      entityId: string;
      attached: true;
      alreadyAttached: boolean;
      attachments: SceneAttachmentDto[];
      contextEpoch: number;
    } {
      const sceneId = assertValidOpaqueId(input.sceneId, "sceneId");
      const entityId = assertValidOpaqueId(input.entityId, "entityId");
      const expectedProjectId =
        input.projectId !== undefined ? assertValidOpaqueId(input.projectId, "projectId") : undefined;

      return runImmediateTransaction(sqlite, () => {
        const scene = repo.getAnyScene(sceneId);
        if (!scene) {
          throw notFound("Scene was not found.", { sceneId });
        }
        const entity = repo.getAnyEntity(entityId);
        if (!entity) {
          throw notFound("Entity was not found.", { entityId });
        }
        if (scene.projectId !== entity.projectId) {
          throw crossProjectReference("Scene and entity belong to different projects.");
        }
        if (expectedProjectId !== undefined && scene.projectId !== expectedProjectId) {
          throw crossProjectReference("Scene belongs to a different project.");
        }
        if (scene.deletedAt !== null) {
          throw notFound("Archived scenes cannot accept new entity attachments.", { sceneId });
        }
        if (entity.deletedAt !== null) {
          throw notFound("Removed entities cannot be attached to a scene.", { entityId });
        }

        const project = repo.getActiveProject(scene.projectId);
        if (!project) {
          throw notFound("Parent project is archived or missing.", { projectId: scene.projectId });
        }

        const { changed } = repo.upsertAuthorSceneEntity(scene.projectId, scene.id, entity.id);
        const now = new Date().toISOString();
        const contextEpoch = changed
          ? repo.incrementProjectContextEpoch(scene.projectId, now)
          : project.contextEpoch;

        const attachments = repo.listSceneAttachments(scene.projectId, scene.id).map((a) => ({
          projectId: a.projectId,
          sceneId: a.sceneId,
          entityId: a.entityId,
          kind: a.kind as EntityKind,
          authorLabel: a.authorLabel,
          authorNotes: a.authorNotes,
          attachedBy: a.attachedBy as "author" | "detected",
        }));

        return {
          sceneId: scene.id,
          entityId: entity.id,
          attached: true,
          alreadyAttached: !changed,
          attachments,
          contextEpoch,
        };
      });
    },

    detachEntityFromScene(input: {
      sceneId: unknown;
      entityId: unknown;
      projectId?: unknown;
    }): {
      sceneId: string;
      entityId: string;
      detached: boolean;
      alreadyDetached: boolean;
      attachments: SceneAttachmentDto[];
      contextEpoch: number;
    } {
      const sceneId = assertValidOpaqueId(input.sceneId, "sceneId");
      const entityId = assertValidOpaqueId(input.entityId, "entityId");
      const expectedProjectId =
        input.projectId !== undefined ? assertValidOpaqueId(input.projectId, "projectId") : undefined;

      return runImmediateTransaction(sqlite, () => {
        const scene = repo.getAnyScene(sceneId);
        if (!scene) {
          throw notFound("Scene was not found.", { sceneId });
        }
        const entity = repo.getAnyEntity(entityId);
        if (!entity) {
          throw notFound("Entity was not found.", { entityId });
        }
        if (scene.projectId !== entity.projectId) {
          throw crossProjectReference("Scene and entity belong to different projects.");
        }
        if (expectedProjectId !== undefined && scene.projectId !== expectedProjectId) {
          throw crossProjectReference("Scene belongs to a different project.");
        }
        if (scene.deletedAt !== null) {
          throw notFound("Scene is archived.", { sceneId });
        }

        const project = repo.getActiveProject(scene.projectId);
        if (!project) {
          throw notFound("Parent project is archived or missing.", { projectId: scene.projectId });
        }

        const deleted = repo.deleteSceneEntityAttachment(scene.projectId, scene.id, entity.id);
        const now = new Date().toISOString();
        const contextEpoch = deleted
          ? repo.incrementProjectContextEpoch(scene.projectId, now)
          : project.contextEpoch;

        const attachments = repo.listSceneAttachments(scene.projectId, scene.id).map((a) => ({
          projectId: a.projectId,
          sceneId: a.sceneId,
          entityId: a.entityId,
          kind: a.kind as EntityKind,
          authorLabel: a.authorLabel,
          authorNotes: a.authorNotes,
          attachedBy: a.attachedBy as "author" | "detected",
        }));

        return {
          sceneId: scene.id,
          entityId: entity.id,
          detached: deleted,
          alreadyDetached: !deleted,
          attachments,
          contextEpoch,
        };
      });
    },

    listWorldTimePoints(input: { projectId: unknown }): WorldTimePointDto[] {
      const projectId = assertValidOpaqueId(input.projectId, "projectId");
      const project = repo.getActiveProject(projectId);
      if (!project) {
        throw notFound("Project was not found.", { projectId });
      }
      return repo.listWorldTimePointsWithUsage(projectId);
    },

    createWorldTimePoint(input: {
      projectId: unknown;
      ordinal: unknown;
      label: unknown;
    }): {
      worldTimePoint: WorldTimePointDto;
      worldTimePoints: WorldTimePointDto[];
      contextEpoch: number;
    } {
      const projectId = assertValidOpaqueId(input.projectId, "projectId");
      const ordinal = assertValidWorldOrdinal(input.ordinal, "ordinal");
      const label = assertValidTitle(input.label, "label", 160);

      return runImmediateTransaction(sqlite, () => {
        const project = repo.getActiveProject(projectId);
        if (!project) {
          throw notFound("Project was not found.", { projectId });
        }
        const existingOrdinal = repo.getWorldTimePointByOrdinal(projectId, ordinal);
        if (existingOrdinal) {
          throw chronologyConflict(
            `World coordinate ordinal #${ordinal} already exists in this project ("${existingOrdinal.label}").`,
            {
              conflicts: [
                {
                  kind: "DUPLICATE_WORLD_ORDINAL",
                  ordinal,
                  existingPointId: existingOrdinal.id,
                  existingLabel: existingOrdinal.label,
                },
              ],
            },
          );
        }

        const now = new Date().toISOString();
        const created = repo.insertWorldTimePoint({
          id: createOpaqueId("wtp"),
          projectId,
          ordinal,
          label,
        });
        const contextEpoch = repo.incrementProjectContextEpoch(projectId, now);
        const worldTimePoints = repo.listWorldTimePointsWithUsage(projectId);
        const createdDto = worldTimePoints.find((p) => p.id === created.id)!;
        return {
          worldTimePoint: createdDto,
          worldTimePoints,
          contextEpoch,
        };
      });
    },

    updateWorldTimePoint(input: {
      pointId: unknown;
      projectId?: unknown;
      expectedContextEpoch?: unknown;
      ordinal?: unknown;
      label?: unknown;
      confirmCanonImpact?: unknown;
    }): {
      worldTimePoint: WorldTimePointDto;
      worldTimePoints: WorldTimePointDto[];
      contextEpoch: number;
    } {
      const pointId = assertValidOpaqueId(input.pointId, "pointId");
      const expectedProjectId =
        input.projectId !== undefined ? assertValidOpaqueId(input.projectId, "projectId") : undefined;
      let expectedContextEpoch: number | undefined;
      if (input.expectedContextEpoch !== undefined) {
        if (
          typeof input.expectedContextEpoch !== "number" ||
          !Number.isInteger(input.expectedContextEpoch) ||
          input.expectedContextEpoch < 0
        ) {
          throw badRequest("expectedContextEpoch must be a non-negative integer.");
        }
        expectedContextEpoch = input.expectedContextEpoch;
      }

      const nextOrdinal = input.ordinal !== undefined ? assertValidWorldOrdinal(input.ordinal, "ordinal") : undefined;
      const nextLabel = input.label !== undefined ? assertValidTitle(input.label, "label", 160) : undefined;
      if (nextOrdinal === undefined && nextLabel === undefined) {
        throw badRequest("At least one of ordinal or label is required.");
      }

      return runImmediateTransaction(sqlite, () => {
        const existing = repo.getAnyWorldTimePoint(pointId);
        if (!existing) {
          throw notFound("World-time point was not found.", { pointId });
        }
        if (expectedProjectId !== undefined && existing.projectId !== expectedProjectId) {
          throw crossProjectReference("World-time point belongs to a different project.");
        }
        const project = repo.getActiveProject(existing.projectId);
        if (!project) {
          throw notFound("Parent project is archived or missing.", { projectId: existing.projectId });
        }
        if (expectedContextEpoch !== undefined && project.contextEpoch !== expectedContextEpoch) {
          throw contextStale(expectedContextEpoch, project.contextEpoch);
        }

        if (nextOrdinal !== undefined && nextOrdinal !== existing.ordinal) {
          const dup = repo.getWorldTimePointByOrdinal(existing.projectId, nextOrdinal);
          if (dup && dup.id !== existing.id) {
            throw chronologyConflict(
              `World coordinate ordinal #${nextOrdinal} already exists in this project ("${dup.label}").`,
              {
                conflicts: [
                  {
                    kind: "DUPLICATE_WORLD_ORDINAL",
                    ordinal: nextOrdinal,
                    existingPointId: dup.id,
                    existingLabel: dup.label,
                  },
                ],
              },
            );
          }

          const allPoints = repo.listWorldTimePointsWithUsage(existing.projectId);
          const proposedOrdinalMap = new Map(allPoints.map((p) => [p.id, p.ordinal]));
          proposedOrdinalMap.set(existing.id, nextOrdinal);

          const sceneRefs = repo.findScenesReferencingWorldPoint(existing.projectId, existing.id);
          const canonRefs = repo.findCanonIntervalsReferencingWorldPoint(existing.projectId, existing.id);
          const passageRefs = repo.findPassagesReferencingWorldPoint(existing.projectId, existing.id);

          const conflicts: Array<Record<string, unknown>> = [];

          for (const sc of sceneRefs) {
            if (!sc.worldEntryId || !sc.worldExitId) continue;
            const eOrd = proposedOrdinalMap.get(sc.worldEntryId);
            const xOrd = proposedOrdinalMap.get(sc.worldExitId);
            if (eOrd !== undefined && xOrd !== undefined && eOrd > xOrd) {
              conflicts.push({
                kind: "REVERSED_SCENE_WORLD_CHRONOLOGY",
                sceneId: sc.id,
                sceneTitle: sc.title,
                entryOrdinal: eOrd,
                exitOrdinal: xOrd,
                message: `Scene "${sc.title}" would have world entry (#${eOrd}) after world exit (#${xOrd}).`,
              });
            }
          }

          for (const cv of canonRefs) {
            if (!cv.worldFromId || !cv.worldToId) continue;
            const fromOrd = proposedOrdinalMap.get(cv.worldFromId);
            const toOrd = proposedOrdinalMap.get(cv.worldToId);
            if (fromOrd !== undefined && toOrd !== undefined && fromOrd >= toOrd) {
              conflicts.push({
                kind: "REVERSED_WORLD_INTERVAL",
                versionId: cv.id,
                logicalId: cv.logicalId,
                predicate: cv.predicate,
                worldFromOrdinal: fromOrd,
                worldToOrdinal: toOrd,
                message: `Canon version ${cv.logicalId} (${cv.predicate}) would have world start #${fromOrd} >= world end #${toOrd}.`,
              });
            }
          }

          if (conflicts.length > 0) {
            throw chronologyConflict(
              "Updating this world coordinate would create invalid scene or canon intervals.",
              { conflicts },
            );
          }

          if (canonRefs.length > 0) {
            const overlaps = findCanonIntervalConflicts(
              repo.listValidCanonHeadWorldIntervals(existing.projectId),
              proposedOrdinalMap,
              (interval) => interval.worldFromId === existing.id || interval.worldToId === existing.id,
            );
            if (overlaps.length > 0) {
              throw chronologyConflict("Updating this world coordinate would overlap canon intervals in the same slot.", {
                conflicts: overlaps,
              });
            }
          }

          // Check relative ordering change against canon/passage anchors
          const oldOrderIds = allPoints.map((p) => p.id);
          const newOrderIds = allPoints
            .slice()
            .sort(
              (a, b) =>
                (proposedOrdinalMap.get(a.id) ?? a.ordinal) - (proposedOrdinalMap.get(b.id) ?? b.ordinal) ||
                a.id.localeCompare(b.id, "en"),
            )
            .map((p) => p.id);
          const rankChanged = oldOrderIds.join(",") !== newOrderIds.join(",");

          if (rankChanged && (canonRefs.length > 0 || passageRefs.length > 0) && input.confirmCanonImpact !== true) {
            throw chronologyConflict(
              "Reordering world coordinates anchored by canon or passages requires impact confirmation.",
              {
                requiresConfirmation: true,
                conflicts: [
                  {
                    kind: "CANON_ORDER_IMPACT",
                    pointId: existing.id,
                    impactedCanonVersions: canonRefs.map((c) => c.id),
                    impactedPassages: passageRefs,
                    impactedScenes: sceneRefs.map((s) => s.id),
                    message: `Moving "${existing.label}" from #${existing.ordinal} to #${nextOrdinal} reorders chronology anchored by ${canonRefs.length} canon version(s) and ${passageRefs.length} passage(s).`,
                  },
                ],
              },
            );
          }
        }

        const now = new Date().toISOString();
        repo.updateWorldTimePointFields(existing.id, existing.projectId, {
          ...(nextOrdinal !== undefined ? { ordinal: nextOrdinal } : {}),
          ...(nextLabel !== undefined ? { label: nextLabel } : {}),
        });
        const contextEpoch = repo.incrementProjectContextEpoch(existing.projectId, now);
        const worldTimePoints = repo.listWorldTimePointsWithUsage(existing.projectId);
        return {
          worldTimePoint: worldTimePoints.find((p) => p.id === existing.id)!,
          worldTimePoints,
          contextEpoch,
        };
      });
    },

    deleteWorldTimePoint(input: {
      pointId: unknown;
      projectId?: unknown;
      expectedContextEpoch?: unknown;
    }): {
      pointId: string;
      deleted: true;
      worldTimePoints: WorldTimePointDto[];
      contextEpoch: number;
    } {
      const pointId = assertValidOpaqueId(input.pointId, "pointId");
      const expectedProjectId =
        input.projectId !== undefined ? assertValidOpaqueId(input.projectId, "projectId") : undefined;
      let expectedContextEpoch: number | undefined;
      if (input.expectedContextEpoch !== undefined) {
        if (
          typeof input.expectedContextEpoch !== "number" ||
          !Number.isInteger(input.expectedContextEpoch) ||
          input.expectedContextEpoch < 0
        ) {
          throw badRequest("expectedContextEpoch must be a non-negative integer.");
        }
        expectedContextEpoch = input.expectedContextEpoch;
      }

      return runImmediateTransaction(sqlite, () => {
        const existing = repo.getAnyWorldTimePoint(pointId);
        if (!existing) {
          throw notFound("World-time point was not found.", { pointId });
        }
        if (expectedProjectId !== undefined && existing.projectId !== expectedProjectId) {
          throw crossProjectReference("World-time point belongs to a different project.");
        }
        const project = repo.getActiveProject(existing.projectId);
        if (!project) {
          throw notFound("Parent project is archived or missing.", { projectId: existing.projectId });
        }
        if (expectedContextEpoch !== undefined && project.contextEpoch !== expectedContextEpoch) {
          throw contextStale(expectedContextEpoch, project.contextEpoch);
        }

        const sceneRefs = repo.findScenesReferencingWorldPoint(existing.projectId, existing.id);
        const canonRefs = repo.findCanonIntervalsReferencingWorldPoint(existing.projectId, existing.id);
        const passageRefs = repo.findPassagesReferencingWorldPoint(existing.projectId, existing.id);
        const beatRefs = repo.findSceneBeatsReferencingWorldPoint(existing.projectId, existing.id);

        if (sceneRefs.length > 0 || canonRefs.length > 0 || passageRefs.length > 0 || beatRefs.length > 0) {
          throw chronologyConflict(
            `Cannot delete referenced world coordinate "${existing.label}" (#${existing.ordinal}). Clear scene coordinates first.`,
            {
              conflicts: [
                ...sceneRefs.map((s) => ({
                  kind: "REFERENCED_BY_SCENE",
                  sceneId: s.id,
                  sceneTitle: s.title,
                  message: `Referenced by scene "${s.title}".`,
                })),
                ...canonRefs.map((c) => ({
                  kind: "REFERENCED_BY_CANON",
                  versionId: c.id,
                  logicalId: c.logicalId,
                  message: `Referenced by canon version ${c.logicalId}.`,
                })),
                ...passageRefs.map((passageId) => ({
                  kind: "REFERENCED_BY_PASSAGE",
                  passageId,
                  message: `Referenced by context passage ${passageId}.`,
                })),
                ...beatRefs.map((b) => ({
                  kind: "REFERENCED_BY_BEAT",
                  beatId: b.id,
                  sceneId: b.sceneId,
                  message: `Referenced by scene beat "${b.summary.slice(0, 60)}".`,
                })),
              ],
            },
          );
        }

        const now = new Date().toISOString();
        repo.deleteWorldTimePoint(existing.id, existing.projectId);
        const contextEpoch = repo.incrementProjectContextEpoch(existing.projectId, now);
        const worldTimePoints = repo.listWorldTimePointsWithUsage(existing.projectId);
        return {
          pointId: existing.id,
          deleted: true,
          worldTimePoints,
          contextEpoch,
        };
      });
    },

    updateSceneMetadata(input: {
      sceneId: unknown;
      expectedContextEpoch: unknown;
      projectId?: unknown;
      title?: unknown;
      authorBeats?: unknown;
      povEntityId?: unknown;
      status?: unknown;
      colorTag?: unknown;
      synopsis?: unknown;
      worldEntryId?: unknown;
      worldExitId?: unknown;
    }): {
      sceneDetail: SceneDetailDto;
      tree: ProjectTreeDto;
      contextEpoch: number;
    } {
      const sceneId = assertValidOpaqueId(input.sceneId, "sceneId");
      if (
        typeof input.expectedContextEpoch !== "number" ||
        !Number.isInteger(input.expectedContextEpoch) ||
        input.expectedContextEpoch < 0
      ) {
        throw badRequest("expectedContextEpoch must be a non-negative integer.");
      }
      const expectedContextEpoch = input.expectedContextEpoch;
      const expectedProjectId =
        input.projectId !== undefined ? assertValidOpaqueId(input.projectId, "projectId") : undefined;

      const patchTitle = input.title !== undefined ? assertValidTitle(input.title, "title") : undefined;
      const patchAuthorBeats =
        input.authorBeats !== undefined ? assertOptionalAuthorBeats(input.authorBeats) : undefined;
      const patchPovEntityId =
        input.povEntityId === undefined
          ? undefined
          : input.povEntityId === null
            ? null
            : assertValidOpaqueId(input.povEntityId, "povEntityId");
      const patchStatus = input.status !== undefined ? assertValidSceneStatus(input.status) : undefined;
      const patchColorTag =
        input.colorTag !== undefined ? assertOptionalColorTag(input.colorTag) : undefined;
      const patchSynopsis =
        input.synopsis !== undefined ? assertOptionalSynopsis(input.synopsis) : undefined;
      const patchWorldEntryId =
        input.worldEntryId === undefined
          ? undefined
          : input.worldEntryId === null
            ? null
            : assertValidOpaqueId(input.worldEntryId, "worldEntryId");
      const patchWorldExitId =
        input.worldExitId === undefined
          ? undefined
          : input.worldExitId === null
            ? null
            : assertValidOpaqueId(input.worldExitId, "worldExitId");

      if (
        patchTitle === undefined &&
        patchAuthorBeats === undefined &&
        patchPovEntityId === undefined &&
        patchStatus === undefined &&
        patchColorTag === undefined &&
        patchSynopsis === undefined &&
        patchWorldEntryId === undefined &&
        patchWorldExitId === undefined
      ) {
        throw badRequest("At least one metadata field is required.");
      }

      return runImmediateTransaction(sqlite, () => {
        const scene = repo.getAnyScene(sceneId);
        if (!scene) {
          throw notFound("Scene was not found.", { sceneId });
        }
        if (expectedProjectId !== undefined && scene.projectId !== expectedProjectId) {
          throw crossProjectReference("Scene belongs to a different project.");
        }
        if (scene.deletedAt !== null) {
          throw stateConflict("Archived scenes cannot update chronology metadata until unarchived.", { sceneId });
        }

        const project = repo.getActiveProject(scene.projectId);
        if (!project) {
          throw notFound("Parent project is archived or missing.", { projectId: scene.projectId });
        }
        if (project.contextEpoch !== expectedContextEpoch) {
          throw contextStale(expectedContextEpoch, project.contextEpoch);
        }

        const chapter = repo.getActiveChapter(scene.chapterId);
        if (!chapter || chapter.projectId !== scene.projectId) {
          throw notFound("Scene parent chapter is archived or missing.", { sceneId });
        }
        const book = repo.getActiveBook(chapter.bookId);
        if (!book || book.projectId !== scene.projectId) {
          throw notFound("Scene parent book is archived or missing.", { sceneId });
        }

        if (patchPovEntityId !== undefined && patchPovEntityId !== null) {
          const povEntity = repo.getAnyEntity(patchPovEntityId);
          if (!povEntity || povEntity.deletedAt !== null) {
            throw notFound("POV character entity was not found.", { povEntityId: patchPovEntityId });
          }
          if (povEntity.projectId !== scene.projectId) {
            throw crossProjectReference("POV character belongs to a different project.");
          }
          if (povEntity.kind !== "character") {
            throw badRequest('POV entity must have kind "character".', {
              field: "povEntityId",
              kind: povEntity.kind,
            });
          }
        }

        const nextEntryId = patchWorldEntryId !== undefined ? patchWorldEntryId : scene.worldEntryId;
        const nextExitId = patchWorldExitId !== undefined ? patchWorldExitId : scene.worldExitId;

        if ((nextEntryId === null) !== (nextExitId === null)) {
          throw invalidChronology(
            "Scene world chronology must specify both entry and exit coordinates or leave both unknown.",
            {
              conflicts: [
                {
                  kind: "INCOMPLETE_WORLD_CHRONOLOGY",
                  sceneId: scene.id,
                  worldEntryId: nextEntryId,
                  worldExitId: nextExitId,
                },
              ],
            },
          );
        }

        if (nextEntryId !== null && nextExitId !== null) {
          const entryPoint = repo.getAnyWorldTimePoint(nextEntryId);
          if (!entryPoint) {
            throw notFound("World entry point was not found.", { worldEntryId: nextEntryId });
          }
          if (entryPoint.projectId !== scene.projectId) {
            throw crossProjectReference("World entry point belongs to a different project.");
          }

          const exitPoint = repo.getAnyWorldTimePoint(nextExitId);
          if (!exitPoint) {
            throw notFound("World exit point was not found.", { worldExitId: nextExitId });
          }
          if (exitPoint.projectId !== scene.projectId) {
            throw crossProjectReference("World exit point belongs to a different project.");
          }

          if (entryPoint.ordinal > exitPoint.ordinal) {
            throw invalidChronology(
              `Exit world coordinate "${exitPoint.label}" (#${exitPoint.ordinal}) cannot precede entry coordinate "${entryPoint.label}" (#${entryPoint.ordinal}). Split flashbacks into separate scenes.`,
              {
                conflicts: [
                  {
                    kind: "REVERSED_SCENE_WORLD_CHRONOLOGY",
                    sceneId: scene.id,
                    sceneTitle: patchTitle ?? scene.title,
                    worldEntryId: entryPoint.id,
                    entryOrdinal: entryPoint.ordinal,
                    entryLabel: entryPoint.label,
                    worldExitId: exitPoint.id,
                    exitOrdinal: exitPoint.ordinal,
                    exitLabel: exitPoint.label,
                  },
                ],
              },
            );
          }
        }

        const now = new Date().toISOString();
        repo.updateSceneMetadataFields(scene.id, scene.projectId, {
          ...(patchTitle !== undefined ? { title: patchTitle } : {}),
          ...(patchAuthorBeats !== undefined ? { authorBeats: patchAuthorBeats } : {}),
          ...(patchPovEntityId !== undefined ? { povEntityId: patchPovEntityId } : {}),
          ...(patchStatus !== undefined ? { status: patchStatus } : {}),
          ...(patchColorTag !== undefined ? { colorTag: patchColorTag } : {}),
          ...(patchSynopsis !== undefined ? { synopsis: patchSynopsis } : {}),
          ...(patchWorldEntryId !== undefined ? { worldEntryId: patchWorldEntryId } : {}),
          ...(patchWorldExitId !== undefined ? { worldExitId: patchWorldExitId } : {}),
          updatedAt: now,
        });

        const contextEpoch = repo.incrementProjectContextEpoch(scene.projectId, now);
        const updatedProject = repo.getActiveProject(scene.projectId)!;
        const tree = buildProjectTree(updatedProject);
        const sceneDetail = this.getScene(scene.id, scene.projectId);

        return {
          sceneDetail,
          tree,
          contextEpoch,
        };
      });
    },

    addEntityAlias(input: {
      entityId: unknown;
      projectId?: unknown;
      alias: unknown;
    }): { alias: EntityAliasDto; entities: EntityDto[]; contextEpoch: number } {
      const entityId = assertValidOpaqueId(input.entityId, "entityId");
      const expectedProjectId =
        input.projectId !== undefined ? assertValidOpaqueId(input.projectId, "projectId") : undefined;
      const alias = assertValidTitle(input.alias, "alias", 120);

      return runImmediateTransaction(sqlite, () => {
        const entity = repo.getAnyEntity(entityId);
        if (!entity || entity.deletedAt !== null) {
          throw notFound("Entity was not found.", { entityId });
        }
        if (expectedProjectId !== undefined && entity.projectId !== expectedProjectId) {
          throw crossProjectReference("Entity belongs to a different project.");
        }
        const project = repo.getActiveProject(entity.projectId);
        if (!project) {
          throw notFound("Parent project is archived or missing.", { projectId: entity.projectId });
        }
        const duplicate = repo.findEntityAliasConflict(entity.projectId, alias);
        if (duplicate) {
          throw stateConflict(`Alias "${alias}" is already assigned in this project.`, {
            aliasId: duplicate.id,
            entityId: duplicate.entityId,
          });
        }
        const created = repo.insertEntityAlias({
          id: createOpaqueId("al"),
          projectId: entity.projectId,
          entityId: entity.id,
          alias,
        });
        const contextEpoch = repo.incrementProjectContextEpoch(entity.projectId, new Date().toISOString());
        return {
          alias: created,
          entities: this.listEntities({ projectId: entity.projectId }),
          contextEpoch,
        };
      });
    },

    removeEntityAlias(input: {
      aliasId: unknown;
      entityId?: unknown;
      projectId?: unknown;
    }): { aliasId: string; removed: true; entities: EntityDto[]; contextEpoch: number } {
      const aliasId = assertValidOpaqueId(input.aliasId, "aliasId");
      const expectedEntityId =
        input.entityId !== undefined ? assertValidOpaqueId(input.entityId, "entityId") : undefined;
      const expectedProjectId =
        input.projectId !== undefined ? assertValidOpaqueId(input.projectId, "projectId") : undefined;

      return runImmediateTransaction(sqlite, () => {
        const existing = repo.getAnyEntityAlias(aliasId);
        if (!existing) {
          throw notFound("Entity alias was not found.", { aliasId });
        }
        if (expectedProjectId !== undefined && existing.projectId !== expectedProjectId) {
          throw crossProjectReference("Entity alias belongs to a different project.");
        }
        if (expectedEntityId !== undefined && existing.entityId !== expectedEntityId) {
          throw crossProjectReference("Entity alias belongs to a different entity.");
        }
        const project = repo.getActiveProject(existing.projectId);
        if (!project) {
          throw notFound("Parent project is archived or missing.", { projectId: existing.projectId });
        }
        repo.deleteEntityAlias(existing.id, existing.projectId);
        const contextEpoch = repo.incrementProjectContextEpoch(existing.projectId, new Date().toISOString());
        return {
          aliasId: existing.id,
          removed: true,
          entities: this.listEntities({ projectId: existing.projectId }),
          contextEpoch,
        };
      });
    },

    upsertEntityAttribute(input: {
      entityId: unknown;
      projectId?: unknown;
      attrKey: unknown;
      attrValue?: unknown;
      sortOrder?: unknown;
    }): { attribute: EntityAttributeDto; entities: EntityDto[]; contextEpoch: number } {
      const entityId = assertValidOpaqueId(input.entityId, "entityId");
      const expectedProjectId =
        input.projectId !== undefined ? assertValidOpaqueId(input.projectId, "projectId") : undefined;
      const attrKey = assertValidTitle(input.attrKey, "attrKey", 80);
      const attrValue = assertOptionalAttributeValue(input.attrValue);
      let sortOrder: number | undefined;
      if (input.sortOrder !== undefined) {
        if (typeof input.sortOrder !== "number" || !Number.isInteger(input.sortOrder) || input.sortOrder < 0) {
          throw badRequest("sortOrder must be a non-negative integer.");
        }
        sortOrder = input.sortOrder;
      }

      return runImmediateTransaction(sqlite, () => {
        const entity = repo.getAnyEntity(entityId);
        if (!entity || entity.deletedAt !== null) {
          throw notFound("Entity was not found.", { entityId });
        }
        if (expectedProjectId !== undefined && entity.projectId !== expectedProjectId) {
          throw crossProjectReference("Entity belongs to a different project.");
        }
        const project = repo.getActiveProject(entity.projectId);
        if (!project) {
          throw notFound("Parent project is archived or missing.", { projectId: entity.projectId });
        }
        if (attrKey.startsWith("connection:")) {
          const target = repo.getAnyEntity(assertValidOpaqueId(attrKey.slice("connection:".length), "targetId"));
          if (!target || target.deletedAt !== null || target.projectId !== entity.projectId || target.id === entity.id) {
            throw badRequest("Select a different, active entry in this project.");
          }
        }
        const attribute = repo.upsertEntityAttribute({
          id: createOpaqueId("at"),
          projectId: entity.projectId,
          entityId: entity.id,
          attrKey,
          attrValue,
          sortOrder,
        });
        const contextEpoch = repo.incrementProjectContextEpoch(entity.projectId, new Date().toISOString());
        return {
          attribute,
          entities: this.listEntities({ projectId: entity.projectId }),
          contextEpoch,
        };
      });
    },

    removeEntityAttribute(input: {
      attributeId: unknown;
      entityId?: unknown;
      projectId?: unknown;
    }): { attributeId: string; removed: true; entities: EntityDto[]; contextEpoch: number } {
      const attributeId = assertValidOpaqueId(input.attributeId, "attributeId");
      const expectedEntityId =
        input.entityId !== undefined ? assertValidOpaqueId(input.entityId, "entityId") : undefined;
      const expectedProjectId =
        input.projectId !== undefined ? assertValidOpaqueId(input.projectId, "projectId") : undefined;

      return runImmediateTransaction(sqlite, () => {
        const existing = repo.getAnyEntityAttribute(attributeId);
        if (!existing) {
          throw notFound("Entity attribute was not found.", { attributeId });
        }
        if (expectedProjectId !== undefined && existing.projectId !== expectedProjectId) {
          throw crossProjectReference("Entity attribute belongs to a different project.");
        }
        if (expectedEntityId !== undefined && existing.entityId !== expectedEntityId) {
          throw crossProjectReference("Entity attribute belongs to a different entity.");
        }
        const project = repo.getActiveProject(existing.projectId);
        if (!project) {
          throw notFound("Parent project is archived or missing.", { projectId: existing.projectId });
        }
        repo.deleteEntityAttribute(existing.id, existing.projectId);
        const contextEpoch = repo.incrementProjectContextEpoch(existing.projectId, new Date().toISOString());
        return {
          attributeId: existing.id,
          removed: true,
          entities: this.listEntities({ projectId: existing.projectId }),
          contextEpoch,
        };
      });
    },

    listSceneBeats(input: { sceneId: unknown; projectId?: unknown }): SceneBeatDto[] {
      const sceneDetail = this.getScene(input.sceneId, input.projectId);
      return sceneDetail.beats;
    },

    createSceneBeat(input: {
      sceneId: unknown;
      projectId?: unknown;
      summary: unknown;
      status?: unknown;
      worldTimePointId?: unknown;
    }): { beat: SceneBeatDto; beats: SceneBeatDto[]; contextEpoch: number } {
      const sceneId = assertValidOpaqueId(input.sceneId, "sceneId");
      const expectedProjectId =
        input.projectId !== undefined ? assertValidOpaqueId(input.projectId, "projectId") : undefined;
      if (typeof input.summary !== "string" || input.summary.includes("\0")) {
        throw badRequest("summary must be a string.");
      }
      const summary = input.summary.trim();
      if (!summary || summary.length > 2000) {
        throw badRequest("summary must be 1 to 2000 characters.");
      }
      const status = input.status !== undefined ? assertValidSceneBeatStatus(input.status) : "planned";
      const worldTimePointId =
        input.worldTimePointId === undefined || input.worldTimePointId === null
          ? null
          : assertValidOpaqueId(input.worldTimePointId, "worldTimePointId");

      return runImmediateTransaction(sqlite, () => {
        const scene = repo.getActiveScene(sceneId);
        if (!scene) {
          throw notFound("Scene was not found.", { sceneId });
        }
        if (expectedProjectId !== undefined && scene.projectId !== expectedProjectId) {
          throw crossProjectReference("Scene belongs to a different project.");
        }
        const project = repo.getActiveProject(scene.projectId);
        if (!project) {
          throw notFound("Parent project is archived or missing.", { projectId: scene.projectId });
        }
        if (worldTimePointId !== null) {
          const point = repo.getAnyWorldTimePoint(worldTimePointId);
          if (!point) throw notFound("World-time point was not found.", { worldTimePointId });
          if (point.projectId !== scene.projectId) {
            throw crossProjectReference("World-time point belongs to a different project.");
          }
        }
        const ordinal = repo.getNextSceneBeatOrdinal(scene.projectId, scene.id);
        const created = repo.insertSceneBeat({
          id: createOpaqueId("bt"),
          projectId: scene.projectId,
          sceneId: scene.id,
          ordinal,
          summary,
          status,
          worldTimePointId,
        });
        const contextEpoch = repo.incrementProjectContextEpoch(scene.projectId, new Date().toISOString());
        return {
          beat: { ...created, status: created.status as SceneBeatStatus },
          beats: repo.listSceneBeats(scene.projectId, scene.id).map((b) => ({
            ...b,
            status: b.status as SceneBeatStatus,
          })),
          contextEpoch,
        };
      });
    },

    updateSceneBeat(input: {
      beatId: unknown;
      sceneId?: unknown;
      projectId?: unknown;
      summary?: unknown;
      status?: unknown;
      worldTimePointId?: unknown;
    }): { beat: SceneBeatDto; beats: SceneBeatDto[]; contextEpoch: number } {
      const beatId = assertValidOpaqueId(input.beatId, "beatId");
      const expectedSceneId =
        input.sceneId !== undefined ? assertValidOpaqueId(input.sceneId, "sceneId") : undefined;
      const expectedProjectId =
        input.projectId !== undefined ? assertValidOpaqueId(input.projectId, "projectId") : undefined;

      let patchSummary: string | undefined;
      if (input.summary !== undefined) {
        if (typeof input.summary !== "string" || input.summary.includes("\0")) {
          throw badRequest("summary must be a string.");
        }
        patchSummary = input.summary.trim();
        if (!patchSummary || patchSummary.length > 2000) {
          throw badRequest("summary must be 1 to 2000 characters.");
        }
      }
      const patchStatus = input.status !== undefined ? assertValidSceneBeatStatus(input.status) : undefined;
      const patchWorldTimePointId =
        input.worldTimePointId === undefined
          ? undefined
          : input.worldTimePointId === null
            ? null
            : assertValidOpaqueId(input.worldTimePointId, "worldTimePointId");

      if (patchSummary === undefined && patchStatus === undefined && patchWorldTimePointId === undefined) {
        throw badRequest("At least one field (summary, status, worldTimePointId) is required.");
      }

      return runImmediateTransaction(sqlite, () => {
        const existing = repo.getAnySceneBeat(beatId);
        if (!existing) throw notFound("Scene beat was not found.", { beatId });
        if (expectedProjectId !== undefined && existing.projectId !== expectedProjectId) {
          throw crossProjectReference("Scene beat belongs to a different project.");
        }
        if (expectedSceneId !== undefined && existing.sceneId !== expectedSceneId) {
          throw crossProjectReference("Scene beat belongs to a different scene.");
        }
        const project = repo.getActiveProject(existing.projectId);
        const scene = repo.getActiveScene(existing.sceneId);
        if (!project || !scene) {
          throw notFound("Parent scene or project is archived or missing.");
        }
        if (patchWorldTimePointId !== undefined && patchWorldTimePointId !== null) {
          const point = repo.getAnyWorldTimePoint(patchWorldTimePointId);
          if (!point) throw notFound("World-time point was not found.", { worldTimePointId: patchWorldTimePointId });
          if (point.projectId !== existing.projectId) {
            throw crossProjectReference("World-time point belongs to a different project.");
          }
        }
        const updated = repo.updateSceneBeatFields(existing.id, existing.projectId, {
          ...(patchSummary !== undefined ? { summary: patchSummary } : {}),
          ...(patchStatus !== undefined ? { status: patchStatus } : {}),
          ...(patchWorldTimePointId !== undefined ? { worldTimePointId: patchWorldTimePointId } : {}),
        });
        const contextEpoch = repo.incrementProjectContextEpoch(existing.projectId, new Date().toISOString());
        return {
          beat: { ...updated, status: updated.status as SceneBeatStatus },
          beats: repo.listSceneBeats(existing.projectId, existing.sceneId).map((b) => ({
            ...b,
            status: b.status as SceneBeatStatus,
          })),
          contextEpoch,
        };
      });
    },

    reorderSceneBeats(input: {
      sceneId: unknown;
      projectId?: unknown;
      beatIds: unknown;
    }): { beats: SceneBeatDto[]; contextEpoch: number } {
      const sceneId = assertValidOpaqueId(input.sceneId, "sceneId");
      const expectedProjectId =
        input.projectId !== undefined ? assertValidOpaqueId(input.projectId, "projectId") : undefined;
      if (!Array.isArray(input.beatIds)) {
        throw badRequest("beatIds must be an array of beat identifiers.");
      }
      const beatIds = input.beatIds.map((id, idx) => assertValidOpaqueId(id, `beatIds[${idx}]`));

      return runImmediateTransaction(sqlite, () => {
        const scene = repo.getActiveScene(sceneId);
        if (!scene) throw notFound("Scene was not found.", { sceneId });
        if (expectedProjectId !== undefined && scene.projectId !== expectedProjectId) {
          throw crossProjectReference("Scene belongs to a different project.");
        }
        const project = repo.getActiveProject(scene.projectId);
        if (!project) throw notFound("Parent project is archived or missing.");

        const currentBeats = repo.listSceneBeats(scene.projectId, scene.id);
        const currentSet = new Set(currentBeats.map((b) => b.id));
        const requestedSet = new Set(beatIds);
        if (beatIds.length !== currentBeats.length || requestedSet.size !== beatIds.length || beatIds.some((id) => !currentSet.has(id))) {
          throw badRequest("beatIds must contain an exact permutation of the scene's beats.");
        }
        repo.reorderSceneBeats(scene.projectId, scene.id, beatIds);
        const contextEpoch = repo.incrementProjectContextEpoch(scene.projectId, new Date().toISOString());
        return {
          beats: repo.listSceneBeats(scene.projectId, scene.id).map((b) => ({
            ...b,
            status: b.status as SceneBeatStatus,
          })),
          contextEpoch,
        };
      });
    },

    deleteSceneBeat(input: {
      beatId: unknown;
      sceneId?: unknown;
      projectId?: unknown;
    }): { beatId: string; deleted: true; beats: SceneBeatDto[]; contextEpoch: number } {
      const beatId = assertValidOpaqueId(input.beatId, "beatId");
      const expectedSceneId =
        input.sceneId !== undefined ? assertValidOpaqueId(input.sceneId, "sceneId") : undefined;
      const expectedProjectId =
        input.projectId !== undefined ? assertValidOpaqueId(input.projectId, "projectId") : undefined;

      return runImmediateTransaction(sqlite, () => {
        const existing = repo.getAnySceneBeat(beatId);
        if (!existing) throw notFound("Scene beat was not found.", { beatId });
        if (expectedProjectId !== undefined && existing.projectId !== expectedProjectId) {
          throw crossProjectReference("Scene beat belongs to a different project.");
        }
        if (expectedSceneId !== undefined && existing.sceneId !== expectedSceneId) {
          throw crossProjectReference("Scene beat belongs to a different scene.");
        }
        const project = repo.getActiveProject(existing.projectId);
        if (!project) throw notFound("Parent project is archived or missing.");
        repo.deleteSceneBeat(existing.id, existing.projectId);
        repo.compactSceneBeatOrdinals(existing.projectId, existing.sceneId);
        const contextEpoch = repo.incrementProjectContextEpoch(existing.projectId, new Date().toISOString());
        return {
          beatId: existing.id,
          deleted: true,
          beats: repo.listSceneBeats(existing.projectId, existing.sceneId).map((b) => ({
            ...b,
            status: b.status as SceneBeatStatus,
          })),
          contextEpoch,
        };
      });
    },
  };
}
