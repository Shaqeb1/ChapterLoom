import type Database from "better-sqlite3";
import type { PassageAudience, PassageKind } from "../domain/passage-retrieval.ts";

export interface PassageRow {
  id: string;
  projectId: string;
  sourceRevisionId: string;
  kind: PassageKind;
  audience: PassageAudience;
  povEntityId: string | null;
  revealBoundaryId: string;
  coversThroughBoundaryId: string;
  worldThroughId: string | null;
  approval: "pending" | "approved" | "rejected";
  freshness: "valid" | "stale";
  sourceSceneId: string;
  sourceExitId: string | null;
  sourceWorldExitId: string | null;
  sourceIsCurrent: number;
}

export interface PassageText { id: string; text: string }

export interface PassageSourceRow {
  passageId: string;
  sceneId: string;
  sceneRevisionId: string;
  currentRevisionId: string | null;
  active: number;
}

const sourceColumns = `r.scene_id AS sourceSceneId, a.id AS sourceExitId, s.world_exit_id AS sourceWorldExitId,
  (s.current_revision_id IS r.id AND s.deleted_at IS NULL AND c.deleted_at IS NULL AND b.deleted_at IS NULL) AS sourceIsCurrent`;
const sourceJoins = `JOIN scenes AS s ON s.id = r.scene_id AND s.project_id = r.project_id
  JOIN chapters AS c ON c.id = s.chapter_id AND c.project_id = r.project_id
  JOIN books AS b ON b.id = c.book_id AND b.project_id = r.project_id
  LEFT JOIN scene_boundaries AS a ON a.scene_id = s.id AND a.project_id = s.project_id AND a.kind = 'exit'`;
const passageColumns = `p.id, p.project_id AS projectId, p.source_revision_id AS sourceRevisionId,
  p.kind, p.audience, p.pov_entity_id AS povEntityId, p.reveal_boundary_id AS revealBoundaryId,
  p.covers_through_boundary_id AS coversThroughBoundaryId, p.world_through_id AS worldThroughId,
  p.approval, p.freshness, ${sourceColumns}`;
const passageJoins = `FROM context_passages AS p
  JOIN scene_revisions AS r ON r.id = p.source_revision_id AND r.project_id = p.project_id
  ${sourceJoins}`;

