import { cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { initializeDatabase } from "../src/db/migrations.ts";
import { openDatabaseConnection } from "../src/db/connection.ts";
import { createManuscriptService } from "../src/services/manuscript-service.ts";

const sourceMigrations = fileURLToPath(new URL("../migrations/", import.meta.url));
const baselineVersions = [
  "0001_initial.sql",
  "0002_fts.sql",
  "0003_proposal_history.sql",
  "0004_scene_status_and_preferences.sql",
  "0005_codex_aliases_and_beats.sql",
  "0006_planning_analytics_snippets.sql",
  "0007_passages_and_prompts.sql",
  "0008_notebook.sql",
];

describe("startup migrations", () => {
  let fixture: string;
  let data: string;
  let databasePath: string;
  let migrations: string;

  beforeEach(() => {
    fixture = mkdtempSync(join(tmpdir(), "novel-studio-test-"));
    data = join(fixture, "data");
    databasePath = join(data, "novel-studio.sqlite");
    migrations = join(fixture, "migrations");
    cpSync(sourceMigrations, migrations, { recursive: true });
  });

  afterEach(() => rmSync(fixture, { recursive: true, force: true }));

  it("migrates an empty database once and makes FTS5 available on disk", async () => {
    await expect(initializeDatabase(data, migrations)).resolves.toMatchObject({ applied: baselineVersions, backupPath: null });
    const sqlite = new Database(databasePath, { fileMustExist: true });
    try {
      expect(sqlite.pragma("journal_mode", { simple: true })).toBe("wal");
      expect(sqlite.pragma("integrity_check", { simple: true })).toBe("ok");
      expect(sqlite.pragma("foreign_key_check")).toEqual([]);
      expect(sqlite.prepare("SELECT * FROM context_passages_fts WHERE context_passages_fts MATCH 'scene'").all()).toEqual([]);
      expect(sqlite.prepare("SELECT version, checksum FROM schema_migrations ORDER BY version").all()).toEqual([
        { version: baselineVersions[0], checksum: "d581b7f619cb3555f564b6edc50e2a46b2f0107ff5c67d88e3570b0b59f3829e" },
        { version: baselineVersions[1], checksum: "00aa351b36ec2a0eec9591acfdef72ca68bd08d3cbe975748f45b42ab3eff365" },
        { version: baselineVersions[2], checksum: "a52ddc4b94ac00108dfe96571746e837cad3ce80fbbaf883c103b5f51bac3133" },
        { version: baselineVersions[3], checksum: "d0532b42a0c491bbd30166e4e88844e6bdf11cd47b541236ad43aa6dc28d9def" },
        { version: baselineVersions[4], checksum: "eff55bd9581259bc414f79f4c50878fc3ac223eaecfc132262e17354306705a8" },
        { version: baselineVersions[5], checksum: "142bf012a8e8087edff5bd7c17657d0bbd74680251b2ef64b4a357e982f5c4b4" },
        { version: baselineVersions[6], checksum: "47d23e6505fccb609919c26a351fd9e63aa47ef9bfc866f50aaa783832ed5b2b" },
        { version: baselineVersions[7], checksum: "d616f67215acbecc6afe07e5ec3e10484ac17b5826bd4adba3b3417155d0a274" },
      ]);
    } finally {
      sqlite.close();
    }
    await expect(initializeDatabase(data, migrations)).resolves.toMatchObject({ applied: [], backupPath: null });
  });

  it("rejects historical checksum changes and unsupported applied versions", async () => {
    await initializeDatabase(data, migrations);
    writeFileSync(join(migrations, baselineVersions[1]), "-- modified\n");
    await expect(initializeDatabase(data, migrations)).rejects.toThrow("Checksum mismatch for applied migration 0002_fts.sql");
    cpSync(sourceMigrations, migrations, { recursive: true });

    const sqlite = new Database(databasePath, { fileMustExist: true });
    try {
      sqlite.exec("INSERT INTO schema_migrations(version, checksum) VALUES ('0999_future.sql', 'future')");
      await expect(initializeDatabase(data, migrations)).rejects.toThrow("Unexpected applied migration 0999_future.sql");
    } finally {
      sqlite.close();
    }
    expect(readdirSync(data)).not.toContain("migration-backups");
  });

  it("refuses a second runner while the startup lock is held", async () => {
    await initializeDatabase(data, migrations);
    const lock = new Database(join(data, "startup-lock.sqlite"), { fileMustExist: true });
    lock.exec("BEGIN IMMEDIATE");
    try {
      await expect(initializeDatabase(data, migrations)).rejects.toThrow("Another Novel Studio startup");
    } finally {
      lock.close();
    }
    await expect(initializeDatabase(data, migrations)).resolves.toMatchObject({ applied: [] });
  });

  it("preserves an existing database with no Novel Studio ledger", async () => {
    mkdirSync(data);
    const sqlite = new Database(databasePath);
    try {
      sqlite.exec("CREATE TABLE original (body TEXT); INSERT INTO original VALUES ('Existing text');");
      await expect(initializeDatabase(data, migrations)).rejects.toThrow("no Novel Studio migration ledger");
      expect(sqlite.prepare("SELECT body FROM original").pluck().get()).toBe("Existing text");
      expect(sqlite.prepare("SELECT name FROM sqlite_schema WHERE name = 'schema_migrations'").get()).toBeUndefined();
    } finally {
      sqlite.close();
    }
  });

  it("takes a verified pre-upgrade snapshot of committed WAL data", async () => {
    await initializeDatabase(data, migrations);
    const sqlite = new Database(databasePath, { fileMustExist: true });
    try {
      sqlite.exec("INSERT INTO projects(id, title) VALUES ('project', 'Working title')");
      writeFileSync(join(migrations, "0009_test.sql"), "UPDATE projects SET title = 'Updated title';");

      const result = await initializeDatabase(data, migrations);
      expect(result.applied).toEqual(["0009_test.sql"]);
      expect(result.backupPath).not.toBeNull();
      const snapshot = new Database(result.backupPath!, { readonly: true, fileMustExist: true });
      try {
        expect(snapshot.pragma("integrity_check", { simple: true })).toBe("ok");
        expect(snapshot.prepare("SELECT version FROM schema_migrations ORDER BY version").pluck().all()).toEqual(baselineVersions);
        expect(snapshot.prepare("SELECT title FROM projects WHERE id = 'project'").pluck().get()).toBe("Working title");
        expect(sqlite.prepare("SELECT title FROM projects WHERE id = 'project'").pluck().get()).toBe("Updated title");
      } finally {
        snapshot.close();
      }
    } finally {
      sqlite.close();
    }
  });

  it("upgrades existing extraction items and scenes across Phase 1 and Phase 2 while preserving a backup", async () => {
    rmSync(join(migrations, baselineVersions[2]));
    rmSync(join(migrations, baselineVersions[3]));
    rmSync(join(migrations, baselineVersions[4]));
    rmSync(join(migrations, baselineVersions[5]));
    rmSync(join(migrations, baselineVersions[6]));
    rmSync(join(migrations, baselineVersions[7]));
    await initializeDatabase(data, migrations);
    const conn = openDatabaseConnection(data);
    try {
      conn.sqlite.exec(`
        INSERT INTO projects(id, title) VALUES ('proj', 'Existing manuscript');
        INSERT INTO books(id, project_id, title, order_index) VALUES ('book', 'proj', 'Book One', 1);
        INSERT INTO chapters(id, project_id, book_id, title, order_index) VALUES ('chap', 'proj', 'book', 'Chapter One', 1);
        INSERT INTO scenes(id, project_id, chapter_id, title, order_index) VALUES ('scene1', 'proj', 'chap', 'Opening Scene', 1);
        INSERT INTO scene_revisions(id, project_id, scene_id, document_json, prose_text, content_hash, word_count, reason)
          VALUES ('rev1', 'proj', 'scene1', '{"type":"doc","content":[]}', 'Lantern light.', '0000000000000000000000000000000000000000000000000000000000000001', 2, 'initial');
        UPDATE scenes SET current_revision_id = 'rev1' WHERE id = 'scene1';
        INSERT INTO extraction_runs (id,project_id,source_revision_id,source_hash,context_epoch,provider_id,model_id,schema_version,prompt_version,idempotency_key,status)
          VALUES ('run','proj','rev1','0000000000000000000000000000000000000000000000000000000000000001',0,'clipboard','manual','1','1','key','completed');
        INSERT INTO extraction_items (id,project_id,run_id,proposal_key,kind,payload_json,status) VALUES ('item','proj','run','p','lore','{}','pending');
      `);
    } finally {
      conn.close();
    }
    cpSync(join(sourceMigrations, baselineVersions[2]), join(migrations, baselineVersions[2]));
    const upgraded = await initializeDatabase(data, migrations);
    expect(upgraded.applied).toEqual([baselineVersions[2]]); expect(upgraded.backupPath).not.toBeNull();
    cpSync(join(sourceMigrations, baselineVersions[3]), join(migrations, baselineVersions[3]));
    const upgradedPhase1 = await initializeDatabase(data, migrations);
    expect(upgradedPhase1.applied).toEqual([baselineVersions[3]]); expect(upgradedPhase1.backupPath).not.toBeNull();
    cpSync(join(sourceMigrations, baselineVersions[4]), join(migrations, baselineVersions[4]));
    const upgradedPhase2 = await initializeDatabase(data, migrations);
    expect(upgradedPhase2.applied).toEqual([baselineVersions[4]]);
    cpSync(join(sourceMigrations, baselineVersions[5]), join(migrations, baselineVersions[5]));
    cpSync(join(sourceMigrations, baselineVersions[6]), join(migrations, baselineVersions[6]));
    cpSync(join(sourceMigrations, baselineVersions[7]), join(migrations, baselineVersions[7]));
    const upgradedPhase3And4 = await initializeDatabase(data, migrations);
    expect(upgradedPhase3And4.applied).toEqual([baselineVersions[5], baselineVersions[6], baselineVersions[7]]);
    expect(upgradedPhase2.applied).toEqual([baselineVersions[4]]); expect(upgradedPhase2.backupPath).not.toBeNull();
    const check = new Database(databasePath, { fileMustExist: true });
    try {
      expect(check.prepare("SELECT action,payload_json FROM extraction_item_history WHERE item_id='item'").get()).toEqual({ action: "submitted", payload_json: "{}" });
      expect(() => check.prepare("DELETE FROM extraction_item_history").run()).toThrow();
      expect(check.prepare("SELECT title FROM projects WHERE id=?").pluck().get("proj")).toBe("Existing manuscript");
      expect(check.prepare("SELECT status, color_tag, current_revision_id FROM scenes WHERE id=?").get("scene1")).toEqual({
        status: "drafting",
        color_tag: null,
        current_revision_id: "rev1",
      });
      expect(
        check.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name IN ('entity_aliases','entity_attributes','scene_beats','writing_sessions','snippets','passage_sources','prompt_templates') ORDER BY name")
          .pluck()
          .all(),
      ).toEqual(["entity_aliases", "entity_attributes", "passage_sources", "prompt_templates", "scene_beats", "snippets", "writing_sessions"]);
    } finally { check.close(); }
  });

  it("enforces project-scoped foreign keys and rolls back a failed migration", async () => {
    await initializeDatabase(data, migrations);
    const sqlite = new Database(databasePath, { fileMustExist: true });
    try {
      sqlite.exec(`
        INSERT INTO projects(id, title) VALUES ('alpha', 'Alpha'), ('beta', 'Beta');
        INSERT INTO books(id, project_id, title, order_index) VALUES ('book', 'alpha', 'First book', 1);
      `);
      const migrationPath = join(migrations, "0009_test.sql");
      writeFileSync(migrationPath, `
        CREATE TABLE rolled_back (id TEXT);
        UPDATE projects SET title = 'Lost title' WHERE id = 'alpha';
        INSERT INTO chapters(id, project_id, book_id, title, order_index)
          VALUES ('chapter', 'beta', 'book', 'Cross-project chapter', 1);
      `);

      await expect(initializeDatabase(data, migrations)).rejects.toMatchObject({ code: "SQLITE_CONSTRAINT_FOREIGNKEY" });
      expect(sqlite.prepare("SELECT name FROM sqlite_schema WHERE name = 'rolled_back'").get()).toBeUndefined();
      expect(sqlite.prepare("SELECT version FROM schema_migrations ORDER BY version").pluck().all()).toEqual(baselineVersions);
      expect(sqlite.prepare("SELECT title FROM projects WHERE id = 'alpha'").pluck().get()).toBe("Alpha");

      writeFileSync(migrationPath, "CREATE TABLE rolled_back (id TEXT);");
      await expect(initializeDatabase(data, migrations)).resolves.toMatchObject({ applied: ["0009_test.sql"] });
    } finally {
      sqlite.close();
    }
  });
});
