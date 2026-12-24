-- Phase 4: Multi-scene rolling passage sources and modular AI prompt templates.

CREATE TABLE passage_sources (
  passage_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  scene_id TEXT NOT NULL,
  scene_revision_id TEXT NOT NULL,
  PRIMARY KEY(passage_id, scene_id),
  FOREIGN KEY(passage_id, project_id) REFERENCES context_passages(id, project_id) ON DELETE RESTRICT,
  FOREIGN KEY(scene_id, project_id) REFERENCES scenes(id, project_id) ON DELETE RESTRICT,
  FOREIGN KEY(scene_revision_id, scene_id, project_id) REFERENCES scene_revisions(id, scene_id, project_id) ON DELETE RESTRICT
);
CREATE INDEX ix_passage_sources_scene ON passage_sources(project_id, scene_id);

CREATE TABLE prompt_templates (
  id TEXT PRIMARY KEY NOT NULL CHECK(id IS NOT NULL),
  project_id TEXT NOT NULL,
  name TEXT NOT NULL CHECK(length(trim(name)) > 0),
  default_mode TEXT NOT NULL CHECK(default_mode IN ('strict_pov','reader_safe','author_planning')),
  target_output TEXT NOT NULL CHECK(target_output IN ('inline_diff','critique_drawer','snippet')),
  system_prompt TEXT NOT NULL DEFAULT '',
  user_template TEXT NOT NULL DEFAULT '',
  is_builtin INTEGER NOT NULL DEFAULT 0 CHECK(is_builtin IN (0,1)),
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE(id, project_id),
  FOREIGN KEY(project_id) REFERENCES projects(id) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX uq_prompt_templates_name ON prompt_templates(project_id, lower(name));
CREATE INDEX ix_prompt_templates_order ON prompt_templates(project_id, sort_order, id);

CREATE TRIGGER protect_approved_passage_source_insert BEFORE INSERT ON passage_sources
WHEN (SELECT approval FROM context_passages WHERE id=NEW.passage_id)='approved'
BEGIN SELECT RAISE(ABORT,'add passage sources before approval'); END;
CREATE TRIGGER protect_approved_passage_source_update BEFORE UPDATE ON passage_sources
WHEN (SELECT approval FROM context_passages WHERE id=OLD.passage_id)='approved'
  OR (SELECT approval FROM context_passages WHERE id=NEW.passage_id)='approved'
BEGIN SELECT RAISE(ABORT,'approved passage sources are immutable'); END;
CREATE TRIGGER protect_approved_passage_source_delete BEFORE DELETE ON passage_sources
WHEN (SELECT approval FROM context_passages WHERE id=OLD.passage_id)='approved'
BEGIN SELECT RAISE(ABORT,'approved passage sources are immutable'); END;
