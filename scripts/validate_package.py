#!/usr/bin/env python3
"""Validate reference SQL and package schemas; does not test an application.

Run with Python 3.10+ and its stdlib SQLite build with JSON1 and FTS5:
    python scripts/validate_package.py
Optional installed `jsonschema` adds JSON Schema metaschema checks.
No network, models, user database or generated application is accessed.
"""
from pathlib import Path
import hashlib
import json
import re
import sqlite3
import sys
import unittest

ROOT = Path(__file__).resolve().parents[1]
MIGRATIONS = sorted((ROOT / 'migrations').glob('*.sql'))
EXPECTED_TABLES = {
    'projects', 'books', 'chapters', 'entities', 'entity_aliases', 'entity_attributes', 'world_time_points', 'scenes',
    'scene_beats', 'scene_boundaries', 'scene_revisions', 'scene_entities', 'canon_commits',
    'canon_versions', 'canon_heads', 'canon_evidence', 'canon_dependencies',
    'event_participants', 'extraction_runs', 'extraction_items', 'extraction_item_history', 'context_passages',
    'passage_dependencies', 'passage_sources', 'prompt_templates', 'writing_sessions', 'snippets', 'ai_runs', 'app_settings', 'schema_migrations', 'idempotency_requests',
}


def apply_migration(db, name, source):
    """DDL and its ledger entry commit together, including multi-line triggers."""
    db.execute('BEGIN IMMEDIATE')
    try:
        pending = ''
        for line in source.splitlines(keepends=True):
            pending += line
            if sqlite3.complete_statement(pending):
                db.execute(pending)
                pending = ''
        if pending.strip():
            # sqlite3 accepts trailing comments; an incomplete SQL statement fails.
            db.execute(pending)
        db.execute('INSERT INTO schema_migrations(version,checksum) VALUES(?,?)',
                   (name, hashlib.sha256(source.encode()).hexdigest()))
        db.commit()
    except Exception:
        db.rollback()
        raise


def fresh_database():
    db = sqlite3.connect(':memory:')
    db.execute('PRAGMA foreign_keys=ON')
    if not MIGRATIONS:
        raise AssertionError('No migrations found')
    for migration in MIGRATIONS:
        apply_migration(db, migration.name, migration.read_text())
    return db


def seed(db):
    """Create two projects and three scenes; exercise deferred circular FKs."""
    with db:
        for n in (1, 2):
            db.execute('INSERT INTO projects(id,title) VALUES(?,?)', (f'p{n}', f'Project {n}'))
            db.execute('INSERT INTO books(id,project_id,title,order_index) VALUES(?,?,?,0)',
                       (f'b{n}', f'p{n}', 'Book'))
            db.execute('INSERT INTO chapters(id,project_id,book_id,title,order_index) VALUES(?,?,?,?,0)',
                       (f'c{n}', f'p{n}', f'b{n}', 'Chapter'))
            db.execute("INSERT INTO scene_boundaries(id,project_id,kind) VALUES(?,?,'project_start')",
                       (f'begin{n}', f'p{n}'))
        for entity, project in [('mara', 'p1'), ('elias', 'p1'), ('outsider', 'p2')]:
            db.execute("INSERT INTO entities(id,project_id,kind,author_label) VALUES(?,?,'character',?)",
                       (entity, project, entity))
        for n in (0, 3, 8, 10, 11):
            db.execute("INSERT INTO world_time_points(id,project_id,ordinal,label) VALUES(?,'p1',?,?)",
                       (f't{n}', n, f'Day {n}'))
        for sid, project, chapter, ordinal in [('s1', 'p1', 'c1', 1), ('s2', 'p1', 'c1', 2), ('s3', 'p2', 'c2', 1)]:
            rid = f'r{sid[1:]}'
            db.execute('''INSERT INTO scenes(id,project_id,chapter_id,title,order_index,series_order,current_revision_id)
                          VALUES(?,?,?,?,?,?,?)''', (sid, project, chapter, sid, ordinal, ordinal, rid))
            # The pointer already exists, but the revision arrives before COMMIT.
            db.execute('''INSERT INTO scene_revisions(id,project_id,scene_id,document_json,prose_text,content_hash,reason)
                          VALUES(?,?,?,'{"type":"doc","content":[]}',?,?, 'initial')''',
                       (rid, project, sid, 'A lantern beside the road.', '0' * 64))
            for edge in ('entry', 'exit'):
                db.execute('INSERT INTO scene_boundaries(id,project_id,scene_id,kind) VALUES(?,?,?,?)',
                           (f'{sid}_{edge}', project, sid, edge))
        db.execute("INSERT INTO canon_commits(id,project_id,revision,action,idempotency_key) VALUES('commit1','p1',1,'seed','seed-1')")
        insert_fact(db, 'v1', 't0', 't10')
        db.execute("INSERT INTO canon_heads(project_id,logical_id,version_id,updated_commit_id) VALUES('p1','v1','v1','commit1')")


