import type Database from "better-sqlite3";
import { asc, eq, isNull, and } from "drizzle-orm";
import { drizzle } from "drizzle-orm/better-sqlite3";
import * as schema from "../../reference/schema.ts";
import {
  books,
  canonHeads,
  canonVersions,
  chapters,
  contextPassages,
  projects,
  sceneBoundaries,
  sceneRevisions,
  scenes,
} from "../../reference/schema.ts";
import type { CanonWorldInterval } from "../domain/canon-intervals.ts";
import type {
  CanonBoundaryCheckRow,
  PassageBoundaryCheckRow,
  ProposedHierarchyPlan,
} from "../domain/hierarchy.ts";
import type { ManuscriptSearchHit } from "../domain/manuscript-search.ts";

export interface ProjectRow {
  id: string;
  title: string;
  genre: string;
  authorStyleNotes: string;
  defaultContextMode: string;
  contextEpoch: number;
  canonRevision: number;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
}

export interface BookRow {
  id: string;
  projectId: string;
  title: string;
  orderIndex: number;
  deletedAt: string | null;
}

export interface ChapterRow {
  id: string;
  projectId: string;
  bookId: string;
  title: string;
  orderIndex: number;
  authorNotes: string;
  deletedAt: string | null;
}

export interface SceneRow {
  id: string;
  projectId: string;
  chapterId: string;
  title: string;
  orderIndex: number;
  seriesOrder: number | null;
  povEntityId: string | null;
  authorBeats: string;
  worldEntryId: string | null;
  worldExitId: string | null;
  currentRevisionId: string | null;
  updatedAt: string;
  deletedAt: string | null;
  status: string;
  colorTag: string | null;
  synopsis: string;
}

export interface WritingSessionRow {
  id: string;
  projectId: string;
  sessionDate: string;
  wordsAdded: number;
  wordsDeleted: number;
  durationSeconds: number;
  createdAt: string;
  updatedAt: string;
}

interface NotebookFields {
  category: "note" | "idea" | "research" | "cut";
  source: string;
  pinned: number;
}

export interface SnippetRow extends NotebookFields {
  id: string;
  projectId: string;
  title: string;
  contentMd: string;
  tagsJson: string;
  createdAt: string;
  updatedAt: string;
}

export interface EntityAliasRow {
  id: string;
  projectId: string;
  entityId: string;
  alias: string;
  createdAt: string;
}

export interface EntityAttributeRow {
  id: string;
  projectId: string;
  entityId: string;
  attrKey: string;
  attrValue: string;
  sortOrder: number;
}

export interface SceneBeatRow {
  id: string;
  projectId: string;
  sceneId: string;
  ordinal: number;
  summary: string;
  status: string;
  worldTimePointId: string | null;
  createdAt: string;
}

export interface SceneBoundaryRow {
  id: string;
  projectId: string;
  sceneId: string | null;
  kind: string;
}

export interface SceneRevisionRow {
  id: string;
  projectId: string;
  sceneId: string;
  parentRevisionId: string | null;
  documentJson: string;
  proseText: string;
  contentHash: string;
  wordCount: number;
  reason: string;
  createdAt: string;
}

