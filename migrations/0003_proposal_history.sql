CREATE TABLE extraction_item_history (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL,
  item_id TEXT NOT NULL,
  action TEXT NOT NULL CHECK(action IN ('submitted','reviewed','edited','rejected','approved')),
  payload_json TEXT NOT NULL CHECK(json_valid(payload_json)),
  status TEXT NOT NULL CHECK(status IN ('pending','needs_resolution','stale','rejected','approved')),
  review_note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE(id,project_id),
  FOREIGN KEY(item_id,project_id) REFERENCES extraction_items(id,project_id) ON DELETE RESTRICT
);
CREATE INDEX ix_extraction_history_item ON extraction_item_history(project_id,item_id,created_at,id);
INSERT INTO extraction_item_history (id,project_id,item_id,action,payload_json,status,review_note,created_at)
SELECT 'hist_' || lower(hex(randomblob(16))), project_id, id, 'submitted', payload_json, status, review_note,
       COALESCE(reviewed_at, (SELECT created_at FROM extraction_runs WHERE id=extraction_items.run_id))
FROM extraction_items;
CREATE TRIGGER immutable_extraction_history_update BEFORE UPDATE ON extraction_item_history
BEGIN SELECT RAISE(ABORT,'proposal history is immutable'); END;
CREATE TRIGGER immutable_extraction_history_delete BEFORE DELETE ON extraction_item_history
BEGIN SELECT RAISE(ABORT,'proposal history is immutable'); END;
