-- Novel Studio blueprint 2.0 — authoritative reference DDL.
-- Apply to a fresh local SQLite database with foreign_keys enabled.
-- The application migration runner supplies BEGIN IMMEDIATE / COMMIT.
PRAGMA foreign_keys = ON;

CREATE TABLE schema_migrations (
  version TEXT PRIMARY KEY NOT NULL,
  checksum TEXT NOT NULL,
  applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE projects (
  id TEXT PRIMARY KEY NOT NULL,
  title TEXT NOT NULL,
  genre TEXT NOT NULL DEFAULT '',
  author_style_notes TEXT NOT NULL DEFAULT '',
  default_context_mode TEXT NOT NULL DEFAULT 'strict_pov'
    CHECK (default_context_mode IN ('strict_pov','reader_safe','author_planning')),
  context_epoch INTEGER NOT NULL DEFAULT 0 CHECK (context_epoch >= 0),
  canon_revision INTEGER NOT NULL DEFAULT 0 CHECK (canon_revision >= 0),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  deleted_at TEXT
);

CREATE TABLE books (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE RESTRICT,
  title TEXT NOT NULL,
  order_index INTEGER NOT NULL,
  deleted_at TEXT,
  UNIQUE(id,project_id)
);
CREATE UNIQUE INDEX uq_books_order ON books(project_id,order_index) WHERE deleted_at IS NULL;

CREATE TABLE chapters (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL,
  book_id TEXT NOT NULL,
  title TEXT NOT NULL,
  order_index INTEGER NOT NULL,
  author_notes TEXT NOT NULL DEFAULT '',
  deleted_at TEXT,
  UNIQUE(id,project_id),
  FOREIGN KEY(book_id,project_id) REFERENCES books(id,project_id) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX uq_chapters_order ON chapters(book_id,order_index) WHERE deleted_at IS NULL;

CREATE TABLE entities (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE RESTRICT,
  kind TEXT NOT NULL CHECK(kind IN ('character','location','faction','item','plotline')),
  author_label TEXT NOT NULL,
  author_notes TEXT NOT NULL DEFAULT '',
  deleted_at TEXT,
  UNIQUE(id,project_id)
);
CREATE INDEX ix_entities_kind ON entities(project_id,kind);

CREATE TABLE world_time_points (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE RESTRICT,
  ordinal INTEGER NOT NULL,
  label TEXT NOT NULL,
  UNIQUE(id,project_id),
  UNIQUE(project_id,ordinal)
);

CREATE TABLE scenes (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL,
  chapter_id TEXT NOT NULL,
  title TEXT NOT NULL,
  order_index INTEGER NOT NULL,
  series_order INTEGER CHECK(series_order IS NULL OR series_order > 0),
  pov_entity_id TEXT,
  author_beats TEXT NOT NULL DEFAULT '',
  world_entry_id TEXT,
  world_exit_id TEXT,
  current_revision_id TEXT,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  deleted_at TEXT,
  UNIQUE(id,project_id),
  FOREIGN KEY(chapter_id,project_id) REFERENCES chapters(id,project_id) ON DELETE RESTRICT,
  FOREIGN KEY(pov_entity_id,project_id) REFERENCES entities(id,project_id) ON DELETE RESTRICT,
  FOREIGN KEY(world_entry_id,project_id) REFERENCES world_time_points(id,project_id) ON DELETE RESTRICT,
  FOREIGN KEY(world_exit_id,project_id) REFERENCES world_time_points(id,project_id) ON DELETE RESTRICT,
  FOREIGN KEY(current_revision_id,id,project_id)
    REFERENCES scene_revisions(id,scene_id,project_id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED
);
CREATE UNIQUE INDEX uq_scenes_order ON scenes(chapter_id,order_index) WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX uq_scenes_series ON scenes(project_id,series_order) WHERE deleted_at IS NULL;

CREATE TABLE scene_boundaries (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE RESTRICT,
  scene_id TEXT,
  kind TEXT NOT NULL CHECK(kind IN ('project_start','entry','exit')),
  UNIQUE(id,project_id),
  UNIQUE(scene_id,kind),
  CHECK((kind='project_start' AND scene_id IS NULL) OR (kind IN ('entry','exit') AND scene_id IS NOT NULL)),
  FOREIGN KEY(scene_id,project_id) REFERENCES scenes(id,project_id) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX uq_project_start ON scene_boundaries(project_id) WHERE kind='project_start';

CREATE TABLE scene_revisions (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL,
  scene_id TEXT NOT NULL,
  parent_revision_id TEXT,
  document_json TEXT NOT NULL CHECK(json_valid(document_json)),
  prose_text TEXT NOT NULL,
  content_hash TEXT NOT NULL CHECK(length(content_hash)=64),
  word_count INTEGER NOT NULL DEFAULT 0 CHECK(word_count>=0),
  reason TEXT NOT NULL CHECK(reason IN ('initial','autosave','snapshot','restore','import','ai_accepted')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE(id,project_id),
  UNIQUE(id,scene_id,project_id),
  FOREIGN KEY(scene_id,project_id) REFERENCES scenes(id,project_id) ON DELETE RESTRICT,
  FOREIGN KEY(parent_revision_id,scene_id,project_id)
    REFERENCES scene_revisions(id,scene_id,project_id) ON DELETE RESTRICT
);
CREATE INDEX ix_revisions_scene ON scene_revisions(scene_id,created_at);

CREATE TABLE scene_entities (
  project_id TEXT NOT NULL,
  scene_id TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  attached_by TEXT NOT NULL CHECK(attached_by IN ('author','detected')),
  PRIMARY KEY(scene_id,entity_id),
  FOREIGN KEY(scene_id,project_id) REFERENCES scenes(id,project_id) ON DELETE RESTRICT,
  FOREIGN KEY(entity_id,project_id) REFERENCES entities(id,project_id) ON DELETE RESTRICT
);

CREATE TABLE canon_commits (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE RESTRICT,
  revision INTEGER NOT NULL CHECK(revision>0),
  action TEXT NOT NULL,
  message TEXT NOT NULL DEFAULT '',
  idempotency_key TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE(id,project_id),
  UNIQUE(project_id,revision),
  UNIQUE(project_id,idempotency_key)
);

CREATE TABLE canon_versions (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL,
  logical_id TEXT NOT NULL,
  version_no INTEGER NOT NULL CHECK(version_no>0),
  kind TEXT NOT NULL CHECK(kind IN ('state','relationship','event','proposition','knowledge','name','lore','style')),
  subject_entity_id TEXT,
  predicate TEXT NOT NULL DEFAULT '',
  object_entity_id TEXT,
  target_version_id TEXT,
  value_json TEXT NOT NULL CHECK(json_valid(value_json) AND json_type(value_json)='object'),
  temporal_mode TEXT NOT NULL CHECK(temporal_mode IN ('world','atemporal')),
  world_from_id TEXT,
  world_to_id TEXT,
  reveal_boundary_id TEXT NOT NULL,
  hide_boundary_id TEXT,
  audience TEXT NOT NULL CHECK(audience IN ('public','restricted','author')),
  source_revision_id TEXT,
  commit_id TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE(id,project_id),
  UNIQUE(id,project_id,logical_id),
  UNIQUE(project_id,logical_id,version_no),
  CHECK((temporal_mode='world' AND world_from_id IS NOT NULL)
    OR (temporal_mode='atemporal' AND world_from_id IS NULL AND world_to_id IS NULL)),
  CHECK(kind NOT IN ('state','relationship','knowledge','event') OR temporal_mode='world'),
  CHECK(kind NOT IN ('state','relationship','knowledge','name') OR subject_entity_id IS NOT NULL),
  CHECK(kind!='relationship' OR object_entity_id IS NOT NULL),
  CHECK(kind!='knowledge' OR (target_version_id IS NOT NULL AND predicate IN ('knows','believes','suspects','disbelieves'))),
  CHECK(kind='knowledge' OR target_version_id IS NULL),
  FOREIGN KEY(subject_entity_id,project_id) REFERENCES entities(id,project_id) ON DELETE RESTRICT,
  FOREIGN KEY(object_entity_id,project_id) REFERENCES entities(id,project_id) ON DELETE RESTRICT,
  FOREIGN KEY(target_version_id,project_id) REFERENCES canon_versions(id,project_id) ON DELETE RESTRICT,
  FOREIGN KEY(world_from_id,project_id) REFERENCES world_time_points(id,project_id) ON DELETE RESTRICT,
  FOREIGN KEY(world_to_id,project_id) REFERENCES world_time_points(id,project_id) ON DELETE RESTRICT,
  FOREIGN KEY(reveal_boundary_id,project_id) REFERENCES scene_boundaries(id,project_id) ON DELETE RESTRICT,
  FOREIGN KEY(hide_boundary_id,project_id) REFERENCES scene_boundaries(id,project_id) ON DELETE RESTRICT,
  FOREIGN KEY(source_revision_id,project_id) REFERENCES scene_revisions(id,project_id) ON DELETE RESTRICT,
  FOREIGN KEY(commit_id,project_id) REFERENCES canon_commits(id,project_id) ON DELETE RESTRICT
);
CREATE INDEX ix_canon_lookup ON canon_versions(project_id,kind,subject_entity_id,predicate);
CREATE INDEX ix_canon_target ON canon_versions(target_version_id);

CREATE TABLE canon_heads (
  project_id TEXT NOT NULL,
  logical_id TEXT NOT NULL,
  version_id TEXT NOT NULL,
  lifecycle TEXT NOT NULL DEFAULT 'active' CHECK(lifecycle IN ('active','retracted')),
  freshness TEXT NOT NULL DEFAULT 'valid' CHECK(freshness IN ('valid','stale')),
  updated_commit_id TEXT NOT NULL,
  PRIMARY KEY(project_id,logical_id),
  FOREIGN KEY(version_id,project_id,logical_id) REFERENCES canon_versions(id,project_id,logical_id) ON DELETE RESTRICT,
  FOREIGN KEY(updated_commit_id,project_id) REFERENCES canon_commits(id,project_id) ON DELETE RESTRICT
);

CREATE TABLE canon_evidence (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL,
  canon_version_id TEXT NOT NULL,
  source_revision_id TEXT NOT NULL,
  start_utf16 INTEGER NOT NULL CHECK(start_utf16>=0),
  end_utf16 INTEGER NOT NULL CHECK(end_utf16>start_utf16),
  quote TEXT NOT NULL,
  FOREIGN KEY(canon_version_id,project_id) REFERENCES canon_versions(id,project_id) ON DELETE RESTRICT,
  FOREIGN KEY(source_revision_id,project_id) REFERENCES scene_revisions(id,project_id) ON DELETE RESTRICT
);
CREATE INDEX ix_evidence_revision ON canon_evidence(source_revision_id);

CREATE TABLE canon_dependencies (
  project_id TEXT NOT NULL,
  version_id TEXT NOT NULL,
  depends_on_version_id TEXT NOT NULL,
  PRIMARY KEY(version_id,depends_on_version_id),
  CHECK(version_id!=depends_on_version_id),
  FOREIGN KEY(version_id,project_id) REFERENCES canon_versions(id,project_id) ON DELETE RESTRICT,
  FOREIGN KEY(depends_on_version_id,project_id) REFERENCES canon_versions(id,project_id) ON DELETE RESTRICT
);

CREATE TABLE event_participants (
  project_id TEXT NOT NULL,
  event_version_id TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'participant',
  PRIMARY KEY(event_version_id,entity_id,role),
  FOREIGN KEY(event_version_id,project_id) REFERENCES canon_versions(id,project_id) ON DELETE RESTRICT,
  FOREIGN KEY(entity_id,project_id) REFERENCES entities(id,project_id) ON DELETE RESTRICT
);

CREATE TABLE extraction_runs (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL,
  source_revision_id TEXT NOT NULL,
  source_hash TEXT NOT NULL CHECK(length(source_hash)=64),
  context_epoch INTEGER NOT NULL CHECK(context_epoch>=0),
  provider_id TEXT NOT NULL,
  model_id TEXT NOT NULL,
  schema_version TEXT NOT NULL,
  prompt_version TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('queued','running','awaiting_import','completed','failed','cancelled','stale')),
  coverage_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(coverage_json)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE(id,project_id),
  UNIQUE(project_id,idempotency_key),
  FOREIGN KEY(source_revision_id,project_id) REFERENCES scene_revisions(id,project_id) ON DELETE RESTRICT
);

CREATE TABLE extraction_items (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  proposal_key TEXT NOT NULL,
  kind TEXT NOT NULL,
  payload_json TEXT NOT NULL CHECK(json_valid(payload_json)),
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected','stale','needs_resolution')),
  review_note TEXT NOT NULL DEFAULT '',
  approved_commit_id TEXT,
  reviewed_at TEXT,
  UNIQUE(id,project_id),
  UNIQUE(run_id,proposal_key),
  CHECK((status='approved' AND approved_commit_id IS NOT NULL) OR (status!='approved' AND approved_commit_id IS NULL)),
  FOREIGN KEY(run_id,project_id) REFERENCES extraction_runs(id,project_id) ON DELETE RESTRICT,
  FOREIGN KEY(approved_commit_id,project_id) REFERENCES canon_commits(id,project_id) ON DELETE RESTRICT
);

CREATE TABLE context_passages (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL,
  source_revision_id TEXT NOT NULL,
  text TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('summary','excerpt','style_example')),
  audience TEXT NOT NULL CHECK(audience IN ('public','pov','reader','author')),
  pov_entity_id TEXT,
  reveal_boundary_id TEXT NOT NULL,
  covers_through_boundary_id TEXT NOT NULL,
  world_through_id TEXT,
  approval TEXT NOT NULL DEFAULT 'pending' CHECK(approval IN ('pending','approved','rejected')),
  freshness TEXT NOT NULL DEFAULT 'valid' CHECK(freshness IN ('valid','stale')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE(id,project_id),
  CHECK((audience='pov' AND pov_entity_id IS NOT NULL) OR (audience!='pov' AND pov_entity_id IS NULL)),
  FOREIGN KEY(source_revision_id,project_id) REFERENCES scene_revisions(id,project_id) ON DELETE RESTRICT,
  FOREIGN KEY(pov_entity_id,project_id) REFERENCES entities(id,project_id) ON DELETE RESTRICT,
  FOREIGN KEY(reveal_boundary_id,project_id) REFERENCES scene_boundaries(id,project_id) ON DELETE RESTRICT,
  FOREIGN KEY(covers_through_boundary_id,project_id) REFERENCES scene_boundaries(id,project_id) ON DELETE RESTRICT,
  FOREIGN KEY(world_through_id,project_id) REFERENCES world_time_points(id,project_id) ON DELETE RESTRICT
);
CREATE INDEX ix_passages_scope ON context_passages(project_id,approval,freshness,audience);

CREATE TABLE passage_dependencies (
  project_id TEXT NOT NULL,
  passage_id TEXT NOT NULL,
  canon_version_id TEXT NOT NULL,
  PRIMARY KEY(passage_id,canon_version_id),
  FOREIGN KEY(passage_id,project_id) REFERENCES context_passages(id,project_id) ON DELETE RESTRICT,
  FOREIGN KEY(canon_version_id,project_id) REFERENCES canon_versions(id,project_id) ON DELETE RESTRICT
);

CREATE TABLE ai_runs (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL,
  scene_id TEXT NOT NULL,
  source_revision_id TEXT NOT NULL,
  context_epoch INTEGER NOT NULL,
  mode TEXT NOT NULL CHECK(mode IN ('strict_pov','reader_safe','author_planning')),
  task TEXT NOT NULL CHECK(task IN ('draft','revise','brainstorm','extract')),
  provider_id TEXT NOT NULL,
  model_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('queued','running','awaiting_import','completed','failed','cancelled','stale')),
  context_fingerprint TEXT NOT NULL,
  response_text TEXT,
  error_code TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE(id,project_id),
  FOREIGN KEY(scene_id,project_id) REFERENCES scenes(id,project_id) ON DELETE RESTRICT,
  FOREIGN KEY(source_revision_id,scene_id,project_id) REFERENCES scene_revisions(id,scene_id,project_id) ON DELETE RESTRICT
);

CREATE TABLE app_settings (
  key TEXT PRIMARY KEY NOT NULL,
  value_json TEXT NOT NULL CHECK(json_valid(value_json))
);

CREATE TABLE idempotency_requests (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE RESTRICT,
  scope TEXT NOT NULL,
  key TEXT NOT NULL,
  request_hash TEXT NOT NULL CHECK(length(request_hash)=64),
  status TEXT NOT NULL CHECK(status IN ('pending','completed','failed')),
  response_code INTEGER,
  response_json TEXT CHECK(response_json IS NULL OR json_valid(response_json)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY(project_id,scope,key),
  CHECK((status='pending' AND response_code IS NULL) OR (status IN ('completed','failed') AND response_code IS NOT NULL))
);

-- Critical content is append-only. State pointers are materializations managed by the service.
CREATE TRIGGER immutable_scene_revision_update BEFORE UPDATE ON scene_revisions
BEGIN SELECT RAISE(ABORT,'scene revisions are immutable'); END;
CREATE TRIGGER immutable_scene_revision_delete BEFORE DELETE ON scene_revisions
BEGIN SELECT RAISE(ABORT,'scene revisions are immutable'); END;
CREATE TRIGGER immutable_canon_version_update BEFORE UPDATE ON canon_versions
BEGIN SELECT RAISE(ABORT,'canon versions are immutable'); END;
CREATE TRIGGER immutable_canon_version_delete BEFORE DELETE ON canon_versions
BEGIN SELECT RAISE(ABORT,'canon versions are immutable'); END;
CREATE TRIGGER immutable_canon_commit_update BEFORE UPDATE ON canon_commits
BEGIN SELECT RAISE(ABORT,'canon commits are immutable'); END;
CREATE TRIGGER immutable_canon_commit_delete BEFORE DELETE ON canon_commits
BEGIN SELECT RAISE(ABORT,'canon commits are immutable'); END;
CREATE TRIGGER protect_scene_delete BEFORE DELETE ON scenes
BEGIN SELECT RAISE(ABORT,'hard scene delete forbidden; use archive workflow'); END;
CREATE TRIGGER protect_boundary_delete BEFORE DELETE ON scene_boundaries
BEGIN SELECT RAISE(ABORT,'temporal anchors are protected'); END;
CREATE TRIGGER protect_boundary_update BEFORE UPDATE ON scene_boundaries
BEGIN SELECT RAISE(ABORT,'temporal anchors are immutable'); END;

-- Cross-row semantic invariants. More complex overlap/visibility checks remain in the service.
CREATE TRIGGER valid_world_interval BEFORE INSERT ON canon_versions
WHEN NEW.temporal_mode='world' AND NEW.world_to_id IS NOT NULL
BEGIN
 SELECT CASE WHEN
   (SELECT ordinal FROM world_time_points WHERE id=NEW.world_from_id AND project_id=NEW.project_id)
   >= (SELECT ordinal FROM world_time_points WHERE id=NEW.world_to_id AND project_id=NEW.project_id)
 THEN RAISE(ABORT,'world interval must be half-open with start < end') END;
END;
CREATE TRIGGER valid_event_participant BEFORE INSERT ON event_participants
BEGIN
 SELECT CASE WHEN (SELECT kind FROM canon_versions WHERE id=NEW.event_version_id AND project_id=NEW.project_id)!='event'
 THEN RAISE(ABORT,'event participant requires event version') END;
END;
CREATE TRIGGER valid_knowledge_target BEFORE INSERT ON canon_versions WHEN NEW.kind='knowledge'
BEGIN
 SELECT CASE WHEN (SELECT kind FROM canon_versions WHERE id=NEW.target_version_id AND project_id=NEW.project_id)='knowledge'
 THEN RAISE(ABORT,'knowledge target cannot be another knowledge record') END;
END;

CREATE TRIGGER immutable_approved_passage_content
BEFORE UPDATE OF text,source_revision_id,kind,audience,pov_entity_id,
  reveal_boundary_id,covers_through_boundary_id,world_through_id ON context_passages
WHEN OLD.approval='approved'
BEGIN SELECT RAISE(ABORT,'approved passage content is immutable; create a pending replacement'); END;

CREATE TRIGGER protect_approved_passage_dependency_insert BEFORE INSERT ON passage_dependencies
WHEN (SELECT approval FROM context_passages WHERE id=NEW.passage_id)='approved'
BEGIN SELECT RAISE(ABORT,'add passage dependencies before approval'); END;
CREATE TRIGGER protect_approved_passage_dependency_update BEFORE UPDATE ON passage_dependencies
WHEN (SELECT approval FROM context_passages WHERE id=OLD.passage_id)='approved'
  OR (SELECT approval FROM context_passages WHERE id=NEW.passage_id)='approved'
BEGIN SELECT RAISE(ABORT,'approved passage dependencies are immutable'); END;
CREATE TRIGGER protect_approved_passage_dependency_delete BEFORE DELETE ON passage_dependencies
WHEN (SELECT approval FROM context_passages WHERE id=OLD.passage_id)='approved'
BEGIN SELECT RAISE(ABORT,'approved passage dependencies are immutable'); END;
