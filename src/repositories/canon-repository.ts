import type Database from "better-sqlite3";
import type { CanonEvidenceInput, CanonFact, CanonParticipant } from "../domain/canon-command.ts";

export interface CanonHead {
  logicalId: string;
  versionId: string;
  versionNo: number;
  lifecycle: "active" | "retracted";
  freshness: "valid" | "stale";
}

type StoredFact = Omit<CanonFact, "targetVersion" | "value" | "evidence" | "dependencies" | "participants">;

export interface CanonVersion extends StoredFact {
  projectId: string;
  targetVersionId: string | null;
  valueJson: string;
  lifecycle: CanonHead["lifecycle"] | null;
  freshness: CanonHead["freshness"] | null;
}

export interface CanonHeadVersion extends CanonVersion {
  id: string;
  logicalId: string;
  versionNo: number;
  lifecycle: CanonHead["lifecycle"];
  freshness: CanonHead["freshness"];
}

const versionColumns = `v.project_id AS projectId, v.kind, v.predicate, v.subject_entity_id AS subjectEntityId,
  v.object_entity_id AS objectEntityId, v.target_version_id AS targetVersionId, v.value_json AS valueJson,
  v.temporal_mode AS temporalMode, v.world_from_id AS worldFromId, v.world_to_id AS worldToId,
  v.reveal_boundary_id AS revealBoundaryId, v.hide_boundary_id AS hideBoundaryId,
  v.audience, v.source_revision_id AS sourceRevisionId, h.lifecycle, h.freshness`;

