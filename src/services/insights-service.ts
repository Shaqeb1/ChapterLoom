import type Database from "better-sqlite3";
import { runImmediateTransaction } from "../db/connection.ts";
import { badRequest, notFound, stateConflict } from "../domain/errors.ts";
import { assertValidOpaqueId, assertValidTitle, createOpaqueId } from "../domain/ids.ts";
import { createManuscriptRepository, type SnippetRow, type WritingSessionRow } from "../repositories/manuscript-repository.ts";

export interface WritingSessionDto {
  id: string;
  projectId: string;
  sessionDate: string;
  wordsAdded: number;
  wordsDeleted: number;
  durationSeconds: number;
  updatedAt: string;
}

export interface WritingSessionsSummaryDto {
  sessions: WritingSessionDto[];
  todayWords: number;
  totalSessionWords: number;
  currentStreak: number;
  longestStreak: number;
}

interface NotebookInput {
  category?: unknown;
  source?: unknown;
  pinned?: unknown;
}

function notebookFields({category, source, pinned}: NotebookInput) {
  if (category !== undefined && category !== "note" && category !== "idea" && category !== "research" && category !== "cut")
    throw badRequest("Unknown note category.");
  if (source !== undefined && (typeof source !== "string" || source.length > 2048 || /[\x00-\x1f]/.test(source)))
    throw badRequest("Enter a source of up to 2048 characters on one line.");
  if (pinned !== undefined && typeof pinned !== "boolean") throw badRequest("Invalid pin setting.");
  return {
    ...(category !== undefined ? { category: category as SnippetRow["category"] } : {}),
    ...(source !== undefined ? { source } : {}),
    ...(pinned !== undefined ? { pinned: Number(pinned) } : {}),
  };
}

export interface SnippetDto {
  category: SnippetRow["category"];
  source: string;
  pinned: boolean;
  id: string;
  projectId: string;
  title: string;
  contentMd: string;
  tags: string[];
  createdAt: string;
  updatedAt: string;
}

export interface HeatmapChapterDto {
  chapterId: string;
  bookTitle: string;
  chapterTitle: string;
  sceneCount: number;
  wordCount: number;
}

export interface HeatmapEntityDto {
  entityId: string;
  authorLabel: string;
  kind: string;
  totalAppearances: number;
}

export interface HeatmapCellDto {
  entityId: string;
  chapterId: string;
  attachedScenes: number;
  mentionedScenes: number;
  povScenes: number;
  totalScenes: number;
}

export interface PovBreakdownDto {
  entityId: string | null;
  label: string;
  sceneCount: number;
  wordCount: number;
}

export interface ProjectAnalyticsDto {
  totalWords: number;
  totalScenes: number;
  unassignedWorldScenes: number;
  chapters: HeatmapChapterDto[];
  entities: HeatmapEntityDto[];
  cells: HeatmapCellDto[];
  povBreakdown: PovBreakdownDto[];
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function assertSessionDate(value: unknown): string {
  if (value === undefined) {
    return new Date().toISOString().slice(0, 10);
  }
  if (typeof value !== "string" || !DATE_RE.test(value)) {
    throw badRequest("sessionDate must be YYYY-MM-DD.", { field: "sessionDate" });
  }
  const [y, m, d] = value.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (
    Number.isNaN(dt.getTime()) ||
    dt.getUTCFullYear() !== y ||
    dt.getUTCMonth() !== m - 1 ||
    dt.getUTCDate() !== d
  ) {
    throw badRequest("sessionDate must be a valid YYYY-MM-DD calendar date.", { field: "sessionDate" });
  }
  return value;
}

function assertNonNegativeInt(value: unknown, field: string, max = 1_000_000): number {
  if (value === undefined) return 0;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > max) {
    throw badRequest(`${field} must be an integer between 0 and ${max}.`, { field });
  }
  return value;
}

