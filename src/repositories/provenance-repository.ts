import type Database from "better-sqlite3";

const canonRevisionPins = `
  SELECT id AS version_id, source_revision_id AS revision_id FROM canon_versions
  WHERE project_id = @projectId AND source_revision_id IS NOT NULL
  UNION ALL
  SELECT canon_version_id, source_revision_id FROM canon_evidence WHERE project_id = @projectId
`;

interface InvalidatedSources {
  revisionIds?: string[];
  boundaryIds?: string[];
  versionIds?: string[];
  commitId?: string;
}

export function createProvenanceRepository(sqlite: Database.Database) {
  // The caller's transaction also owns the triggering write and context epoch.
  function invalidate(projectId: string, sources: InvalidatedSources): void {
    const params = {
      projectId,
      revisionIds: JSON.stringify(sources.revisionIds ?? []),
      boundaryIds: JSON.stringify(sources.boundaryIds ?? []),
      versionIds: JSON.stringify(sources.versionIds ?? []),
      commitId: sources.commitId ?? null,
    };

    // UNION visits each exact version once, even when older imported edges contain a cycle.
    const affected = sqlite.prepare(`
      WITH RECURSIVE
        pins (version_id, revision_id) AS (${canonRevisionPins}),
        revisions (id) AS (SELECT value FROM json_each(@revisionIds)),
        boundaries (id) AS (SELECT value FROM json_each(@boundaryIds)),
        stale (version_id) AS (
          SELECT value FROM json_each(@versionIds)
          UNION
          SELECT version_id FROM pins WHERE revision_id IN (SELECT id FROM revisions)
          UNION
          SELECT id FROM canon_versions WHERE project_id = @projectId AND (
            reveal_boundary_id IN (SELECT id FROM boundaries) OR hide_boundary_id IN (SELECT id FROM boundaries)
          )
          UNION
          SELECT d.version_id FROM canon_dependencies AS d JOIN stale ON d.depends_on_version_id = stale.version_id
          WHERE d.project_id = @projectId
          UNION
          SELECT v.id FROM canon_versions AS v JOIN stale ON v.target_version_id = stale.version_id
          WHERE v.project_id = @projectId
        )
      SELECT version_id FROM stale
    `).pluck().all(params);
    const updates = { ...params, affected: JSON.stringify(affected) };

    sqlite.prepare(`
      UPDATE canon_heads SET freshness = 'stale', updated_commit_id = COALESCE(@commitId, updated_commit_id)
      WHERE project_id = @projectId AND freshness = 'valid' AND (@commitId IS NULL OR lifecycle = 'active')
        AND version_id IN (SELECT value FROM json_each(@affected))
    `).run(updates);
    sqlite.prepare(`
      WITH boundaries (id) AS (SELECT value FROM json_each(@boundaryIds))
      UPDATE context_passages SET freshness = 'stale'
      WHERE project_id = @projectId AND freshness = 'valid' AND (
        source_revision_id IN (SELECT value FROM json_each(@revisionIds))
        OR reveal_boundary_id IN (SELECT id FROM boundaries)
        OR covers_through_boundary_id IN (SELECT id FROM boundaries)
        OR id IN (
          SELECT passage_id FROM passage_dependencies WHERE project_id = @projectId
            AND canon_version_id IN (SELECT value FROM json_each(@affected))
        )
        OR id IN (
          SELECT passage_id FROM passage_sources WHERE project_id = @projectId
            AND scene_revision_id IN (SELECT value FROM json_each(@revisionIds))
        )
      )
    `).run(updates);

    if (sources.revisionIds?.length) {
      sqlite.prepare(`
        UPDATE extraction_items SET status = 'stale'
        WHERE project_id = @projectId AND status IN ('pending', 'needs_resolution') AND run_id IN (
          SELECT id FROM extraction_runs WHERE project_id = @projectId
            AND source_revision_id IN (SELECT value FROM json_each(@revisionIds))
        )
      `).run(params);
      sqlite.prepare(`
        UPDATE extraction_runs SET status = 'stale'
        WHERE project_id = @projectId AND status IN ('queued', 'running', 'awaiting_import', 'completed')
          AND source_revision_id IN (SELECT value FROM json_each(@revisionIds))
      `).run(params);
    }
  }

  return {
    invalidateRevision(projectId: string, revisionId: string): void {
      invalidate(projectId, { revisionIds: [revisionId] });
    },

    invalidateScene(projectId: string, sceneId: string): void {
      const revisionIds = sqlite.prepare("SELECT id FROM scene_revisions WHERE project_id = ? AND scene_id = ?")
        .pluck().all(projectId, sceneId) as string[];
      const boundaryIds = sqlite.prepare("SELECT id FROM scene_boundaries WHERE project_id = ? AND scene_id = ?")
        .pluck().all(projectId, sceneId) as string[];
      invalidate(projectId, { revisionIds, boundaryIds });
    },

    invalidateCanonVersions(projectId: string, versionIds: string[], commitId: string): void {
      if (versionIds.length) invalidate(projectId, { versionIds, commitId });
    },

    listUnavailableCanonSources(projectId: string, excludeSourceSceneId: string | null): string[] {
      return sqlite.prepare(`
        WITH pins (version_id, revision_id) AS (${canonRevisionPins})
        SELECT DISTINCT p.version_id FROM pins AS p
        JOIN canon_heads AS h ON h.project_id = @projectId AND h.version_id = p.version_id
        WHERE NOT EXISTS (
          SELECT 1 FROM scene_revisions AS r
          JOIN scenes AS s ON s.id = r.scene_id AND s.project_id = r.project_id AND s.current_revision_id = r.id
          JOIN chapters AS c ON c.id = s.chapter_id AND c.project_id = s.project_id
          JOIN books AS b ON b.id = c.book_id AND b.project_id = c.project_id
          WHERE r.id = p.revision_id AND r.project_id = @projectId
            AND s.deleted_at IS NULL AND c.deleted_at IS NULL AND b.deleted_at IS NULL
            AND (@excludeSourceSceneId IS NULL OR s.id <> @excludeSourceSceneId)
        )
      `).pluck().all({ projectId, excludeSourceSceneId }) as string[];
    },
  };
}