export function createManuscriptRepository(sqlite: Database.Database) {
  const db = drizzle(sqlite, { schema });

  return {
    countAllProjects(): number {
      const row = sqlite.prepare("SELECT COUNT(*) AS count FROM projects").get() as { count: number };
      return row.count;
    },

    listActiveProjects(): ProjectRow[] {
      return db
        .select()
        .from(projects)
        .where(isNull(projects.deletedAt))
        .orderBy(asc(projects.createdAt), asc(projects.id))
        .all();
    },

    getActiveProject(projectId: string): ProjectRow | undefined {
      return db
        .select()
        .from(projects)
        .where(and(eq(projects.id, projectId), isNull(projects.deletedAt)))
        .get();
    },

    getAnyProject(projectId: string): ProjectRow | undefined {
      return db.select().from(projects).where(eq(projects.id, projectId)).get();
    },

    getProjectStartBoundary(projectId: string): SceneBoundaryRow | undefined {
      return db
        .select()
        .from(sceneBoundaries)
        .where(and(eq(sceneBoundaries.projectId, projectId), eq(sceneBoundaries.kind, "project_start")))
        .get();
    },

    getActiveBook(bookId: string): BookRow | undefined {
      return db
        .select()
        .from(books)
        .where(and(eq(books.id, bookId), isNull(books.deletedAt)))
        .get();
    },

    getAnyBook(bookId: string): BookRow | undefined {
      return db.select().from(books).where(eq(books.id, bookId)).get();
    },

    getActiveChapter(chapterId: string): ChapterRow | undefined {
      return db
        .select()
        .from(chapters)
        .where(and(eq(chapters.id, chapterId), isNull(chapters.deletedAt)))
        .get();
    },

    getAnyChapter(chapterId: string): ChapterRow | undefined {
      return db.select().from(chapters).where(eq(chapters.id, chapterId)).get();
    },

    getActiveScene(sceneId: string): SceneRow | undefined {
      return db
        .select()
        .from(scenes)
        .where(and(eq(scenes.id, sceneId), isNull(scenes.deletedAt)))
        .get();
    },

    getAnyScene(sceneId: string): SceneRow | undefined {
      return db.select().from(scenes).where(eq(scenes.id, sceneId)).get();
    },

    listProjectBooks(projectId: string): BookRow[] {
      return db
        .select()
        .from(books)
        .where(eq(books.projectId, projectId))
        .orderBy(asc(books.orderIndex), asc(books.id))
        .all();
    },

    listProjectChapters(projectId: string): ChapterRow[] {
      return db
        .select()
        .from(chapters)
        .where(eq(chapters.projectId, projectId))
        .orderBy(asc(chapters.orderIndex), asc(chapters.id))
        .all();
    },

    listProjectScenes(projectId: string): SceneRow[] {
      return db
        .select()
        .from(scenes)
        .where(eq(scenes.projectId, projectId))
        .orderBy(asc(scenes.orderIndex), asc(scenes.id))
        .all();
    },

    iterateSearchableScenes(projectId: string): Iterable<Omit<ManuscriptSearchHit, "excerpt"> & { proseText: string }> {
      const statement = sqlite.prepare<[string], Omit<ManuscriptSearchHit, "excerpt"> & { proseText: string }>(`
        SELECT s.id AS sceneId, s.title AS sceneTitle, c.title AS chapterTitle, b.title AS bookTitle,
               r.prose_text AS proseText
        FROM scenes AS s
        JOIN chapters AS c ON c.id = s.chapter_id AND c.project_id = s.project_id
        JOIN books AS b ON b.id = c.book_id AND b.project_id = s.project_id
        JOIN scene_revisions AS r ON r.id = s.current_revision_id AND r.scene_id = s.id AND r.project_id = s.project_id
        WHERE s.project_id = ? AND s.deleted_at IS NULL AND c.deleted_at IS NULL AND b.deleted_at IS NULL
        ORDER BY s.series_order, s.id
      `);
      return statement.iterate(projectId);
    },

    listProjectBoundaries(projectId: string): SceneBoundaryRow[] {
      return db
        .select()
        .from(sceneBoundaries)
        .where(eq(sceneBoundaries.projectId, projectId))
        .all();
    },

    getSceneBoundaries(projectId: string, sceneId: string): SceneBoundaryRow[] {
      return db
        .select()
        .from(sceneBoundaries)
        .where(and(eq(sceneBoundaries.projectId, projectId), eq(sceneBoundaries.sceneId, sceneId)))
        .all();
    },

    getSceneRevision(projectId: string, sceneId: string, revisionId: string): SceneRevisionRow | undefined {
      return db
        .select()
        .from(sceneRevisions)
        .where(
          and(
            eq(sceneRevisions.id, revisionId),
            eq(sceneRevisions.sceneId, sceneId),
            eq(sceneRevisions.projectId, projectId),
          ),
        )
        .get();
    },

    getAnySceneRevisionById(revisionId: string): SceneRevisionRow | undefined {
      return db.select().from(sceneRevisions).where(eq(sceneRevisions.id, revisionId)).get();
    },

    countSceneRevisions(projectId: string, sceneId: string): number {
      const row = sqlite
        .prepare("SELECT COUNT(*) AS count FROM scene_revisions WHERE project_id = ? AND scene_id = ?")
        .get(projectId, sceneId) as { count: number };
      return row.count;
    },

    listSceneRevisions(projectId: string, sceneId: string, limit: number, offset: number): SceneRevisionRow[] {
      const rows = sqlite
        .prepare(
          `SELECT id, project_id, scene_id, parent_revision_id, document_json, prose_text, content_hash, word_count, reason, created_at
           FROM scene_revisions
           WHERE project_id = ? AND scene_id = ?
           ORDER BY created_at DESC, rowid DESC
           LIMIT ? OFFSET ?`,
        )
        .all(projectId, sceneId, limit, offset) as Array<{
        id: string;
        project_id: string;
        scene_id: string;
        parent_revision_id: string | null;
        document_json: string;
        prose_text: string;
        content_hash: string;
        word_count: number;
        reason: string;
        created_at: string;
      }>;
      return rows.map((r) => ({
        id: r.id,
        projectId: r.project_id,
        sceneId: r.scene_id,
        parentRevisionId: r.parent_revision_id,
        documentJson: r.document_json,
        proseText: r.prose_text,
        contentHash: r.content_hash,
        wordCount: r.word_count,
        reason: r.reason,
        createdAt: r.created_at,
      }));
    },

    worldTimePointExists(projectId: string, pointId: string): boolean {
      const row = sqlite
        .prepare("SELECT 1 FROM world_time_points WHERE project_id = ? AND id = ? LIMIT 1")
        .get(projectId, pointId);
      return Boolean(row);
    },

    getNextBookOrderIndex(projectId: string): number {
      const row = sqlite
        .prepare("SELECT COALESCE(MAX(order_index), -1) + 1 AS next_order FROM books WHERE project_id = ? AND deleted_at IS NULL")
        .get(projectId) as { next_order: number };
      return row.next_order;
    },

    getNextChapterOrderIndex(projectId: string, bookId: string): number {
      const row = sqlite
        .prepare(
          "SELECT COALESCE(MAX(order_index), -1) + 1 AS next_order FROM chapters WHERE project_id = ? AND book_id = ? AND deleted_at IS NULL",
        )
        .get(projectId, bookId) as { next_order: number };
      return row.next_order;
    },

    getNextSceneOrderIndex(projectId: string, chapterId: string): number {
      const row = sqlite
        .prepare(
          "SELECT COALESCE(MAX(order_index), -1) + 1 AS next_order FROM scenes WHERE project_id = ? AND chapter_id = ? AND deleted_at IS NULL",
        )
        .get(projectId, chapterId) as { next_order: number };
      return row.next_order;
    },

    insertProject(row: {
      id: string;
      title: string;
      genre: string;
      createdAt: string;
      updatedAt: string;
    }): ProjectRow {
      sqlite
        .prepare(
          `INSERT INTO projects (
            id, title, genre, author_style_notes, default_context_mode, context_epoch, canon_revision, created_at, updated_at, deleted_at
          ) VALUES (?, ?, ?, '', 'strict_pov', 0, 0, ?, ?, NULL)`,
        )
        .run(row.id, row.title, row.genre, row.createdAt, row.updatedAt);
      return this.getActiveProject(row.id)!;
    },

    insertProjectStartBoundary(id: string, projectId: string): SceneBoundaryRow {
      sqlite
        .prepare("INSERT INTO scene_boundaries (id, project_id, scene_id, kind) VALUES (?, ?, NULL, 'project_start')")
        .run(id, projectId);
      return { id, projectId, sceneId: null, kind: "project_start" };
    },

    insertBook(row: { id: string; projectId: string; title: string; orderIndex: number }): BookRow {
      sqlite
        .prepare("INSERT INTO books (id, project_id, title, order_index, deleted_at) VALUES (?, ?, ?, ?, NULL)")
        .run(row.id, row.projectId, row.title, row.orderIndex);
      return this.getActiveBook(row.id)!;
    },

    insertChapter(row: {
      id: string;
      projectId: string;
      bookId: string;
      title: string;
      orderIndex: number;
    }): ChapterRow {
      sqlite
        .prepare(
          "INSERT INTO chapters (id, project_id, book_id, title, order_index, author_notes, deleted_at) VALUES (?, ?, ?, ?, ?, '', NULL)",
        )
        .run(row.id, row.projectId, row.bookId, row.title, row.orderIndex);
      return this.getActiveChapter(row.id)!;
    },

    insertSceneWithoutCurrentRevision(row: {
      id: string;
      projectId: string;
      chapterId: string;
      title: string;
      orderIndex: number;
      seriesOrder: number | null;
      updatedAt: string;
    }): void {
      sqlite
        .prepare(
          `INSERT INTO scenes (
            id, project_id, chapter_id, title, order_index, series_order,
            pov_entity_id, author_beats, world_entry_id, world_exit_id, current_revision_id, updated_at, deleted_at
          ) VALUES (?, ?, ?, ?, ?, ?, NULL, '', NULL, NULL, NULL, ?, NULL)`,
        )
        .run(row.id, row.projectId, row.chapterId, row.title, row.orderIndex, row.seriesOrder, row.updatedAt);
    },

    insertSceneBoundary(row: {
      id: string;
      projectId: string;
      sceneId: string;
      kind: "entry" | "exit";
    }): SceneBoundaryRow {
      sqlite
        .prepare("INSERT INTO scene_boundaries (id, project_id, scene_id, kind) VALUES (?, ?, ?, ?)")
        .run(row.id, row.projectId, row.sceneId, row.kind);
      return row;
    },

    insertInitialSceneRevision(row: {
      id: string;
      projectId: string;
      sceneId: string;
      documentJson: string;
      proseText: string;
      contentHash: string;
      wordCount: number;
      reason?: "initial" | "import";
      createdAt: string;
    }): SceneRevisionRow {
      sqlite
        .prepare(
          `INSERT INTO scene_revisions (
            id, project_id, scene_id, parent_revision_id, document_json, prose_text, content_hash, word_count, reason, created_at
          ) VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          row.id,
          row.projectId,
          row.sceneId,
          row.documentJson,
          row.proseText,
          row.contentHash,
          row.wordCount,
          row.reason ?? "initial",
          row.createdAt,
        );
      return this.getSceneRevision(row.projectId, row.sceneId, row.id)!;
    },

    setSceneCurrentRevision(projectId: string, sceneId: string, revisionId: string, updatedAt: string): SceneRow {
      sqlite
        .prepare("UPDATE scenes SET current_revision_id = ?, updated_at = ? WHERE id = ? AND project_id = ?")
        .run(revisionId, updatedAt, sceneId, projectId);
      return this.getActiveScene(sceneId)!;
    },

    updateProjectDetails(projectId: string, title: string, genre: string) {
      sqlite.prepare("UPDATE projects SET title = ?, genre = ? WHERE id = ? AND deleted_at IS NULL")
        .run(title, genre, projectId);
    },

    incrementProjectContextEpoch(projectId: string, updatedAt: string): number {
      const row = sqlite
        .prepare(
          "UPDATE projects SET context_epoch = context_epoch + 1, updated_at = ? WHERE id = ? AND deleted_at IS NULL RETURNING context_epoch",
        )
        .get(updatedAt, projectId) as { context_epoch: number } | undefined;
      if (!row) {
        throw new Error(`Failed to increment context_epoch for project ${projectId}.`);
      }
      return row.context_epoch;
    },

    recomputeActiveSeriesOrder(projectId: string, updatedAt: string | null): void {
      const ordered = sqlite
        .prepare(
          `SELECT s.id
           FROM scenes s
           JOIN chapters c ON c.id = s.chapter_id AND c.project_id = s.project_id
           JOIN books b ON b.id = c.book_id AND b.project_id = c.project_id
           WHERE s.project_id = ?
             AND s.deleted_at IS NULL
             AND c.deleted_at IS NULL
             AND b.deleted_at IS NULL
           ORDER BY b.order_index ASC, b.id ASC, c.order_index ASC, c.id ASC, s.order_index ASC, s.id ASC`,
        )
        .pluck()
        .all(projectId) as string[];

      sqlite.prepare("UPDATE scenes SET series_order = NULL WHERE project_id = ? AND deleted_at IS NULL").run(projectId);
      const updateStmt = sqlite.prepare(
        "UPDATE scenes SET series_order = ?, updated_at = COALESCE(?, updated_at) WHERE id = ? AND project_id = ?",
      );
      for (let i = 0; i < ordered.length; i++) {
        updateStmt.run(i + 1, updatedAt, ordered[i], projectId);
      }
    },

    findForeignAndArchivedIds(projectId: string, candidateIds: string[]): {
      foreignEntityIds: Set<string>;
      archivedEntityIds: Set<string>;
    } {
      const foreignEntityIds = new Set<string>();
      const archivedEntityIds = new Set<string>();
      if (candidateIds.length === 0) {
        return { foreignEntityIds, archivedEntityIds };
      }

      const checkProjectStmt = sqlite.prepare("SELECT id FROM projects WHERE id = ?");
      const checkBookStmt = sqlite.prepare("SELECT project_id, deleted_at FROM books WHERE id = ?");
      const checkChapterStmt = sqlite.prepare("SELECT project_id, deleted_at FROM chapters WHERE id = ?");
      const checkSceneStmt = sqlite.prepare("SELECT project_id, deleted_at FROM scenes WHERE id = ?");

      for (const id of candidateIds) {
        const pRow = checkProjectStmt.get(id) as { id: string } | undefined;
        if (pRow && pRow.id !== projectId) {
          foreignEntityIds.add(id);
          continue;
        }
        const bRow = checkBookStmt.get(id) as { project_id: string; deleted_at: string | null } | undefined;
        if (bRow) {
          if (bRow.project_id !== projectId) foreignEntityIds.add(id);
          else if (bRow.deleted_at !== null) archivedEntityIds.add(id);
          continue;
        }
        const cRow = checkChapterStmt.get(id) as { project_id: string; deleted_at: string | null } | undefined;
        if (cRow) {
          if (cRow.project_id !== projectId) foreignEntityIds.add(id);
          else if (cRow.deleted_at !== null) archivedEntityIds.add(id);
          continue;
        }
        const sRow = checkSceneStmt.get(id) as { project_id: string; deleted_at: string | null } | undefined;
        if (sRow) {
          if (sRow.project_id !== projectId) foreignEntityIds.add(id);
          else if (sRow.deleted_at !== null) archivedEntityIds.add(id);
        }
      }

      return { foreignEntityIds, archivedEntityIds };
    },

    listValidCanonHeadBoundaries(projectId: string): CanonBoundaryCheckRow[] {
      const rows = db
        .select({
          versionId: canonVersions.id,
          logicalId: canonVersions.logicalId,
          predicate: canonVersions.predicate,
          revealBoundaryId: canonVersions.revealBoundaryId,
          hideBoundaryId: canonVersions.hideBoundaryId,
        })
        .from(canonVersions)
        .innerJoin(
          canonHeads,
          and(
            eq(canonHeads.projectId, canonVersions.projectId),
            eq(canonHeads.logicalId, canonVersions.logicalId),
            eq(canonHeads.versionId, canonVersions.id),
          ),
        )
        .where(and(
          eq(canonVersions.projectId, projectId),
          eq(canonHeads.lifecycle, "active"),
          eq(canonHeads.freshness, "valid"),
        ))
        .all();
      return rows;
    },

    getPassageBoundaryRowsForProject(projectId: string): PassageBoundaryCheckRow[] {
      return db
        .select({
          passageId: contextPassages.id,
          approval: contextPassages.approval,
          sourceSceneId: sceneRevisions.sceneId,
          revealBoundaryId: contextPassages.revealBoundaryId,
          coversThroughBoundaryId: contextPassages.coversThroughBoundaryId,
        })
        .from(contextPassages)
        .innerJoin(
          sceneRevisions,
          and(
            eq(sceneRevisions.id, contextPassages.sourceRevisionId),
            eq(sceneRevisions.projectId, contextPassages.projectId),
          ),
        )
        .where(eq(contextPassages.projectId, projectId))
        .all();
    },

    applyReorderPlan(projectId: string, plan: ProposedHierarchyPlan, updatedAt: string): void {
      const maxBookOffset = plan.books.length + 1000;
      const maxChapterOffset = plan.chapters.length + 1000;
      const maxSceneOffset = plan.scenes.length + 1000;

      // Phase 1: shift active order_index values to collision-free negative integers and clear active series_order.
      const bookTempStmt = sqlite.prepare("UPDATE books SET order_index = ? WHERE id = ? AND project_id = ?");
      for (let i = 0; i < plan.books.length; i++) {
        bookTempStmt.run(-(maxBookOffset + i + 1), plan.books[i].id, projectId);
      }

      const chapterTempStmt = sqlite.prepare("UPDATE chapters SET order_index = ? WHERE id = ? AND project_id = ?");
      for (let i = 0; i < plan.chapters.length; i++) {
        chapterTempStmt.run(-(maxChapterOffset + i + 1), plan.chapters[i].id, projectId);
      }

      const sceneTempStmt = sqlite.prepare(
        "UPDATE scenes SET order_index = ?, series_order = NULL WHERE id = ? AND project_id = ?",
      );
      for (let i = 0; i < plan.scenes.length; i++) {
        sceneTempStmt.run(-(maxSceneOffset + i + 1), plan.scenes[i].id, projectId);
      }

      // Phase 2: apply final authoritative hierarchy positions and series_order without altering world coordinates.
      const bookFinalStmt = sqlite.prepare("UPDATE books SET order_index = ? WHERE id = ? AND project_id = ?");
      for (const b of plan.books) {
        bookFinalStmt.run(b.orderIndex, b.id, projectId);
      }

      const chapterFinalStmt = sqlite.prepare(
        "UPDATE chapters SET book_id = ?, order_index = ? WHERE id = ? AND project_id = ?",
      );
      for (const c of plan.chapters) {
        chapterFinalStmt.run(c.bookId, c.orderIndex, c.id, projectId);
      }

      const sceneFinalStmt = sqlite.prepare(
        "UPDATE scenes SET chapter_id = ?, order_index = ?, series_order = ?, updated_at = ? WHERE id = ? AND project_id = ?",
      );
      for (const s of plan.scenes) {
        sceneFinalStmt.run(s.chapterId, s.orderIndex, s.seriesOrder, updatedAt, s.id, projectId);
      }
    },

    getIdempotencyRequest(
      projectId: string,
      scope: string,
      key: string,
    ): {
      requestHash: string;
      status: string;
      responseCode: number | null;
      responseJson: string | null;
    } | undefined {
      const row = sqlite
        .prepare(
          `SELECT request_hash, status, response_code, response_json
           FROM idempotency_requests
           WHERE project_id = ? AND scope = ? AND key = ?`,
        )
        .get(projectId, scope, key) as
        | {
            request_hash: string;
            status: string;
            response_code: number | null;
            response_json: string | null;
          }
        | undefined;
      if (!row) return undefined;
      return {
        requestHash: row.request_hash,
        status: row.status,
        responseCode: row.response_code,
        responseJson: row.response_json,
      };
    },

    insertCompletedIdempotencyRequest(row: {
      projectId: string;
      scope: string;
      key: string;
      requestHash: string;
      responseCode: number;
      responseJson: string;
    }): void {
      sqlite
        .prepare(
          `INSERT INTO idempotency_requests (
            project_id, scope, key, request_hash, status, response_code, response_json
          ) VALUES (?, ?, ?, ?, 'completed', ?, ?)`,
        )
        .run(row.projectId, row.scope, row.key, row.requestHash, row.responseCode, row.responseJson);
    },

    insertSceneRevisionWithReason(row: {
      id: string;
      projectId: string;
      sceneId: string;
      parentRevisionId: string;
      documentJson: string;
      proseText: string;
      contentHash: string;
      wordCount: number;
      reason: "autosave" | "snapshot" | "restore" | "ai_accepted";
      createdAt: string;
    }): SceneRevisionRow {
      sqlite
        .prepare(
          `INSERT INTO scene_revisions (
            id, project_id, scene_id, parent_revision_id, document_json, prose_text, content_hash, word_count, reason, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          row.id,
          row.projectId,
          row.sceneId,
          row.parentRevisionId,
          row.documentJson,
          row.proseText,
          row.contentHash,
          row.wordCount,
          row.reason,
          row.createdAt,
        );
      return this.getSceneRevision(row.projectId, row.sceneId, row.id)!;
    },

    compareAndSwapSceneRevision(
      projectId: string,
      sceneId: string,
      expectedBaseRevisionId: string,
      newRevisionId: string,
      updatedAt: string,
    ): boolean {
      const info = sqlite
        .prepare(
          `UPDATE scenes
           SET current_revision_id = ?, updated_at = ?
           WHERE id = ? AND project_id = ? AND current_revision_id = ? AND deleted_at IS NULL`,
        )
        .run(newRevisionId, updatedAt, sceneId, projectId, expectedBaseRevisionId);
      return info.changes === 1;
    },

    softArchiveScene(projectId: string, sceneId: string, deletedAt: string): boolean {
      const info = sqlite
        .prepare(
          `UPDATE scenes
           SET deleted_at = ?, series_order = NULL, updated_at = ?
           WHERE id = ? AND project_id = ? AND deleted_at IS NULL`,
        )
        .run(deletedAt, deletedAt, sceneId, projectId);
      return info.changes === 1;
    },

    compactActiveScenesInChapter(projectId: string, chapterId: string): void {
      const activeIds = sqlite
        .prepare(
          `SELECT id FROM scenes
           WHERE project_id = ? AND chapter_id = ? AND deleted_at IS NULL
           ORDER BY order_index ASC, id ASC`,
        )
        .pluck()
        .all(projectId, chapterId) as string[];
      const tempStmt = sqlite.prepare("UPDATE scenes SET order_index = ? WHERE id = ? AND project_id = ?");
      const finalStmt = sqlite.prepare("UPDATE scenes SET order_index = ? WHERE id = ? AND project_id = ?");
      const offset = activeIds.length + 1000;
      for (let i = 0; i < activeIds.length; i++) {
        tempStmt.run(-(offset + i + 1), activeIds[i], projectId);
      }
      for (let i = 0; i < activeIds.length; i++) {
        finalStmt.run(i, activeIds[i], projectId);
      }
    },

    unarchiveSceneIntoChapter(
      projectId: string,
      sceneId: string,
      targetChapterId: string,
      position: number,
      updatedAt: string,
    ): void {
      const activeIds = sqlite
        .prepare(
          `SELECT id FROM scenes
           WHERE project_id = ? AND chapter_id = ? AND deleted_at IS NULL
           ORDER BY order_index ASC, id ASC`,
        )
        .pluck()
        .all(projectId, targetChapterId) as string[];

      const orderedIds = activeIds.slice();
      orderedIds.splice(position, 0, sceneId);

      const offset = orderedIds.length + 1000;
      const tempStmt = sqlite.prepare("UPDATE scenes SET order_index = ? WHERE id = ? AND project_id = ?");
      for (let i = 0; i < activeIds.length; i++) {
        tempStmt.run(-(offset + i + 1), activeIds[i], projectId);
      }

      sqlite
        .prepare(
          `UPDATE scenes
           SET deleted_at = NULL, chapter_id = ?, order_index = ?, series_order = NULL, updated_at = ?
           WHERE id = ? AND project_id = ?`,
        )
        .run(targetChapterId, -(offset + orderedIds.length + 10), updatedAt, sceneId, projectId);

      const finalStmt = sqlite.prepare("UPDATE scenes SET order_index = ? WHERE id = ? AND project_id = ?");
      for (let i = 0; i < orderedIds.length; i++) {
        finalStmt.run(i, orderedIds[i], projectId);
      }
    },

    listActiveEntities(projectId: string, kind?: string): Array<{
      id: string;
      projectId: string;
      kind: string;
      authorLabel: string;
      authorNotes: string;
      deletedAt: string | null;
    }> {
      const sqlQuery = kind
        ? `SELECT id, project_id, kind, author_label, author_notes, deleted_at
           FROM entities
           WHERE project_id = ? AND kind = ? AND deleted_at IS NULL
           ORDER BY kind ASC, author_label COLLATE NOCASE ASC, id ASC`
        : `SELECT id, project_id, kind, author_label, author_notes, deleted_at
           FROM entities
           WHERE project_id = ? AND deleted_at IS NULL
           ORDER BY kind ASC, author_label COLLATE NOCASE ASC, id ASC`;

      const rows = (kind
        ? sqlite.prepare(sqlQuery).all(projectId, kind)
        : sqlite.prepare(sqlQuery).all(projectId)) as Array<{
        id: string;
        project_id: string;
        kind: string;
        author_label: string;
        author_notes: string;
        deleted_at: string | null;
      }>;

      return rows.map((r) => ({
        id: r.id,
        projectId: r.project_id,
        kind: r.kind,
        authorLabel: r.author_label,
        authorNotes: r.author_notes,
        deletedAt: r.deleted_at,
      }));
    },

    getAnyEntity(entityId: string): {
      id: string;
      projectId: string;
      kind: string;
      authorLabel: string;
      authorNotes: string;
      deletedAt: string | null;
    } | undefined {
      const r = sqlite
        .prepare("SELECT id, project_id, kind, author_label, author_notes, deleted_at FROM entities WHERE id = ?")
        .get(entityId) as
        | {
            id: string;
            project_id: string;
            kind: string;
            author_label: string;
            author_notes: string;
            deleted_at: string | null;
          }
        | undefined;
      if (!r) return undefined;
      return {
        id: r.id,
        projectId: r.project_id,
        kind: r.kind,
        authorLabel: r.author_label,
        authorNotes: r.author_notes,
        deletedAt: r.deleted_at,
      };
    },

    insertEntity(row: {
      id: string;
      projectId: string;
      kind: string;
      authorLabel: string;
      authorNotes: string;
    }) {
      sqlite
        .prepare(
          "INSERT INTO entities (id, project_id, kind, author_label, author_notes, deleted_at) VALUES (?, ?, ?, ?, ?, NULL)",
        )
        .run(row.id, row.projectId, row.kind, row.authorLabel, row.authorNotes);
      return this.getAnyEntity(row.id)!;
    },

    updateEntityFields(
      entityId: string,
      projectId: string,
      patch: { kind?: string; authorLabel?: string; authorNotes?: string },
    ) {
      const sets: string[] = [];
      const values: unknown[] = [];
      if (patch.kind !== undefined) {
        sets.push("kind = ?");
        values.push(patch.kind);
      }
      if (patch.authorLabel !== undefined) {
        sets.push("author_label = ?");
        values.push(patch.authorLabel);
      }
      if (patch.authorNotes !== undefined) {
        sets.push("author_notes = ?");
        values.push(patch.authorNotes);
      }
      if (sets.length > 0) {
        values.push(entityId, projectId);
        sqlite
          .prepare(`UPDATE entities SET ${sets.join(", ")} WHERE id = ? AND project_id = ? AND deleted_at IS NULL`)
          .run(...values);
      }
      return this.getAnyEntity(entityId)!;
    },

    softDeleteEntity(entityId: string, projectId: string, deletedAt: string): void {
      sqlite
        .prepare("UPDATE entities SET deleted_at = ? WHERE id = ? AND project_id = ? AND deleted_at IS NULL")
        .run(deletedAt, entityId, projectId);
      sqlite.prepare("DELETE FROM scene_entities WHERE project_id = ? AND entity_id = ?").run(projectId, entityId);
    },

    listEntityScenes(projectId: string, entityId: string) {
      return sqlite.prepare(`
        SELECT s.id AS sceneId, s.title, c.title AS chapter, b.title AS book,
               s.series_order AS position, s.pov_entity_id AS povId, se.entity_id AS attachmentId
        FROM scenes s
        JOIN chapters c ON c.id = s.chapter_id AND c.project_id = s.project_id
        JOIN books b ON b.id = c.book_id AND b.project_id = s.project_id
        LEFT JOIN scene_entities se ON se.scene_id = s.id AND se.project_id = s.project_id AND se.entity_id = ?
        WHERE s.project_id = ? AND s.deleted_at IS NULL AND c.deleted_at IS NULL AND b.deleted_at IS NULL
          AND (s.pov_entity_id = ? OR se.entity_id IS NOT NULL)
        ORDER BY s.series_order
      `).all(entityId, projectId, entityId) as Array<{
        sceneId: string; title: string; chapter: string; book: string; position: number;
        povId: string | null; attachmentId: string | null;
      }>;
    },

    listSceneAttachments(projectId: string, sceneId: string): Array<{
      projectId: string;
      sceneId: string;
      entityId: string;
      kind: string;
      authorLabel: string;
      authorNotes: string;
      attachedBy: string;
    }> {
      const rows = sqlite
        .prepare(
          `SELECT se.project_id, se.scene_id, se.entity_id, se.attached_by,
                  e.kind, e.author_label, e.author_notes
           FROM scene_entities se
           JOIN entities e ON e.id = se.entity_id AND e.project_id = se.project_id
           WHERE se.project_id = ? AND se.scene_id = ? AND e.deleted_at IS NULL
           ORDER BY e.kind ASC, e.author_label COLLATE NOCASE ASC, e.id ASC`,
        )
        .all(projectId, sceneId) as Array<{
        project_id: string;
        scene_id: string;
        entity_id: string;
        attached_by: string;
        kind: string;
        author_label: string;
        author_notes: string;
      }>;
      return rows.map((r) => ({
        projectId: r.project_id,
        sceneId: r.scene_id,
        entityId: r.entity_id,
        kind: r.kind,
        authorLabel: r.author_label,
        authorNotes: r.author_notes,
        attachedBy: r.attached_by,
      }));
    },

    upsertAuthorSceneEntity(projectId: string, sceneId: string, entityId: string): { changed: boolean } {
      const existing = sqlite
        .prepare("SELECT attached_by FROM scene_entities WHERE project_id = ? AND scene_id = ? AND entity_id = ?")
        .get(projectId, sceneId, entityId) as { attached_by: string } | undefined;
      if (!existing) {
        sqlite
          .prepare(
            "INSERT INTO scene_entities (project_id, scene_id, entity_id, attached_by) VALUES (?, ?, ?, 'author')",
          )
          .run(projectId, sceneId, entityId);
        return { changed: true };
      }
      if (existing.attached_by !== "author") {
        sqlite
          .prepare(
            "UPDATE scene_entities SET attached_by = 'author' WHERE project_id = ? AND scene_id = ? AND entity_id = ?",
          )
          .run(projectId, sceneId, entityId);
        return { changed: true };
      }
      return { changed: false };
    },

    deleteSceneEntityAttachment(projectId: string, sceneId: string, entityId: string): boolean {
      const info = sqlite
        .prepare("DELETE FROM scene_entities WHERE project_id = ? AND scene_id = ? AND entity_id = ?")
        .run(projectId, sceneId, entityId);
      return info.changes > 0;
    },

    listWorldTimePointsWithUsage(projectId: string): Array<{
      id: string;
      projectId: string;
      ordinal: number;
      label: string;
      referencedBySceneCount: number;
      referencedByCanonCount: number;
    }> {
      const rows = sqlite
        .prepare(
          `SELECT w.id, w.project_id, w.ordinal, w.label,
                  (SELECT COUNT(*) FROM scenes s WHERE s.project_id = w.project_id AND (s.world_entry_id = w.id OR s.world_exit_id = w.id)) AS scene_ref_count,
                  (SELECT COUNT(*) FROM canon_versions cv WHERE cv.project_id = w.project_id AND (cv.world_from_id = w.id OR cv.world_to_id = w.id)) AS canon_ref_count
           FROM world_time_points w
           WHERE w.project_id = ?
           ORDER BY w.ordinal ASC, w.id ASC`,
        )
        .all(projectId) as Array<{
        id: string;
        project_id: string;
        ordinal: number;
        label: string;
        scene_ref_count: number;
        canon_ref_count: number;
      }>;
      return rows.map((r) => ({
        id: r.id,
        projectId: r.project_id,
        ordinal: r.ordinal,
        label: r.label,
        referencedBySceneCount: r.scene_ref_count,
        referencedByCanonCount: r.canon_ref_count,
      }));
    },

    getAnyWorldTimePoint(pointId: string): {
      id: string;
      projectId: string;
      ordinal: number;
      label: string;
    } | undefined {
      const row = sqlite
        .prepare("SELECT id, project_id, ordinal, label FROM world_time_points WHERE id = ?")
        .get(pointId) as { id: string; project_id: string; ordinal: number; label: string } | undefined;
      if (!row) return undefined;
      return {
        id: row.id,
        projectId: row.project_id,
        ordinal: row.ordinal,
        label: row.label,
      };
    },

    getWorldTimePointByOrdinal(
      projectId: string,
      ordinal: number,
    ): { id: string; projectId: string; ordinal: number; label: string } | undefined {
      const row = sqlite
        .prepare("SELECT id, project_id, ordinal, label FROM world_time_points WHERE project_id = ? AND ordinal = ?")
        .get(projectId, ordinal) as { id: string; project_id: string; ordinal: number; label: string } | undefined;
      if (!row) return undefined;
      return {
        id: row.id,
        projectId: row.project_id,
        ordinal: row.ordinal,
        label: row.label,
      };
    },

    insertWorldTimePoint(row: {
      id: string;
      projectId: string;
      ordinal: number;
      label: string;
    }) {
      sqlite
        .prepare("INSERT INTO world_time_points (id, project_id, ordinal, label) VALUES (?, ?, ?, ?)")
        .run(row.id, row.projectId, row.ordinal, row.label);
      return this.getAnyWorldTimePoint(row.id)!;
    },

    updateWorldTimePointFields(
      pointId: string,
      projectId: string,
      patch: { ordinal?: number; label?: string },
    ) {
      const sets: string[] = [];
      const values: unknown[] = [];
      if (patch.ordinal !== undefined) {
        sets.push("ordinal = ?");
        values.push(patch.ordinal);
      }
      if (patch.label !== undefined) {
        sets.push("label = ?");
        values.push(patch.label);
      }
      if (sets.length > 0) {
        values.push(pointId, projectId);
        sqlite
          .prepare(`UPDATE world_time_points SET ${sets.join(", ")} WHERE id = ? AND project_id = ?`)
          .run(...values);
      }
      return this.getAnyWorldTimePoint(pointId)!;
    },

    deleteWorldTimePoint(pointId: string, projectId: string): boolean {
      const info = sqlite
        .prepare("DELETE FROM world_time_points WHERE id = ? AND project_id = ?")
        .run(pointId, projectId);
      return info.changes > 0;
    },

    findScenesReferencingWorldPoint(
      projectId: string,
      pointId: string,
    ): Array<{ id: string; title: string; worldEntryId: string | null; worldExitId: string | null }> {
      const rows = sqlite
        .prepare(
          `SELECT id, title, world_entry_id, world_exit_id
           FROM scenes
           WHERE project_id = ? AND (world_entry_id = ? OR world_exit_id = ?)
           ORDER BY series_order ASC, id ASC`,
        )
        .all(projectId, pointId, pointId) as Array<{
        id: string;
        title: string;
        world_entry_id: string | null;
        world_exit_id: string | null;
      }>;
      return rows.map((r) => ({
        id: r.id,
        title: r.title,
        worldEntryId: r.world_entry_id,
        worldExitId: r.world_exit_id,
      }));
    },

    findCanonIntervalsReferencingWorldPoint(
      projectId: string,
      pointId: string,
    ): Array<{
      id: string;
      logicalId: string;
      predicate: string;
      worldFromId: string | null;
      worldToId: string | null;
    }> {
      const rows = sqlite
        .prepare(
          `SELECT id, logical_id, predicate, world_from_id, world_to_id
           FROM canon_versions
           WHERE project_id = ? AND (world_from_id = ? OR world_to_id = ?)
           ORDER BY created_at ASC, id ASC`,
        )
        .all(projectId, pointId, pointId) as Array<{
        id: string;
        logical_id: string;
        predicate: string;
        world_from_id: string | null;
        world_to_id: string | null;
      }>;
      return rows.map((r) => ({
        id: r.id,
        logicalId: r.logical_id,
        predicate: r.predicate,
        worldFromId: r.world_from_id,
        worldToId: r.world_to_id,
      }));
    },

    listValidCanonHeadWorldIntervals(projectId: string): CanonWorldInterval[] {
      return sqlite.prepare(`
        SELECT v.id, v.logical_id AS logicalId, v.kind, v.predicate,
               v.subject_entity_id AS subjectEntityId, v.object_entity_id AS objectEntityId,
               v.world_from_id AS worldFromId, v.world_to_id AS worldToId
        FROM canon_heads AS h
        JOIN canon_versions AS v
          ON v.project_id = h.project_id AND v.logical_id = h.logical_id AND v.id = h.version_id
        WHERE h.project_id = ? AND h.lifecycle = 'active' AND h.freshness = 'valid'
          AND v.temporal_mode = 'world' AND v.kind IN ('state', 'relationship')
        ORDER BY v.id
      `).all(projectId) as CanonWorldInterval[];
    },

    findPassagesReferencingWorldPoint(projectId: string, pointId: string): string[] {
      return sqlite
        .prepare("SELECT id FROM context_passages WHERE project_id = ? AND world_through_id = ? ORDER BY id ASC")
        .pluck()
        .all(projectId, pointId) as string[];
    },

    findSceneBeatsReferencingWorldPoint(
      projectId: string,
      pointId: string,
    ): Array<{ id: string; sceneId: string; summary: string }> {
      return sqlite
        .prepare(
          `SELECT id, scene_id AS sceneId, summary
           FROM scene_beats
           WHERE project_id = ? AND world_time_point_id = ?
           ORDER BY scene_id ASC, ordinal ASC, id ASC`,
        )
        .all(projectId, pointId) as Array<{ id: string; sceneId: string; summary: string }>;
    },

    listProjectEntityAliases(projectId: string): EntityAliasRow[] {
      return sqlite
        .prepare(
          `SELECT id, project_id AS projectId, entity_id AS entityId, alias, created_at AS createdAt
           FROM entity_aliases
           WHERE project_id = ?
           ORDER BY entity_id ASC, alias COLLATE NOCASE ASC, id ASC`,
        )
        .all(projectId) as EntityAliasRow[];
    },

    listEntityAliases(projectId: string, entityId: string): EntityAliasRow[] {
      return sqlite
        .prepare(
          `SELECT id, project_id AS projectId, entity_id AS entityId, alias, created_at AS createdAt
           FROM entity_aliases
           WHERE project_id = ? AND entity_id = ?
           ORDER BY alias COLLATE NOCASE ASC, id ASC`,
        )
        .all(projectId, entityId) as EntityAliasRow[];
    },

    getAnyEntityAlias(aliasId: string): EntityAliasRow | undefined {
      return sqlite
        .prepare(
          `SELECT id, project_id AS projectId, entity_id AS entityId, alias, created_at AS createdAt
           FROM entity_aliases
           WHERE id = ?`,
        )
        .get(aliasId) as EntityAliasRow | undefined;
    },

    findEntityAliasConflict(projectId: string, alias: string): EntityAliasRow | undefined {
      return sqlite
        .prepare(
          `SELECT id, project_id AS projectId, entity_id AS entityId, alias, created_at AS createdAt
           FROM entity_aliases
           WHERE project_id = ? AND lower(alias) = lower(?)`,
        )
        .get(projectId, alias) as EntityAliasRow | undefined;
    },

    insertEntityAlias(row: { id: string; projectId: string; entityId: string; alias: string }): EntityAliasRow {
      sqlite
        .prepare("INSERT INTO entity_aliases (id, project_id, entity_id, alias) VALUES (?, ?, ?, ?)")
        .run(row.id, row.projectId, row.entityId, row.alias);
      return this.getAnyEntityAlias(row.id)!;
    },

    deleteEntityAlias(aliasId: string, projectId: string): boolean {
      const info = sqlite
        .prepare("DELETE FROM entity_aliases WHERE id = ? AND project_id = ?")
        .run(aliasId, projectId);
      return info.changes > 0;
    },

    listProjectEntityAttributes(projectId: string): EntityAttributeRow[] {
      return sqlite
        .prepare(
          `SELECT id, project_id AS projectId, entity_id AS entityId, attr_key AS attrKey, attr_value AS attrValue, sort_order AS sortOrder
           FROM entity_attributes
           WHERE project_id = ?
           ORDER BY entity_id ASC, sort_order ASC, id ASC`,
        )
        .all(projectId) as EntityAttributeRow[];
    },

    listEntityAttributes(projectId: string, entityId: string): EntityAttributeRow[] {
      return sqlite
        .prepare(
          `SELECT id, project_id AS projectId, entity_id AS entityId, attr_key AS attrKey, attr_value AS attrValue, sort_order AS sortOrder
           FROM entity_attributes
           WHERE project_id = ? AND entity_id = ?
           ORDER BY sort_order ASC, id ASC`,
        )
        .all(projectId, entityId) as EntityAttributeRow[];
    },

    getAnyEntityAttribute(attributeId: string): EntityAttributeRow | undefined {
      return sqlite
        .prepare(
          `SELECT id, project_id AS projectId, entity_id AS entityId, attr_key AS attrKey, attr_value AS attrValue, sort_order AS sortOrder
           FROM entity_attributes
           WHERE id = ?`,
        )
        .get(attributeId) as EntityAttributeRow | undefined;
    },

    findEntityAttributeByKey(projectId: string, entityId: string, attrKey: string): EntityAttributeRow | undefined {
      return sqlite
        .prepare(
          `SELECT id, project_id AS projectId, entity_id AS entityId, attr_key AS attrKey, attr_value AS attrValue, sort_order AS sortOrder
           FROM entity_attributes
           WHERE project_id = ? AND entity_id = ? AND lower(attr_key) = lower(?)`,
        )
        .get(projectId, entityId, attrKey) as EntityAttributeRow | undefined;
    },

    getNextEntityAttributeOrder(projectId: string, entityId: string): number {
      const row = sqlite
        .prepare("SELECT COALESCE(MAX(sort_order), -1) AS maxOrder FROM entity_attributes WHERE project_id = ? AND entity_id = ?")
        .get(projectId, entityId) as { maxOrder: number };
      return row.maxOrder + 1;
    },

    upsertEntityAttribute(row: {
      id: string;
      projectId: string;
      entityId: string;
      attrKey: string;
      attrValue: string;
      sortOrder?: number;
    }): EntityAttributeRow {
      const existing = this.findEntityAttributeByKey(row.projectId, row.entityId, row.attrKey);
      if (existing) {
        sqlite
          .prepare(
            `UPDATE entity_attributes
             SET attr_key = ?, attr_value = ?, sort_order = COALESCE(?, sort_order)
             WHERE id = ? AND project_id = ?`,
          )
          .run(row.attrKey, row.attrValue, row.sortOrder ?? null, existing.id, row.projectId);
        return this.getAnyEntityAttribute(existing.id)!;
      }
      const order = row.sortOrder ?? this.getNextEntityAttributeOrder(row.projectId, row.entityId);
      sqlite
        .prepare(
          "INSERT INTO entity_attributes (id, project_id, entity_id, attr_key, attr_value, sort_order) VALUES (?, ?, ?, ?, ?, ?)",
        )
        .run(row.id, row.projectId, row.entityId, row.attrKey, row.attrValue, order);
      return this.getAnyEntityAttribute(row.id)!;
    },

    deleteEntityAttribute(attributeId: string, projectId: string): boolean {
      const info = sqlite
        .prepare("DELETE FROM entity_attributes WHERE id = ? AND project_id = ?")
        .run(attributeId, projectId);
      return info.changes > 0;
    },

    listSceneBeats(projectId: string, sceneId: string): SceneBeatRow[] {
      return sqlite
        .prepare(
          `SELECT id, project_id AS projectId, scene_id AS sceneId, ordinal, summary, status, world_time_point_id AS worldTimePointId, created_at AS createdAt
           FROM scene_beats
           WHERE project_id = ? AND scene_id = ?
           ORDER BY ordinal ASC, id ASC`,
        )
        .all(projectId, sceneId) as SceneBeatRow[];
    },

    listProjectSceneBeats(projectId: string): SceneBeatRow[] {
      return sqlite
        .prepare(
          `SELECT id, project_id AS projectId, scene_id AS sceneId, ordinal, summary, status, world_time_point_id AS worldTimePointId, created_at AS createdAt
           FROM scene_beats
           WHERE project_id = ?
           ORDER BY scene_id ASC, ordinal ASC, id ASC`,
        )
        .all(projectId) as SceneBeatRow[];
    },

    getAnySceneBeat(beatId: string): SceneBeatRow | undefined {
      return sqlite
        .prepare(
          `SELECT id, project_id AS projectId, scene_id AS sceneId, ordinal, summary, status, world_time_point_id AS worldTimePointId, created_at AS createdAt
           FROM scene_beats
           WHERE id = ?`,
        )
        .get(beatId) as SceneBeatRow | undefined;
    },

    getNextSceneBeatOrdinal(projectId: string, sceneId: string): number {
      const row = sqlite
        .prepare("SELECT COALESCE(MAX(ordinal), 0) AS maxOrdinal FROM scene_beats WHERE project_id = ? AND scene_id = ?")
        .get(projectId, sceneId) as { maxOrdinal: number };
      return row.maxOrdinal + 1;
    },

    insertSceneBeat(row: {
      id: string;
      projectId: string;
      sceneId: string;
      ordinal: number;
      summary: string;
      status: string;
      worldTimePointId: string | null;
    }): SceneBeatRow {
      sqlite
        .prepare(
          `INSERT INTO scene_beats (id, project_id, scene_id, ordinal, summary, status, world_time_point_id)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(row.id, row.projectId, row.sceneId, row.ordinal, row.summary, row.status, row.worldTimePointId);
      return this.getAnySceneBeat(row.id)!;
    },

    updateSceneBeatFields(
      beatId: string,
      projectId: string,
      patch: { summary?: string; status?: string; worldTimePointId?: string | null; ordinal?: number },
    ): SceneBeatRow {
      const sets: string[] = [];
      const values: unknown[] = [];
      if (patch.summary !== undefined) {
        sets.push("summary = ?");
        values.push(patch.summary);
      }
      if (patch.status !== undefined) {
        sets.push("status = ?");
        values.push(patch.status);
      }
      if (patch.worldTimePointId !== undefined) {
        sets.push("world_time_point_id = ?");
        values.push(patch.worldTimePointId);
      }
      if (patch.ordinal !== undefined) {
        sets.push("ordinal = ?");
        values.push(patch.ordinal);
      }
      if (sets.length > 0) {
        values.push(beatId, projectId);
        sqlite
          .prepare(`UPDATE scene_beats SET ${sets.join(", ")} WHERE id = ? AND project_id = ?`)
          .run(...values);
      }
      return this.getAnySceneBeat(beatId)!;
    },

    reorderSceneBeats(projectId: string, sceneId: string, orderedIds: readonly string[]): void {
      const stmt = sqlite.prepare("UPDATE scene_beats SET ordinal = ? WHERE id = ? AND project_id = ? AND scene_id = ?");
      orderedIds.forEach((beatId, index) => {
        stmt.run(index + 1, beatId, projectId, sceneId);
      });
    },

    compactSceneBeatOrdinals(projectId: string, sceneId: string): void {
      const rows = this.listSceneBeats(projectId, sceneId);
      this.reorderSceneBeats(projectId, sceneId, rows.map((r) => r.id));
    },

    deleteSceneBeat(beatId: string, projectId: string): boolean {
      const info = sqlite
        .prepare("DELETE FROM scene_beats WHERE id = ? AND project_id = ?")
        .run(beatId, projectId);
      return info.changes > 0;
    },

    updateSceneMetadataFields(
      sceneId: string,
      projectId: string,
      patch: {
        title?: string;
        authorBeats?: string;
        povEntityId?: string | null;
        status?: string;
        colorTag?: string | null;
        synopsis?: string;
        worldEntryId?: string | null;
        worldExitId?: string | null;
        updatedAt: string;
      },
    ): SceneRow {
      const sets: string[] = ["updated_at = ?"];
      const values: unknown[] = [patch.updatedAt];
      if (patch.title !== undefined) {
        sets.push("title = ?");
        values.push(patch.title);
      }
      if (patch.authorBeats !== undefined) {
        sets.push("author_beats = ?");
        values.push(patch.authorBeats);
      }
      if (patch.povEntityId !== undefined) {
        sets.push("pov_entity_id = ?");
        values.push(patch.povEntityId);
      }
      if (patch.status !== undefined) {
        sets.push("status = ?");
        values.push(patch.status);
      }
      if (patch.colorTag !== undefined) {
        sets.push("color_tag = ?");
        values.push(patch.colorTag);
      }
      if (patch.synopsis !== undefined) {
        sets.push("synopsis = ?");
        values.push(patch.synopsis);
      }
      if (patch.worldEntryId !== undefined) {
        sets.push("world_entry_id = ?");
        values.push(patch.worldEntryId);
      }
      if (patch.worldExitId !== undefined) {
        sets.push("world_exit_id = ?");
        values.push(patch.worldExitId);
      }
      values.push(sceneId, projectId);
      sqlite
        .prepare(`UPDATE scenes SET ${sets.join(", ")} WHERE id = ? AND project_id = ? AND deleted_at IS NULL`)
        .run(...values);
      return this.getActiveScene(sceneId)!;
    },

    listProjectSceneWordCounts(projectId: string): Map<string, number> {
      const rows = sqlite
        .prepare(
          `SELECT s.id AS sceneId, COALESCE(r.word_count, 0) AS wordCount
           FROM scenes s
           LEFT JOIN scene_revisions r ON r.id = s.current_revision_id AND r.project_id = s.project_id
           WHERE s.project_id = ?`,
        )
        .all(projectId) as Array<{ sceneId: string; wordCount: number }>;
      const map = new Map<string, number>();
      for (const row of rows) {
        map.set(row.sceneId, row.wordCount);
      }
      return map;
    },

    listWritingSessions(projectId: string): WritingSessionRow[] {
      return sqlite
        .prepare(
          `SELECT id, project_id AS projectId, session_date AS sessionDate,
                  words_added AS wordsAdded, words_deleted AS wordsDeleted,
                  duration_seconds AS durationSeconds, created_at AS createdAt, updated_at AS updatedAt
           FROM writing_sessions
           WHERE project_id = ?
           ORDER BY session_date DESC`,
        )
        .all(projectId) as WritingSessionRow[];
    },

    upsertWritingSession(input: {
      id: string;
      projectId: string;
      sessionDate: string;
      wordsAdded: number;
      wordsDeleted: number;
      durationSeconds: number;
      now: string;
    }): WritingSessionRow {
      sqlite
        .prepare(
          `INSERT INTO writing_sessions (id, project_id, session_date, words_added, words_deleted, duration_seconds, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(project_id, session_date) DO UPDATE SET
             words_added = writing_sessions.words_added + excluded.words_added,
             words_deleted = writing_sessions.words_deleted + excluded.words_deleted,
             duration_seconds = writing_sessions.duration_seconds + excluded.duration_seconds,
             updated_at = excluded.updated_at`,
        )
        .run(
          input.id,
          input.projectId,
          input.sessionDate,
          input.wordsAdded,
          input.wordsDeleted,
          input.durationSeconds,
          input.now,
          input.now,
        );
      return sqlite
        .prepare(
          `SELECT id, project_id AS projectId, session_date AS sessionDate,
                  words_added AS wordsAdded, words_deleted AS wordsDeleted,
                  duration_seconds AS durationSeconds, created_at AS createdAt, updated_at AS updatedAt
           FROM writing_sessions
           WHERE project_id = ? AND session_date = ?`,
        )
        .get(input.projectId, input.sessionDate) as WritingSessionRow;
    },

    listSnippets(projectId: string): SnippetRow[] {
      return sqlite
        .prepare(
          `SELECT id, project_id AS projectId, title, content_md AS contentMd,
                  tags_json AS tagsJson, category, source, pinned, created_at AS createdAt, updated_at AS updatedAt
           FROM snippets
           WHERE project_id = ?
           ORDER BY updated_at DESC, id DESC`,
        )
        .all(projectId) as SnippetRow[];
    },

    getSnippet(projectId: string, snippetId: string): SnippetRow | undefined {
      return sqlite
        .prepare(
          `SELECT id, project_id AS projectId, title, content_md AS contentMd,
                  tags_json AS tagsJson, category, source, pinned, created_at AS createdAt, updated_at AS updatedAt
           FROM snippets
           WHERE project_id = ? AND id = ?`,
        )
        .get(projectId, snippetId) as SnippetRow | undefined;
    },

    insertSnippet(input: NotebookFields & {
      id: string;
      projectId: string;
      title: string;
      contentMd: string;
      tagsJson: string;
      now: string;
    }): SnippetRow {
      sqlite
        .prepare(
          `INSERT INTO snippets (id, project_id, title, content_md, tags_json, category, source, pinned, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(input.id, input.projectId, input.title, input.contentMd, input.tagsJson, input.category, input.source, input.pinned, input.now, input.now);
      return this.getSnippet(input.projectId, input.id)!;
    },

    updateSnippet(
      projectId: string,
      snippetId: string,
      patch: Partial<NotebookFields> & { title?: string; contentMd?: string; tagsJson?: string; updatedAt: string },
    ): SnippetRow | undefined {
      const sets: string[] = ["updated_at = ?"];
      const values: unknown[] = [patch.updatedAt];
      if (patch.title !== undefined) {
        sets.push("title = ?");
        values.push(patch.title);
      }
      if (patch.contentMd !== undefined) {
        sets.push("content_md = ?");
        values.push(patch.contentMd);
      }
      for (const field of ["category", "source", "pinned"] as const) {
        if (patch[field] !== undefined) {
          sets.push(field + " = ?");
          values.push(patch[field]);
        }
      }
      if (patch.tagsJson !== undefined) {
        sets.push("tags_json = ?");
        values.push(patch.tagsJson);
      }
      values.push(projectId, snippetId);
      const info = sqlite
        .prepare(`UPDATE snippets SET ${sets.join(", ")} WHERE project_id = ? AND id = ?`)
        .run(...values);
      if (info.changes === 0) return undefined;
      return this.getSnippet(projectId, snippetId);
    },

    deleteSnippet(projectId: string, snippetId: string): boolean {
      const info = sqlite
        .prepare(`DELETE FROM snippets WHERE project_id = ? AND id = ?`)
        .run(projectId, snippetId);
      return info.changes > 0;
    },
  };
}