function assertOptionalMarkdown(value: unknown): string {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string") {
    throw badRequest("contentMd must be a string.", { field: "contentMd" });
  }
  if (value.includes("\0")) {
    throw badRequest("contentMd cannot contain NUL bytes.", { field: "contentMd" });
  }
  if (value.length > 50_000) {
    throw badRequest("contentMd exceeds 50000 characters.", { field: "contentMd" });
  }
  return value;
}

function normalizeTags(value: unknown): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) {
    throw badRequest("tags must be an array of strings.", { field: "tags" });
  }
  const unique = new Set<string>();
  for (const item of value) {
    if (typeof item !== "string") {
      throw badRequest("Each tag must be a string.", { field: "tags" });
    }
    const clean = item.trim();
    if (clean.length > 0 && clean.length <= 40) {
      unique.add(clean);
    }
    if (unique.size >= 20) break;
  }
  return [...unique];
}

function toWritingSessionDto(row: WritingSessionRow): WritingSessionDto {
  return {
    id: row.id,
    projectId: row.projectId,
    sessionDate: row.sessionDate,
    wordsAdded: row.wordsAdded,
    wordsDeleted: row.wordsDeleted,
    durationSeconds: row.durationSeconds,
    updatedAt: row.updatedAt,
  };
}

function toSnippetDto(row: SnippetRow): SnippetDto {
  let tags: string[] = [];
  try {
    const parsed = JSON.parse(row.tagsJson);
    if (Array.isArray(parsed)) {
      tags = parsed.filter((item): item is string => typeof item === "string");
    }
  } catch {
    tags = [];
  }
  return {
    id: row.id,
    projectId: row.projectId,
    category: row.category,
    source: row.source,
    pinned: Boolean(row.pinned),
    title: row.title,
    contentMd: row.contentMd,
    tags,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function computeStreaks(sessions: WritingSessionDto[], today: string): { current: number; longest: number } {
  const activeDates = sessions
    .filter((s) => s.wordsAdded > 0)
    .map((s) => s.sessionDate)
    .sort();
  if (activeDates.length === 0) return { current: 0, longest: 0 };

  const uniqueDates = [...new Set(activeDates)];
  const toDays = (iso: string) => Math.floor(Date.parse(`${iso}T00:00:00Z`) / 86_400_000);
  let longest = 1;
  let run = 1;
  for (let i = 1; i < uniqueDates.length; i++) {
    if (toDays(uniqueDates[i]) - toDays(uniqueDates[i - 1]) === 1) {
      run += 1;
      if (run > longest) longest = run;
    } else {
      run = 1;
    }
  }

  const lastDate = uniqueDates[uniqueDates.length - 1];
  const gapFromToday = toDays(today) - toDays(lastDate);
  if (gapFromToday > 1) return { current: 0, longest };

  let current = 1;
  for (let i = uniqueDates.length - 1; i > 0; i--) {
    if (toDays(uniqueDates[i]) - toDays(uniqueDates[i - 1]) === 1) {
      current += 1;
    } else {
      break;
    }
  }
  return { current, longest };
}

function escapeRegex(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function createInsightsService(sqlite: Database.Database) {
  const repo = createManuscriptRepository(sqlite);

  function requireProject(projectIdInput: unknown): string {
    const projectId = assertValidOpaqueId(projectIdInput, "projectId");
    const project = repo.getActiveProject(projectId);
    if (!project) {
      throw notFound("Project was not found.", { projectId });
    }
    return project.id;
  }

  return {
    listWritingSessions(projectIdInput: unknown): WritingSessionsSummaryDto {
      const projectId = requireProject(projectIdInput);
      const sessions = repo.listWritingSessions(projectId).map(toWritingSessionDto);
      const today = new Date().toISOString().slice(0, 10);
      const todayRow = sessions.find((s) => s.sessionDate === today);
      const streaks = computeStreaks(sessions, today);
      return {
        sessions,
        todayWords: todayRow?.wordsAdded ?? 0,
        totalSessionWords: sessions.reduce((acc, s) => acc + s.wordsAdded, 0),
        currentStreak: streaks.current,
        longestStreak: streaks.longest,
      };
    },

    logWritingSession(input: {
      projectId: unknown;
      sessionDate?: unknown;
      wordsAdded?: unknown;
      wordsDeleted?: unknown;
      durationSeconds?: unknown;
    }): WritingSessionDto {
      const projectId = requireProject(input.projectId);
      const sessionDate = assertSessionDate(input.sessionDate);
      const wordsAdded = assertNonNegativeInt(input.wordsAdded, "wordsAdded");
      const wordsDeleted = assertNonNegativeInt(input.wordsDeleted, "wordsDeleted");
      const durationSeconds = assertNonNegativeInt(input.durationSeconds, "durationSeconds", 86_400);
      if (wordsAdded === 0 && wordsDeleted === 0 && durationSeconds === 0) {
        throw badRequest("At least one positive metric is required to log a writing session.");
      }
      return runImmediateTransaction(sqlite, () => {
        requireProject(projectId);
        const now = new Date().toISOString();
        const row = repo.upsertWritingSession({
          id: createOpaqueId("ws"),
          projectId,
          sessionDate,
          wordsAdded,
          wordsDeleted,
          durationSeconds,
          now,
        });
        return toWritingSessionDto(row);
      });
    },

    listSnippets(projectIdInput: unknown): SnippetDto[] {
      const projectId = requireProject(projectIdInput);
      return repo.listSnippets(projectId).map(toSnippetDto);
    },

    createSnippet(input: NotebookInput & {
      projectId: unknown;
      title: unknown;
      contentMd?: unknown;
      tags?: unknown;
    }): SnippetDto {
      const projectId = requireProject(input.projectId);
      const title = assertValidTitle(input.title, "title", 200);
      const contentMd = assertOptionalMarkdown(input.contentMd);
      const tags = normalizeTags(input.tags);
      return runImmediateTransaction(sqlite, () => {
        requireProject(projectId);
        const now = new Date().toISOString();
        const row = repo.insertSnippet({
          id: createOpaqueId("sn"),
          category: "note", source: "", pinned: 0,
          ...notebookFields(input),
          projectId,
          title,
          contentMd,
          tagsJson: JSON.stringify(tags),
          now,
        });
        return toSnippetDto(row);
      });
    },

    updateSnippet(input: NotebookInput & {
      expectedUpdatedAt?: unknown;
      projectId: unknown;
      snippetId: unknown;
      title?: unknown;
      contentMd?: unknown;
      tags?: unknown;
    }): SnippetDto {
      const projectId = requireProject(input.projectId);
      const snippetId = assertValidOpaqueId(input.snippetId, "snippetId");
      const title = input.title !== undefined ? assertValidTitle(input.title, "title", 200) : undefined;
      const contentMd = input.contentMd !== undefined ? assertOptionalMarkdown(input.contentMd) : undefined;
      const tags = input.tags !== undefined ? normalizeTags(input.tags) : undefined;
      const fields = notebookFields(input);
      if (title === undefined && contentMd === undefined && tags === undefined && !Object.keys(fields).length) {
        throw badRequest("At least one snippet field is required.");
      }
      return runImmediateTransaction(sqlite, () => {
        requireProject(projectId);
        const current = repo.getSnippet(projectId, snippetId);
        if (!current) throw notFound("Note was not found.");
        if (input.expectedUpdatedAt !== undefined && input.expectedUpdatedAt !== current.updatedAt)
          throw stateConflict("This note changed elsewhere. Save a copy to keep your edits.");
        const updated = repo.updateSnippet(projectId, snippetId, {
          ...fields,
          ...(title !== undefined ? { title } : {}),
          ...(contentMd !== undefined ? { contentMd } : {}),
          ...(tags !== undefined ? { tagsJson: JSON.stringify(tags) } : {}),
          updatedAt: new Date(Math.max(Date.now(), Date.parse(current.updatedAt) + 1)).toISOString(),
        });
        if (!updated) {
          throw notFound("Snippet was not found.", { snippetId });
        }
        return toSnippetDto(updated);
      });
    },

    deleteSnippet(projectIdInput: unknown, snippetIdInput: unknown, expectedUpdatedAt?: unknown): { deleted: boolean; snippetId: string } {
      const projectId = requireProject(projectIdInput);
      const snippetId = assertValidOpaqueId(snippetIdInput, "snippetId");
      return runImmediateTransaction(sqlite, () => {
        requireProject(projectId);
        if (expectedUpdatedAt !== undefined && repo.getSnippet(projectId, snippetId)?.updatedAt !== expectedUpdatedAt)
          throw stateConflict("This note changed elsewhere. Reopen the notebook before deleting.");
        const deleted = repo.deleteSnippet(projectId, snippetId);
        if (!deleted) {
          throw notFound("Snippet was not found.", { snippetId });
        }
        return { deleted: true, snippetId };
      });
    },

    getProjectAnalytics(projectIdInput: unknown): ProjectAnalyticsDto {
      const projectId = assertValidOpaqueId(projectIdInput, "projectId");
      return sqlite.transaction(() => {
        requireProject(projectId);

        const chapterRows = sqlite
          .prepare(
            `SELECT c.id AS chapterId, c.title AS chapterTitle, b.title AS bookTitle
             FROM chapters c
             JOIN books b ON b.id = c.book_id AND b.project_id = c.project_id
             WHERE c.project_id = ? AND c.deleted_at IS NULL AND b.deleted_at IS NULL
             ORDER BY b.order_index, b.id, c.order_index, c.id`,
          )
          .all(projectId) as Array<{ chapterId: string; chapterTitle: string; bookTitle: string }>;

        const sceneRows = sqlite
          .prepare(
            `SELECT s.id AS sceneId, s.chapter_id AS chapterId, s.pov_entity_id AS povEntityId,
                    s.world_entry_id AS worldEntryId, s.world_exit_id AS worldExitId,
                    COALESCE(r.word_count, 0) AS wordCount,
                    COALESCE(r.prose_text, '') AS proseText
             FROM scenes s
             JOIN chapters c ON c.id = s.chapter_id AND c.project_id = s.project_id
             JOIN books b ON b.id = c.book_id AND b.project_id = c.project_id
             LEFT JOIN scene_revisions r ON r.id = s.current_revision_id AND r.project_id = s.project_id
             WHERE s.project_id = ? AND s.deleted_at IS NULL AND c.deleted_at IS NULL AND b.deleted_at IS NULL`,
          )
          .all(projectId) as Array<{
            sceneId: string;
            chapterId: string;
            povEntityId: string | null;
            worldEntryId: string | null;
            worldExitId: string | null;
            wordCount: number;
            proseText: string;
          }>;

        const entityRows = sqlite
          .prepare(
            `SELECT id AS entityId, author_label AS authorLabel, kind
             FROM entities
             WHERE project_id = ? AND deleted_at IS NULL
             ORDER BY author_label COLLATE NOCASE, id`,
          )
          .all(projectId) as Array<{ entityId: string; authorLabel: string; kind: string }>;

        const aliasRows = sqlite
          .prepare(`SELECT entity_id AS entityId, alias FROM entity_aliases WHERE project_id = ?`)
          .all(projectId) as Array<{ entityId: string; alias: string }>;

        const attachmentRows = sqlite
          .prepare(`SELECT scene_id AS sceneId, entity_id AS entityId FROM scene_entities WHERE project_id = ?`)
          .all(projectId) as Array<{ sceneId: string; entityId: string }>;

        const aliasesByEntity = new Map<string, string[]>();
        for (const row of aliasRows) {
          const list = aliasesByEntity.get(row.entityId) ?? [];
          list.push(row.alias);
          aliasesByEntity.set(row.entityId, list);
        }

        const entityMatchers = entityRows.map((ent) => {
          const terms = [ent.authorLabel, ...(aliasesByEntity.get(ent.entityId) ?? [])]
            .map((t) => t.trim())
            .filter((t) => t.length >= 2);
          const regex =
            terms.length > 0
              ? new RegExp(`(?<![\\p{L}\\p{N}])(?:${terms.map(escapeRegex).join("|")})(?![\\p{L}\\p{N}])`, "iu")
              : null;
          return { ...ent, regex };
        });

        const attachmentsByScene = new Map<string, Set<string>>();
        for (const row of attachmentRows) {
          const set = attachmentsByScene.get(row.sceneId) ?? new Set<string>();
          set.add(row.entityId);
          attachmentsByScene.set(row.sceneId, set);
        }

        const chapterStats = new Map<string, { sceneCount: number; wordCount: number }>();
        const povMap = new Map<string, { entityId: string | null; label: string; sceneCount: number; wordCount: number }>();
        const entityLabels = new Map(entityRows.map((e) => [e.entityId, e.authorLabel]));
        const cellMap = new Map<string, HeatmapCellDto>();
        const entityTotals = new Map<string, number>();

        let totalWords = 0;
        let unassignedWorldScenes = 0;

        for (const scene of sceneRows) {
          totalWords += scene.wordCount;
          if (!scene.worldEntryId || !scene.worldExitId) {
            unassignedWorldScenes += 1;
          }
          const cStat = chapterStats.get(scene.chapterId) ?? { sceneCount: 0, wordCount: 0 };
          cStat.sceneCount += 1;
          cStat.wordCount += scene.wordCount;
          chapterStats.set(scene.chapterId, cStat);

          const povKey = scene.povEntityId ?? "__unassigned__";
          const povStat = povMap.get(povKey) ?? {
            entityId: scene.povEntityId,
            label: scene.povEntityId ? (entityLabels.get(scene.povEntityId) ?? "Unknown POV") : "Unassigned POV",
            sceneCount: 0,
            wordCount: 0,
          };
          povStat.sceneCount += 1;
          povStat.wordCount += scene.wordCount;
          povMap.set(povKey, povStat);

          const attached = attachmentsByScene.get(scene.sceneId);
          for (const ent of entityMatchers) {
            const isAttached = Boolean(attached?.has(ent.entityId));
            const isPov = scene.povEntityId === ent.entityId;
            const isMentioned = ent.regex ? ent.regex.test(scene.proseText) : false;
            if (!isAttached && !isPov && !isMentioned) continue;

            const cellKey = `${ent.entityId}::${scene.chapterId}`;
            const cell = cellMap.get(cellKey) ?? {
              entityId: ent.entityId,
              chapterId: scene.chapterId,
              attachedScenes: 0,
              mentionedScenes: 0,
              povScenes: 0,
              totalScenes: 0,
            };
            if (isAttached) cell.attachedScenes += 1;
            if (isMentioned) cell.mentionedScenes += 1;
            if (isPov) cell.povScenes += 1;
            cell.totalScenes += 1;
            cellMap.set(cellKey, cell);

            entityTotals.set(ent.entityId, (entityTotals.get(ent.entityId) ?? 0) + 1);
          }
        }

        return {
          totalWords,
          totalScenes: sceneRows.length,
          unassignedWorldScenes,
          chapters: chapterRows.map((ch) => ({
            chapterId: ch.chapterId,
            bookTitle: ch.bookTitle,
            chapterTitle: ch.chapterTitle,
            sceneCount: chapterStats.get(ch.chapterId)?.sceneCount ?? 0,
            wordCount: chapterStats.get(ch.chapterId)?.wordCount ?? 0,
          })),
          entities: entityRows.map((ent) => ({
            entityId: ent.entityId,
            authorLabel: ent.authorLabel,
            kind: ent.kind,
            totalAppearances: entityTotals.get(ent.entityId) ?? 0,
          })),
          cells: [...cellMap.values()],
          povBreakdown: [...povMap.values()].sort((a, b) => b.wordCount - a.wordCount || a.label.localeCompare(b.label)),
        };
      })();
    },
  };
}
