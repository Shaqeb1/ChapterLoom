-- A persistent candidate index; never treat its contents or rank as an authorization decision.
CREATE VIRTUAL TABLE context_passages_fts USING fts5(
  passage_id UNINDEXED,
  text,
  tokenize='unicode61'
);
CREATE TRIGGER passage_fts_insert AFTER INSERT ON context_passages
BEGIN INSERT INTO context_passages_fts(passage_id,text) VALUES(NEW.id,NEW.text); END;
CREATE TRIGGER passage_fts_delete AFTER DELETE ON context_passages
BEGIN DELETE FROM context_passages_fts WHERE passage_id=OLD.id; END;
CREATE TRIGGER passage_fts_update AFTER UPDATE OF text ON context_passages
BEGIN
 DELETE FROM context_passages_fts WHERE passage_id=OLD.id;
 INSERT INTO context_passages_fts(passage_id,text) VALUES(NEW.id,NEW.text);
END;
-- Application search always joins current source revisions, approval, freshness and temporal/POV
-- eligibility. strict_pov ranking uses an ephemeral eligible-only index, not global bm25().