export function createPassageRepository(sqlite: Database.Database, projectId: string) {
  return {
    source(revisionId: string) {
      return sqlite.prepare<[string], Pick<PassageRow, "projectId" | "sourceSceneId" | "sourceExitId" | "sourceWorldExitId" | "sourceIsCurrent"> & { prose: string }>(`
        SELECT r.project_id AS projectId, r.prose_text AS prose, ${sourceColumns}
        FROM scene_revisions AS r ${sourceJoins} WHERE r.id = ?
      `).get(revisionId);
    },
    get(id: string) {
      return sqlite.prepare<[string], PassageRow & { text: string }>(`
        SELECT ${passageColumns}, p.text ${passageJoins} WHERE p.id = ?
      `).get(id);
    },
    listAuthorPassages() {
      return sqlite.prepare<[string], PassageRow & { text: string }>(`
        SELECT ${passageColumns}, p.text ${passageJoins} WHERE p.project_id = ? ORDER BY p.created_at DESC, p.id
      `).all(projectId);
    },
    listApprovedSources(): PassageRow[] {
      return sqlite.prepare<[string], PassageRow>(`
        SELECT ${passageColumns} ${passageJoins}
        WHERE p.project_id = ? AND p.approval = 'approved' AND p.freshness = 'valid'
          AND s.current_revision_id = r.id AND s.deleted_at IS NULL AND c.deleted_at IS NULL AND b.deleted_at IS NULL
          AND NOT EXISTS (
            SELECT 1 FROM passage_sources AS ps
            JOIN scenes AS ps_s ON ps_s.id = ps.scene_id AND ps_s.project_id = ps.project_id
            JOIN chapters AS ps_c ON ps_c.id = ps_s.chapter_id AND ps_c.project_id = ps.project_id
            JOIN books AS ps_b ON ps_b.id = ps_c.book_id AND ps_b.project_id = ps.project_id
            WHERE ps.project_id = p.project_id AND ps.passage_id = p.id
              AND (ps_s.current_revision_id IS NOT ps.scene_revision_id
                OR ps_s.deleted_at IS NOT NULL OR ps_c.deleted_at IS NOT NULL OR ps_b.deleted_at IS NOT NULL)
          )
      `).all(projectId);
    },
    sources(): Map<string, PassageSourceRow[]> {
      const rows = sqlite.prepare<[string], PassageSourceRow>(`
        SELECT ps.passage_id AS passageId, ps.scene_id AS sceneId, ps.scene_revision_id AS sceneRevisionId,
               s.current_revision_id AS currentRevisionId,
               (s.deleted_at IS NULL AND c.deleted_at IS NULL AND b.deleted_at IS NULL) AS active
        FROM passage_sources AS ps
        JOIN scenes AS s ON s.id = ps.scene_id AND s.project_id = ps.project_id
        JOIN chapters AS c ON c.id = s.chapter_id AND c.project_id = ps.project_id
        JOIN books AS b ON b.id = c.book_id AND b.project_id = ps.project_id
        WHERE ps.project_id = ?
        ORDER BY ps.passage_id, ps.scene_id
      `).all(projectId);
      const grouped = new Map<string, PassageSourceRow[]>();
      for (const row of rows) {
        const current = grouped.get(row.passageId) ?? [];
        current.push(row);
        grouped.set(row.passageId, current);
      }
      return grouped;
    },
    sourcesForPassage(passageId: string): PassageSourceRow[] {
      return sqlite.prepare<[string, string], PassageSourceRow>(`
        SELECT ps.passage_id AS passageId, ps.scene_id AS sceneId, ps.scene_revision_id AS sceneRevisionId,
               s.current_revision_id AS currentRevisionId,
               (s.deleted_at IS NULL AND c.deleted_at IS NULL AND b.deleted_at IS NULL) AS active
        FROM passage_sources AS ps
        JOIN scenes AS s ON s.id = ps.scene_id AND s.project_id = ps.project_id
        JOIN chapters AS c ON c.id = s.chapter_id AND c.project_id = ps.project_id
        JOIN books AS b ON b.id = c.book_id AND b.project_id = ps.project_id
        WHERE ps.project_id = ? AND ps.passage_id = ?
        ORDER BY ps.scene_id
      `).all(projectId, passageId);
    },
    dependencies(): Map<string, string[]> {
      const edges = sqlite.prepare<[string], { passageId: string; versionId: string }>(`
        SELECT passage_id AS passageId, canon_version_id AS versionId FROM passage_dependencies
        WHERE project_id = ? ORDER BY passage_id, canon_version_id
      `).all(projectId);
      const grouped = new Map<string, string[]>();
      for (const { passageId, versionId } of edges) {
        const current = grouped.get(passageId) ?? [];
        current.push(versionId);
        grouped.set(passageId, current);
      }
      return grouped;
    },
    insertDraft(passage: Omit<PassageRow, "approval" | "freshness" | "sourceSceneId" | "sourceExitId" | "sourceWorldExitId" | "sourceIsCurrent"> & { text: string }, dependencies: string[]) {
      sqlite.prepare(`INSERT INTO context_passages (
        id, project_id, source_revision_id, text, kind, audience, pov_entity_id,
        reveal_boundary_id, covers_through_boundary_id, world_through_id
      ) VALUES (@id, @projectId, @sourceRevisionId, @text, @kind, @audience, @povEntityId,
        @revealBoundaryId, @coversThroughBoundaryId, @worldThroughId)`).run(passage);
      const insert = sqlite.prepare("INSERT INTO passage_dependencies (project_id, passage_id, canon_version_id) VALUES (?, ?, ?)");
      for (const versionId of dependencies) insert.run(projectId, passage.id, versionId);
    },
    setApproval(id: string, approval: "approved" | "rejected") {
      sqlite.prepare("UPDATE context_passages SET approval = ? WHERE project_id = ? AND id = ?").run(approval, projectId, id);
    },
    retire(id: string) {
      sqlite.prepare("UPDATE context_passages SET freshness = 'stale' WHERE project_id = ? AND id = ?").run(projectId, id);
    },
    hasIndexedMatch(match: string, eligibleIds: string[]) {
      // A Boolean match only. Persistent FTS statistics never determine which results are ranked.
      return Boolean(sqlite.prepare(`SELECT 1 FROM context_passages_fts
        WHERE context_passages_fts MATCH ? AND passage_id IN (SELECT value FROM json_each(?)) LIMIT 1
      `).get(match, JSON.stringify(eligibleIds)));
    },
    eligibleText(eligibleIds: string[]): PassageText[] {
      return sqlite.prepare<[string, string], PassageText>(`
        SELECT id, text FROM context_passages WHERE project_id = ? AND id IN (SELECT value FROM json_each(?))
        ORDER BY id
      `).all(projectId, JSON.stringify(eligibleIds));
    },
  };
}
