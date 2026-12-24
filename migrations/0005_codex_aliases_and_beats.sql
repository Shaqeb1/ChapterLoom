-- Phase 2: Codex entity aliases, structured custom attributes, and inline scene beats.

CREATE TABLE entity_aliases (
  id TEXT PRIMARY KEY NOT NULL CHECK(id IS NOT NULL),
  project_id TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  alias TEXT NOT NULL CHECK(length(trim(alias)) > 0),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE(id, project_id),
  FOREIGN KEY(project_id) REFERENCES projects(id) ON DELETE RESTRICT,
  FOREIGN KEY(entity_id, project_id) REFERENCES entities(id, project_id) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX uq_entity_aliases_project_lower ON entity_aliases(project_id, lower(alias));
CREATE INDEX ix_entity_aliases_entity ON entity_aliases(project_id, entity_id);

CREATE TABLE entity_attributes (
  id TEXT PRIMARY KEY NOT NULL CHECK(id IS NOT NULL),
  project_id TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  attr_key TEXT NOT NULL CHECK(length(trim(attr_key)) > 0),
  attr_value TEXT NOT NULL DEFAULT '',
  sort_order INTEGER NOT NULL DEFAULT 0,
  UNIQUE(id, project_id),
  FOREIGN KEY(project_id) REFERENCES projects(id) ON DELETE RESTRICT,
  FOREIGN KEY(entity_id, project_id) REFERENCES entities(id, project_id) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX uq_entity_attributes_key ON entity_attributes(project_id, entity_id, lower(attr_key));
CREATE INDEX ix_entity_attributes_order ON entity_attributes(project_id, entity_id, sort_order, id);

CREATE TABLE scene_beats (
  id TEXT PRIMARY KEY NOT NULL CHECK(id IS NOT NULL),
  project_id TEXT NOT NULL,
  scene_id TEXT NOT NULL,
  ordinal INTEGER NOT NULL CHECK(ordinal > 0),
  summary TEXT NOT NULL CHECK(length(trim(summary)) > 0),
  status TEXT NOT NULL DEFAULT 'planned' CHECK(status IN ('planned','drafting','complete')),
  world_time_point_id TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE(id, project_id),
  FOREIGN KEY(project_id) REFERENCES projects(id) ON DELETE RESTRICT,
  FOREIGN KEY(scene_id, project_id) REFERENCES scenes(id, project_id) ON DELETE RESTRICT,
  FOREIGN KEY(world_time_point_id, project_id) REFERENCES world_time_points(id, project_id) ON DELETE RESTRICT
);
CREATE INDEX ix_scene_beats_order ON scene_beats(project_id, scene_id, ordinal, id);