export function createCanonRepository(sqlite: Database.Database, projectId: string) {
  const versionById = sqlite.prepare<[string], CanonVersion>(`
    SELECT ${versionColumns}
    FROM canon_versions AS v
    LEFT JOIN canon_heads AS h ON h.project_id = v.project_id AND h.logical_id = v.logical_id AND h.version_id = v.id
    WHERE v.id = ?
  `);
  const revisionById = sqlite.prepare<[string], {
    projectId: string; currentRevisionId: string | null; contentHash: string; proseText: string; active: number;
  }>(`
    SELECT r.project_id AS projectId, s.current_revision_id AS currentRevisionId,
           r.content_hash AS contentHash, r.prose_text AS proseText,
           (s.deleted_at IS NULL AND c.deleted_at IS NULL AND b.deleted_at IS NULL) AS active
    FROM scene_revisions AS r
    JOIN scenes AS s ON s.id = r.scene_id AND s.project_id = r.project_id
    JOIN chapters AS c ON c.id = s.chapter_id AND c.project_id = s.project_id
    JOIN books AS b ON b.id = c.book_id AND b.project_id = c.project_id
    WHERE r.id = ?
  `);
  const boundaryById = sqlite.prepare<[string], {
    projectId: string; seriesOrder: number | null; edge: 0 | 1;
  }>(`
    SELECT a.project_id AS projectId, CASE WHEN a.kind = 'project_start' THEN 0
             WHEN s.deleted_at IS NULL AND c.deleted_at IS NULL AND b.deleted_at IS NULL THEN s.series_order END AS seriesOrder,
           CASE WHEN a.kind = 'exit' THEN 1 ELSE 0 END AS edge
    FROM scene_boundaries AS a
    LEFT JOIN scenes AS s ON s.id = a.scene_id AND s.project_id = a.project_id
    LEFT JOIN chapters AS c ON c.id = s.chapter_id AND c.project_id = s.project_id
    LEFT JOIN books AS b ON b.id = c.book_id AND b.project_id = c.project_id
    WHERE a.id = ?
  `);
  const dependenciesByVersion = sqlite.prepare<[string, string]>(`
    SELECT depends_on_version_id FROM canon_dependencies WHERE project_id = ? AND version_id = ? ORDER BY depends_on_version_id
  `).pluck();

  return {
    getVersion(id: string) { return versionById.get(id); },
    getRevision(id: string) { return revisionById.get(id); },
    getBoundary(id: string) { return boundaryById.get(id); },

    listActiveEntityIds(): string[] {
      return sqlite.prepare("SELECT id FROM entities WHERE project_id = ? AND deleted_at IS NULL").pluck().all(projectId) as string[];
    },

    listHeadVersions(): CanonHeadVersion[] {
      return sqlite.prepare<[string], CanonHeadVersion>(`
        SELECT v.id, v.logical_id AS logicalId, v.version_no AS versionNo, ${versionColumns}
        FROM canon_heads AS h
        JOIN canon_versions AS v ON v.id = h.version_id AND v.project_id = h.project_id AND v.logical_id = h.logical_id
        WHERE h.project_id = ? ORDER BY v.id
      `).all(projectId);
    },

    listHeadDependencies(): Array<{ versionId: string; dependencyId: string }> {
      return sqlite.prepare<[string], { versionId: string; dependencyId: string }>(`
        SELECT d.version_id AS versionId, d.depends_on_version_id AS dependencyId
        FROM canon_dependencies AS d
        JOIN canon_heads AS h ON h.project_id = d.project_id AND h.version_id = d.version_id
        WHERE d.project_id = ?
      `).all(projectId);
    },

    listHeadEvidence(): Array<CanonEvidenceInput & { versionId: string; sceneId: string; current: number }> {
      type Row = CanonEvidenceInput & { versionId: string; sceneId: string; current: number };
      return sqlite.prepare<[string], Row>(`
        SELECT e.canon_version_id AS versionId, e.source_revision_id AS sourceRevisionId,
               r.content_hash AS contentHash, r.scene_id AS sceneId,
               (s.current_revision_id IS r.id AND s.deleted_at IS NULL AND c.deleted_at IS NULL AND b.deleted_at IS NULL) AS current,
               e.start_utf16 AS startUtf16, e.end_utf16 AS endUtf16, e.quote
        FROM canon_evidence AS e
        JOIN canon_heads AS h ON h.project_id = e.project_id AND h.version_id = e.canon_version_id
        JOIN scene_revisions AS r ON r.id = e.source_revision_id AND r.project_id = e.project_id
        JOIN scenes AS s ON s.id = r.scene_id AND s.project_id = r.project_id
        JOIN chapters AS c ON c.id = s.chapter_id AND c.project_id = s.project_id
        JOIN books AS b ON b.id = c.book_id AND b.project_id = c.project_id
        WHERE e.project_id = ? ORDER BY e.canon_version_id, e.id
      `).all(projectId);
    },

    listHeadParticipants(): Array<CanonParticipant & { versionId: string }> {
      return sqlite.prepare<[string], CanonParticipant & { versionId: string }>(`
        SELECT p.event_version_id AS versionId, p.entity_id AS entityId, p.role
        FROM event_participants AS p
        JOIN canon_heads AS h ON h.project_id = p.project_id AND h.version_id = p.event_version_id
        WHERE p.project_id = ? ORDER BY p.event_version_id, p.entity_id, p.role
      `).all(projectId);
    },

    getWorldOrdinals(): Map<string, number> {
      const rows = sqlite.prepare<[string], { id: string; ordinal: number }>(
        "SELECT id, ordinal FROM world_time_points WHERE project_id = ?",
      ).all(projectId);
      return new Map(rows.map(({ id, ordinal }) => [id, ordinal]));
    },

    getWorldPointOwner(id: string) {
      return sqlite.prepare<[string], { projectId: string }>(
        "SELECT project_id AS projectId FROM world_time_points WHERE id = ?",
      ).get(id);
    },

    getHead(logicalId: string): CanonHead | undefined {
      return sqlite.prepare<[string, string], CanonHead>(`
        SELECT h.logical_id AS logicalId, h.version_id AS versionId, v.version_no AS versionNo, h.lifecycle, h.freshness
        FROM canon_heads AS h
        JOIN canon_versions AS v ON v.id = h.version_id AND v.project_id = h.project_id AND v.logical_id = h.logical_id
        WHERE h.project_id = ? AND h.logical_id = ?
      `).get(projectId, logicalId);
    },

    logicalIdExistsElsewhere(logicalId: string): boolean {
      return Boolean(sqlite.prepare("SELECT 1 FROM canon_heads WHERE logical_id = ? AND project_id <> ? LIMIT 1")
        .get(logicalId, projectId));
    },

    listDependencies(versionId: string): string[] {
      return dependenciesByVersion.all(projectId, versionId) as string[];
    },

    listEvidence(versionId: string): CanonEvidenceInput[] {
      return sqlite.prepare<[string, string], CanonEvidenceInput>(`
        SELECT e.source_revision_id AS sourceRevisionId, r.content_hash AS contentHash,
               e.start_utf16 AS startUtf16, e.end_utf16 AS endUtf16, e.quote
        FROM canon_evidence AS e
        JOIN scene_revisions AS r ON r.id = e.source_revision_id AND r.project_id = e.project_id
        WHERE e.project_id = ? AND e.canon_version_id = ? ORDER BY e.id
      `).all(projectId, versionId);
    },

    listParticipants(versionId: string): CanonParticipant[] {
      return sqlite.prepare<[string, string], CanonParticipant>(`
        SELECT entity_id AS entityId, role FROM event_participants
        WHERE project_id = ? AND event_version_id = ? ORDER BY entity_id, role
      `).all(projectId, versionId);
    },

    latestVersionNo(logicalId: string): number {
      return sqlite.prepare("SELECT COALESCE(MAX(version_no), 0) FROM canon_versions WHERE project_id = ? AND logical_id = ?")
        .pluck().get(projectId, logicalId) as number;
    },

    latestCommitRevision(): number {
      return sqlite.prepare("SELECT COALESCE(MAX(revision), 0) FROM canon_commits WHERE project_id = ?")
        .pluck().get(projectId) as number;
    },

    hasCommitKey(idempotencyKey: string): boolean {
      return Boolean(sqlite.prepare("SELECT 1 FROM canon_commits WHERE project_id = ? AND idempotency_key = ?")
        .get(projectId, idempotencyKey));
    },

    insertCommit(id: string, revision: number, action: string, message: string, idempotencyKey: string) {
      sqlite.prepare(`
        INSERT INTO canon_commits (id, project_id, revision, action, message, idempotency_key) VALUES (?, ?, ?, ?, ?, ?)
      `).run(id, projectId, revision, action, message, idempotencyKey);
    },

    insertVersion(head: CanonHead, fact: CanonFact, targetVersionId: string | null, commitId: string) {
      sqlite.prepare(`
        INSERT INTO canon_versions (
          id, project_id, logical_id, version_no, kind, subject_entity_id, predicate, object_entity_id,
          target_version_id, value_json, temporal_mode, world_from_id, world_to_id, reveal_boundary_id,
          hide_boundary_id, audience, source_revision_id, commit_id
        ) VALUES (
          @versionId, @projectId, @logicalId, @versionNo, @kind, @subjectEntityId, @predicate, @objectEntityId,
          @targetVersionId, @valueJson, @temporalMode, @worldFromId, @worldToId, @revealBoundaryId,
          @hideBoundaryId, @audience, @sourceRevisionId, @commitId
        )
      `).run({ ...head, ...fact, projectId, targetVersionId, valueJson: JSON.stringify(fact.value), commitId });
    },

    writeHead(head: CanonHead, commitId: string) {
      sqlite.prepare(`
        INSERT INTO canon_heads (project_id, logical_id, version_id, lifecycle, freshness, updated_commit_id)
        VALUES (@projectId, @logicalId, @versionId, @lifecycle, @freshness, @commitId)
        ON CONFLICT (project_id, logical_id) DO UPDATE SET version_id = excluded.version_id,
          lifecycle = excluded.lifecycle, freshness = excluded.freshness, updated_commit_id = excluded.updated_commit_id
      `).run({ ...head, projectId, commitId });
    },

    insertEvidence(id: string, versionId: string, evidence: CanonEvidenceInput) {
      sqlite.prepare(`
        INSERT INTO canon_evidence (id, project_id, canon_version_id, source_revision_id, start_utf16, end_utf16, quote)
        VALUES (@id, @projectId, @versionId, @sourceRevisionId, @startUtf16, @endUtf16, @quote)
      `).run({ ...evidence, id, projectId, versionId });
    },

    insertDependency(versionId: string, dependencyId: string) {
      sqlite.prepare("INSERT INTO canon_dependencies (project_id, version_id, depends_on_version_id) VALUES (?, ?, ?)")
        .run(projectId, versionId, dependencyId);
    },

    insertParticipant(versionId: string, participant: CanonParticipant) {
      sqlite.prepare("INSERT INTO event_participants (project_id, event_version_id, entity_id, role) VALUES (?, ?, ?, ?)")
        .run(projectId, versionId, participant.entityId, participant.role);
    },

    advanceProject(canonRevision: number, contextChanged = true): number {
      return sqlite.prepare(`
        UPDATE projects SET canon_revision = ?, context_epoch = context_epoch + ?,
          updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ? RETURNING context_epoch
      `).pluck().get(canonRevision, contextChanged ? 1 : 0, projectId) as number;
    },
  };
}
