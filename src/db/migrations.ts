import { existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { join, resolve } from "node:path";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { schemaMigrations } from "../../reference/schema.ts";
import {
  createVerifiedOnlineSnapshot,
  readMigrationsFromDirectory,
  reconcilePendingRestoreJournal,
  STARTUP_LOCK_FILENAME,
  verifyDatabaseHealth,
  type SqlMigrationFile,
} from "./sqlite-snapshot.ts";

function pendingMigrations(sqlite: Database.Database, migrations: SqlMigrationFile[]): SqlMigrationFile[] {
  const objects = sqlite.prepare("SELECT name FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*'").pluck().all();
  if (objects.length === 0) return migrations;

  if (!objects.includes("schema_migrations")) {
    throw new Error("The existing database has no Novel Studio migration ledger.");
  }

  const db = drizzle(sqlite);
  const applied = db.select({ version: schemaMigrations.version, checksum: schemaMigrations.checksum })
    .from(schemaMigrations).orderBy(schemaMigrations.version).all();
  if (applied.length === 0) {
    throw new Error("The existing Novel Studio migration ledger is empty.");
  }

  for (const [index, row] of applied.entries()) {
    const migration = migrations[index];
    if (migration?.version !== row.version) {
      throw new Error(`Unexpected applied migration ${row.version}. Check the installed schema version.`);
    }
    if (migration.checksum !== row.checksum) {
      throw new Error(`Checksum mismatch for applied migration ${row.version}.`);
    }
  }
  return migrations.slice(applied.length);
}

async function backupBeforeMigration(sqlite: Database.Database, dataDirectory: string): Promise<string> {
  const backupRoot = join(dataDirectory, "migration-backups");
  mkdirSync(backupRoot, { recursive: true });
  const directory = mkdtempSync(join(backupRoot, "before-upgrade-"));
  const snapshot = join(directory, "novel-studio.sqlite");
  await createVerifiedOnlineSnapshot(sqlite, snapshot, "The pre-migration backup");
  return snapshot;
}

export async function initializeDatabase(dataDirectory: string, migrationsDirectory: string) {
  const directory = resolve(dataDirectory);
  mkdirSync(directory, { recursive: true });

  // A separate SQLite file holds the startup lock even while the online backup is awaiting I/O.
  // The OS releases the lock on process exit, so a crash cannot leave a stale lock behind.
  const lock = new Database(join(directory, STARTUP_LOCK_FILENAME), { timeout: 0 });
  try {
    try {
      lock.exec("BEGIN IMMEDIATE");
    } catch (error) {
      if (error instanceof Database.SqliteError && error.code === "SQLITE_BUSY") {
        throw new Error("Another Novel Studio startup is checking or migrating this data directory.", { cause: error });
      }
      throw error;
    }

    const recovery = reconcilePendingRestoreJournal(directory);

    const migrations = readMigrationsFromDirectory(migrationsDirectory);
    const databasePath = join(directory, "novel-studio.sqlite");
    const existed = existsSync(databasePath);
    const sqlite = new Database(databasePath);
    try {
      const pending = pendingMigrations(sqlite, migrations);
      sqlite.pragma("foreign_keys = ON");
      sqlite.pragma("busy_timeout = 5000");
      if (sqlite.pragma("journal_mode = WAL", { simple: true }) !== "wal") {
        throw new Error("Could not enable SQLite WAL mode.");
      }
      sqlite.pragma("synchronous = FULL");

      const backupPath = existed && pending.length > 0
        ? await backupBeforeMigration(sqlite, directory)
        : null;

      const apply = sqlite.transaction((migration: SqlMigrationFile) => {
        sqlite.exec(migration.sql);
        sqlite.prepare("INSERT INTO schema_migrations (version, checksum) VALUES (?, ?)")
          .run(migration.version, migration.checksum);
        verifyDatabaseHealth(sqlite, migration.version);
      });
      for (const migration of pending) apply.immediate(migration);
      if (pending.length === 0) verifyDatabaseHealth(sqlite, "The Novel Studio database");

      return {
        applied: pending.map(({ version }) => version),
        backupPath,
        recovery,
        sqliteVersion: sqlite.prepare("SELECT sqlite_version()").pluck().get() as string,
      };
    } finally {
      sqlite.close();
    }
  } finally {
    lock.close();
  }
}