def insert_fact(db, version_id, start='t0', end=None, **overrides):
    values = dict(id=version_id, project_id='p1', logical_id=version_id, version_no=1,
                  kind='state', subject_entity_id='mara', predicate='hand_injury',
                  value_json='{"value":"NONE"}', temporal_mode='world', world_from_id=start,
                  world_to_id=end, reveal_boundary_id='begin1', audience='public',
                  source_revision_id='r1', commit_id='commit1')
    values.update(overrides)
    fields = ','.join(values)
    params = ','.join('?' for _ in values)
    db.execute(f'INSERT INTO canon_versions({fields}) VALUES({params})', tuple(values.values()))


class SchemaTests(unittest.TestCase):
    def setUp(self):
        self.db = fresh_database()
        seed(self.db)

    def tearDown(self):
        self.db.close()

    def reject(self, sql, params=()):
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute(sql, params)

    def test_01_fresh_migrations_and_integrity(self):
        tables = {row[0] for row in self.db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        domain = {n for n in tables if not n.startswith(('sqlite_', 'context_passages_fts'))}
        self.assertEqual(domain, EXPECTED_TABLES)
        self.assertEqual(self.db.execute('PRAGMA integrity_check').fetchone()[0], 'ok')
        self.assertEqual(self.db.execute('PRAGMA foreign_key_check').fetchall(), [])
        self.assertEqual(self.db.execute('PRAGMA foreign_keys').fetchone()[0], 1)

    def test_02_circular_scene_revision_commit(self):
        self.assertEqual(self.db.execute("SELECT current_revision_id FROM scenes WHERE id='s1'").fetchone()[0], 'r1')
        self.assertEqual(self.db.execute('PRAGMA foreign_key_check').fetchall(), [])

    def test_03_cross_project_references_rejected(self):
        self.reject("INSERT INTO scene_entities VALUES('p1','s1','outsider','author')")
        self.reject("INSERT INTO chapters(id,project_id,book_id,title,order_index) VALUES('bad','p2','b1','bad',9)")
        with self.assertRaises(sqlite3.IntegrityError):
            insert_fact(self.db, 'cross', subject_entity_id='outsider')

    def test_04_cross_scene_current_revision_rejected_at_commit(self):
        self.db.execute("UPDATE scenes SET current_revision_id='r2' WHERE id='s1'")
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.commit()
        self.db.rollback()
        self.assertEqual(self.db.execute("SELECT current_revision_id FROM scenes WHERE id='s1'").fetchone()[0], 'r1')

    def test_05_cross_scene_parent_revision_rejected(self):
        self.reject('''INSERT INTO scene_revisions(id,project_id,scene_id,parent_revision_id,document_json,prose_text,content_hash,reason)
                       VALUES('bad','p1','s1','r2','{}','',?,'restore')''', ('0' * 64,))

    def test_06_protected_anchors_and_deletes(self):
        self.reject("DELETE FROM scene_boundaries WHERE id='begin1'")
        self.reject("UPDATE scene_boundaries SET kind='exit' WHERE id='s1_entry'")
        self.reject("DELETE FROM scenes WHERE id='s1'")
        self.reject("DELETE FROM world_time_points WHERE id='t0'")

    def test_07_immutable_content(self):
        for table, column, value, row_id in [
            ('scene_revisions', 'prose_text', 'changed', 'r1'),
            ('canon_versions', 'value_json', '{}', 'v1'),
            ('canon_commits', 'message', 'changed', 'commit1'),
        ]:
            self.reject(f'UPDATE {table} SET {column}=? WHERE id=?', (value, row_id))
            self.reject(f'DELETE FROM {table} WHERE id=?', (row_id,))

    def test_08_half_open_interval_query(self):
        insert_fact(self.db, 'v2', 't10', 't11', value_json='{"value":"DAMAGED"}')
        sql = '''SELECT c.id FROM canon_versions c
                 JOIN world_time_points a ON a.id=c.world_from_id AND a.project_id=c.project_id
                 LEFT JOIN world_time_points b ON b.id=c.world_to_id AND b.project_id=c.project_id
                 WHERE c.id IN ('v1','v2') AND a.ordinal <= ? AND (b.ordinal IS NULL OR ? < b.ordinal)
                 ORDER BY c.id'''
        self.assertEqual(self.db.execute(sql, (9, 9)).fetchall(), [('v1',)])
        self.assertEqual(self.db.execute(sql, (10, 10)).fetchall(), [('v2',)])
        self.assertEqual(self.db.execute(sql, (11, 11)).fetchall(), [])

    def test_09_invalid_world_intervals_rejected(self):
        for version, start, end in [('equal', 't10', 't10'), ('reverse', 't10', 't3'), ('missing', None, None)]:
            with self.assertRaises(sqlite3.IntegrityError):
                insert_fact(self.db, version, start, end)

    def test_10_fts_insert_update_delete(self):
        self.db.execute('''INSERT INTO context_passages(id,project_id,source_revision_id,text,kind,audience,reveal_boundary_id,covers_through_boundary_id)
                           VALUES('pass1','p1','r1','lantern','excerpt','public','begin1','s1_exit')''')
        query = 'SELECT passage_id FROM context_passages_fts WHERE context_passages_fts MATCH ?'
        self.assertEqual(self.db.execute(query, ('lantern',)).fetchall(), [('pass1',)])
        self.db.execute("UPDATE context_passages SET text='river' WHERE id='pass1'")
        self.assertEqual(self.db.execute(query, ('lantern',)).fetchall(), [])
        self.assertEqual(self.db.execute(query, ('river',)).fetchall(), [('pass1',)])
        self.db.execute("DELETE FROM context_passages WHERE id='pass1'")
        self.assertEqual(self.db.execute(query, ('river',)).fetchall(), [])

    def test_11_atomic_rollback(self):
        with self.assertRaisesRegex(RuntimeError, 'injected failure'):
            with self.db:
                insert_fact(self.db, 'rolled-back', 't10', None)
                self.db.execute("UPDATE canon_heads SET version_id='rolled-back',logical_id='rolled-back' WHERE version_id='v1'")
                self.db.execute("UPDATE projects SET context_epoch=context_epoch+1 WHERE id='p1'")
                raise RuntimeError('injected failure')
        self.assertIsNone(self.db.execute("SELECT id FROM canon_versions WHERE id='rolled-back'").fetchone())
        self.assertEqual(self.db.execute("SELECT version_id FROM canon_heads WHERE project_id='p1'").fetchall(), [('v1',)])
        self.assertEqual(self.db.execute("SELECT context_epoch FROM projects WHERE id='p1'").fetchone()[0], 0)

    def test_12_commit_idempotency(self):
        self.reject("INSERT INTO canon_commits(id,project_id,revision,action,idempotency_key) VALUES('duplicate','p1',2,'test','seed-1')")

    def test_13_event_and_knowledge_targets(self):
        self.reject("INSERT INTO event_participants VALUES('p1','v1','mara','participant')")
        insert_fact(self.db, 'knows1', kind='knowledge', predicate='knows', target_version_id='v1')
        with self.assertRaises(sqlite3.IntegrityError):
            insert_fact(self.db, 'knows2', kind='knowledge', predicate='knows', target_version_id='knows1')

    def test_14_invalid_json_rejected(self):
        self.reject("INSERT INTO app_settings(key,value_json) VALUES('bad','not JSON')")
        with self.assertRaises(sqlite3.IntegrityError):
            insert_fact(self.db, 'bad-json', value_json='[]')

    def test_15_drizzle_mapping_columns_match(self):
        path = ROOT / 'reference' / 'schema.ts'
        self.assertTrue(path.exists(), 'Missing reference/schema.ts')
        text = path.read_text()
        blocks = dict(re.findall(r"sqliteTable\('([^']+)', \{\n(.*?)\n\}\);", text, re.S))
        self.assertEqual(set(blocks), EXPECTED_TABLES)
        for table, block in blocks.items():
            actual = [(r[1], r[2], bool(r[3])) for r in self.db.execute(f'PRAGMA table_info("{table}")')]
            mapped = [(name, 'TEXT' if typ == 'text' else 'INTEGER', bool(required))
                      for typ, name, required in re.findall(r"\b(text|integer)\('([^']+)'\)(\.notNull\(\))?", block)]
            self.assertEqual(mapped, actual, table)

    def test_16_null_primary_keys_rejected(self):
        self.reject("INSERT INTO projects(id,title) VALUES(NULL,'invalid')")
        self.reject("INSERT INTO app_settings(key,value_json) VALUES(NULL,'{}')")
        self.reject("INSERT INTO schema_migrations(version,checksum) VALUES(NULL,'invalid')")

    def test_17_idempotency_scope_and_duplicates(self):
        sql = '''INSERT INTO idempotency_requests(project_id,scope,key,request_hash,status)
                 VALUES('p1',?,?,?,'pending')'''
        self.db.execute(sql, ('approve', 'request-1', 'a' * 64))
        self.reject(sql, ('approve', 'request-1', 'a' * 64))
        self.reject(sql, ('approve', 'request-1', 'b' * 64))
        self.db.execute(sql, ('extract', 'request-1', 'a' * 64))
        self.assertEqual(self.db.execute("SELECT count(*) FROM idempotency_requests").fetchone()[0], 2)

    def test_18_idempotency_pending_completed_failed(self):
        sql = '''INSERT INTO idempotency_requests(project_id,scope,key,request_hash,status,response_code)
                 VALUES('p1','test',?,?,?,?)'''
        self.reject(sql, ('bad-pending', 'a' * 64, 'pending', 200))
        self.reject(sql, ('bad-complete', 'a' * 64, 'completed', None))
        self.reject(sql, ('bad-failed', 'a' * 64, 'failed', None))
        self.db.execute(sql, ('valid', 'a' * 64, 'pending', None))
        self.db.execute('''UPDATE idempotency_requests SET status='completed',response_code=200,response_json='{"ok":true}'
                           WHERE key='valid' ''')
        self.assertEqual(self.db.execute("SELECT status,response_code FROM idempotency_requests WHERE key='valid'").fetchone(), ('completed', 200))
        self.db.execute(sql, ('valid-failed', 'a' * 64, 'failed', 409))
        self.reject("UPDATE idempotency_requests SET response_json='invalid json' WHERE key='valid'")

    def test_19_migration_ledger_and_ddl_rollback_together(self):
        # Duplicate ledger version fails after DDL ran, proving both share one transaction.
        name = MIGRATIONS[0].name
        with self.assertRaises(sqlite3.IntegrityError):
            apply_migration(self.db, name, 'CREATE TABLE should_rollback(id INTEGER);\n')
        self.assertIsNone(self.db.execute("SELECT name FROM sqlite_master WHERE name='should_rollback'").fetchone())
        self.assertEqual(self.db.execute('SELECT count(*) FROM schema_migrations').fetchone()[0], len(MIGRATIONS))

    def test_20_approved_passage_content_protected_status_mutable(self):
        self.db.execute('''INSERT INTO context_passages(id,project_id,source_revision_id,text,kind,audience,reveal_boundary_id,covers_through_boundary_id)
                           VALUES('review1','p1','r1','Draft text','summary','public','begin1','s1_exit')''')
        self.db.execute("UPDATE context_passages SET text='Reviewed text',source_revision_id='r2' WHERE id='review1'")
        self.db.execute("UPDATE context_passages SET approval='approved' WHERE id='review1'")
        self.reject("UPDATE context_passages SET text='Changed text' WHERE id='review1'")
        self.reject("UPDATE context_passages SET source_revision_id='r1' WHERE id='review1'")
        self.reject("UPDATE context_passages SET reveal_boundary_id='s2_exit' WHERE id='review1'")
        self.reject("UPDATE context_passages SET approval='pending',text='Changed text' WHERE id='review1'")
        self.db.execute("UPDATE context_passages SET freshness='stale' WHERE id='review1'")
        self.assertEqual(self.db.execute("SELECT approval,freshness,text FROM context_passages WHERE id='review1'").fetchone(),
                         ('approved', 'stale', 'Reviewed text'))
        self.db.execute("UPDATE context_passages SET approval='rejected' WHERE id='review1'")
        self.assertEqual(self.db.execute("SELECT approval FROM context_passages WHERE id='review1'").fetchone()[0], 'rejected')

    def test_21_passage_dependencies_attach_before_approval(self):
        insert_fact(self.db, 'v2', 't10', 't11')
        for passage in ('review1', 'review2'):
            self.db.execute('''INSERT INTO context_passages(id,project_id,source_revision_id,text,kind,audience,reveal_boundary_id,covers_through_boundary_id)
                               VALUES(?,'p1','r1','Draft text','summary','public','begin1','s1_exit')''', (passage,))
        self.db.execute("INSERT INTO passage_dependencies VALUES('p1','review1','v1')")
        self.db.execute("INSERT INTO passage_dependencies VALUES('p1','review2','v2')")
        self.db.execute("UPDATE passage_dependencies SET canon_version_id='v1' WHERE passage_id='review2'")
        self.db.execute("DELETE FROM passage_dependencies WHERE passage_id='review2'")
        self.db.execute("UPDATE context_passages SET approval='approved' WHERE id='review1'")
        self.reject("INSERT INTO passage_dependencies VALUES('p1','review1','v2')")
        self.reject("UPDATE passage_dependencies SET canon_version_id='v2' WHERE passage_id='review1'")
        self.reject("UPDATE passage_dependencies SET passage_id='review2' WHERE passage_id='review1'")
        self.reject("DELETE FROM passage_dependencies WHERE passage_id='review1'")
        self.assertEqual(self.db.execute("SELECT canon_version_id FROM passage_dependencies WHERE passage_id='review1'").fetchall(), [('v1',)])

    def test_22_codex_aliases_attributes_and_beats(self):
        self.db.execute("INSERT INTO entity_aliases(id,project_id,entity_id,alias) VALUES('al1','p1','mara','Captain Vale')")
        self.reject("INSERT INTO entity_aliases(id,project_id,entity_id,alias) VALUES('al2','p1','elias','captain vale')")
        self.reject("INSERT INTO entity_aliases(id,project_id,entity_id,alias) VALUES('al3','p1','outsider','Outsider')")
        self.db.execute("INSERT INTO entity_attributes(id,project_id,entity_id,attr_key,attr_value,sort_order) VALUES('at1','p1','mara','Faction','Harbor Watch',1)")
        self.reject("INSERT INTO entity_attributes(id,project_id,entity_id,attr_key,attr_value,sort_order) VALUES('at2','p1','outsider','Faction','Other',1)")
        self.db.execute("INSERT INTO scene_beats(id,project_id,scene_id,ordinal,summary,status,world_time_point_id) VALUES('bt1','p1','s1',1,'Confront dockmaster','planned','t3')")
        self.reject("INSERT INTO scene_beats(id,project_id,scene_id,ordinal,summary,status,world_time_point_id) VALUES('bt2','p2','s1',1,'Cross scene','planned',NULL)")
        self.reject("DELETE FROM world_time_points WHERE id='t3'")

    def test_23_planning_analytics_snippets(self):
        self.db.execute("INSERT INTO projects(id,title) VALUES('p30','One')")
        self.db.execute("INSERT INTO books(id,project_id,title,order_index) VALUES('b30','p30','Book',1)")
        self.db.execute("INSERT INTO chapters(id,project_id,book_id,title,order_index) VALUES('c30','p30','b30','Ch',1)")
        self.db.execute("INSERT INTO scenes(id,project_id,chapter_id,title,order_index,synopsis) VALUES('s30','p30','c30','Sc',1,'Opening harbor clash.')")
        synopsis = self.db.execute("SELECT synopsis FROM scenes WHERE id='s30'").fetchone()[0]
        self.assertEqual(synopsis, 'Opening harbor clash.')
        self.db.execute("INSERT INTO writing_sessions(id,project_id,session_date,words_added,words_deleted,duration_seconds) VALUES('ws1','p30','2026-12-11',350,40,900)")
        self.reject("INSERT INTO writing_sessions(id,project_id,session_date,words_added) VALUES('ws2','p30','2026-12-11',10)")
        self.reject("INSERT INTO writing_sessions(id,project_id,session_date,words_added) VALUES('ws3','missing','2026-12-11',10)")
        self.db.execute("INSERT INTO snippets(id,project_id,title,content_md,tags_json) VALUES('sn1','p30','Harbor clue','Salt on the lock.','[\"clue\"]')")
        self.reject("INSERT INTO snippets(id,project_id,title,tags_json) VALUES('sn2','p30','Bad tags','{}')")
        self.reject("INSERT INTO snippets(id,project_id,title) VALUES('sn3','missing','Orphan')")

    def test_24_passage_sources_and_prompts(self):
        self.db.execute("INSERT INTO projects(id,title) VALUES('p40','One'), ('p41','Two')")
        self.db.execute("INSERT INTO books(id,project_id,title,order_index) VALUES('b40','p40','B1',1), ('b41','p41','B2',1)")
        self.db.execute("INSERT INTO chapters(id,project_id,book_id,title,order_index) VALUES('c40','p40','b40','C1',1), ('c41','p41','b41','C2',1)")
        self.db.execute("INSERT INTO scenes(id,project_id,chapter_id,title,order_index) VALUES('s40','p40','c40','S1',1), ('s41','p41','c41','S2',1)")
        self.db.execute("INSERT INTO scene_boundaries(id,project_id,scene_id,kind) VALUES('sb40','p40','s40','entry'), ('sb41','p40','s40','exit')")
        self.db.execute("INSERT INTO scene_revisions(id,project_id,scene_id,document_json,prose_text,content_hash,word_count,reason) VALUES('r40','p40','s40','{}','text','0000000000000000000000000000000000000000000000000000000000000040',1,'initial')")
        self.db.execute("INSERT INTO context_passages(id,project_id,source_revision_id,text,kind,audience,reveal_boundary_id,covers_through_boundary_id) VALUES('ps40','p40','r40','Chapter summary','summary','public','sb40','sb41')")
        self.db.execute("INSERT INTO passage_sources(passage_id,project_id,scene_id,scene_revision_id) VALUES('ps40','p40','s40','r40')")
        self.reject("INSERT INTO passage_sources(passage_id,project_id,scene_id,scene_revision_id) VALUES('ps40','p40','s41','r40')")
        self.db.execute("INSERT INTO prompt_templates(id,project_id,name,default_mode,target_output,is_builtin,sort_order) VALUES('pt40','p40','Draft from Beat','strict_pov','inline_diff',1,1)")
        self.reject("INSERT INTO prompt_templates(id,project_id,name,default_mode,target_output) VALUES('pt41','p40','draft from beat','strict_pov','inline_diff')")
        self.reject("INSERT INTO prompt_templates(id,project_id,name,default_mode,target_output) VALUES('pt42','p40','Bad mode','bad','inline_diff')")


def check_json_files():
    files = sorted(ROOT.rglob('*.json'))
    for path in files:
        json.loads(path.read_text())
    print(f'JSON syntax: {len(files)} file(s) parsed.')
    schemas = [p for p in files if p.name.endswith('.schema.json')]
    try:
        from jsonschema import validators
    except ImportError:
        print('JSON Schema metaschema checks: SKIPPED (optional jsonschema package not installed).')
    else:
        for path in schemas:
            schema = json.loads(path.read_text())
            validators.validator_for(schema).check_schema(schema)
        print(f'JSON Schema metaschema checks: {len(schemas)} schema(s) checked.')
        examples = [p for p in files if p.name.endswith('.example.json')]
        checked = 0
        for path in examples:
            schema_path = path.with_name(path.name.replace('.example.json', '.schema.json'))
            if not schema_path.exists():
                raise AssertionError(f'Missing paired schema for {path.relative_to(ROOT)}')
            schema = json.loads(schema_path.read_text())
            validators.validator_for(schema)(schema).validate(json.loads(path.read_text()))
            checked += 1
        print(f'JSON example validation: {checked} example(s) matched their schemas.')
    if not schemas:
        print('No JSON Schema files present yet; rerun after package assembly.')


def main():
    print(f'Reference package validation — Python {sys.version.split()[0]}, SQLite {sqlite3.sqlite_version}', flush=True)
    suite = unittest.defaultTestLoader.loadTestsFromTestCase(SchemaTests)
    result = unittest.TextTestRunner(verbosity=2).run(suite)
    if not result.wasSuccessful():
        return 1
    check_json_files()
    print('PASS: reference SQL/schema checks only. UI, application services, AI providers and end-to-end behavior were not tested.')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
