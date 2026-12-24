-- Phase 3: Scene synopsis for Corkboard/Story Matrix, writing sessions for analytics, and local scratchpad snippets.

ALTER TABLE scenes ADD COLUMN synopsis TEXT NOT NULL DEFAULT '';

CREATE TABLE writing_sessions (
  id TEXT PRIMARY KEY NOT NULL CHECK(id IS NOT NULL),
  project_id TEXT NOT NULL,
  session_date TEXT NOT NULL CHECK(length(trim(session_date)) = 10),
  words_added INTEGER NOT NULL DEFAULT 0 CHECK(words_added >= 0),
  words_deleted INTEGER NOT NULL DEFAULT 0 CHECK(words_deleted >= 0),
  duration_seconds INTEGER NOT NULL DEFAULT 0 CHECK(duration_seconds >= 0),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE(id, project_id),
  FOREIGN KEY(project_id) REFERENCES projects(id) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX uq_writing_sessions_project_date ON writing_sessions(project_id, session_date);
CREATE INDEX ix_writing_sessions_date ON writing_sessions(project_id, session_date DESC);

CREATE TABLE snippets (
  id TEXT PRIMARY KEY NOT NULL CHECK(id IS NOT NULL),
  project_id TEXT NOT NULL,
  title TEXT NOT NULL CHECK(length(trim(title)) > 0),
  content_md TEXT NOT NULL DEFAULT '',
  tags_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(tags_json) AND json_type(tags_json) = 'array'),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE(id, project_id),
  FOREIGN KEY(project_id) REFERENCES projects(id) ON DELETE RESTRICT
);
CREATE INDEX ix_snippets_project_updated ON snippets(project_id, updated_at DESC, id);
