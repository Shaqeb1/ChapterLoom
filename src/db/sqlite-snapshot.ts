import { createHash, randomUUID } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import Database from "better-sqlite3";

export type SqlMigrationFile = {
  version: string;
  checksum: string;
  sql: string;
};

export interface RestoreJournalRecord {
  validationId: string;
  status: "prepared" | "replacing" | "verifying";
  startedAt: string;
  liveDbPath: string;
  candidateDbPath: string;
  displacedOldPath: string;
  preRestoreBackupId: string;
  preRestoreArchivePath: string;
  expectedDatabaseSha256: string;
}

export interface RestoreJournalRecoveryResult {
  recovered: boolean;
  action: "none" | "aborted_prepared_restore" | "rolled_back_to_previous_live" | "completed_pending_restore";
  message: string | null;
}

export const STARTUP_LOCK_FILENAME = "startup-lock.sqlite";
export const RESTORE_JOURNAL_FILENAME = "restore-journal.json";

export function readMigrationsFromDirectory(directory: string): SqlMigrationFile[] {
  const versions = readdirSync(directory).filter((name) => name.endsWith(".sql")).sort();
  if (versions.length === 0) throw new Error("No SQL migrations found.");

  const sequence = new Set<string>();
  return versions.map((version) => {
    const match = /^(\d{4})_[a-z0-9_]+\.sql$/.exec(version);
    if (!match || sequence.has(match[1])) {
      throw new Error(`Invalid or duplicate SQL migration number in ${version}.`);
    }
    sequence.add(match[1]);
    const source = readFileSync(join(directory, version));
    return {
      version,
      checksum: createHash("sha256").update(source).digest("hex"),
      sql: source.toString("utf8"),
    };
  });
}

export function verifyDatabaseHealth(sqlite: Database.Database, description: string): void {
  if ((sqlite.pragma("foreign_key_check") as unknown[]).length > 0) {
    throw new Error(`${description} failed SQLite foreign_key_check.`);
  }
  const integrity = sqlite.pragma("integrity_check") as { integrity_check: string }[];
  if (integrity.length !== 1 || integrity[0].integrity_check !== "ok") {
    throw new Error(`${description} failed SQLite integrity_check.`);
  }
}

export function computeFileSha256(filePath: string): string {
  const bytes = readFileSync(filePath);
  return createHash("sha256").update(bytes).digest("hex");
}

export function readAppliedMigrationsLedger(
  sqlite: Database.Database,
): Array<{ version: string; checksum: string; appliedAt: string }> {
  const rows = sqlite
    .prepare("SELECT version, checksum, applied_at FROM schema_migrations ORDER BY version ASC")
    .all() as Array<{ version: string; checksum: string; applied_at: string }>;
  return rows.map((row) => ({
    version: row.version,
    checksum: row.checksum,
    appliedAt: row.applied_at,
  }));
}

export async function createVerifiedOnlineSnapshot(
  sourceSqlite: Database.Database,
  targetPath: string,
  description: string,
  options: { sanitizeForPortableBackup?: boolean } = {},
): Promise<{
  databaseSha256: string;
  sizeBytes: number;
  sqliteVersion: string;
}> {
  const resolvedTarget = resolve(targetPath);
  const parentDir = dirname(resolvedTarget);
  mkdirSync(parentDir, { recursive: true });

  const pendingPath = join(parentDir, `.pending-snapshot-${randomUUID()}.sqlite`);
  const cleanupPending = () => {
    for (const suffix of ["", "-wal", "-shm"]) {
      rmSync(`${pendingPath}${suffix}`, { force: true });
    }
  };

  try {
    await sourceSqlite.backup(pendingPath);

    if (options.sanitizeForPortableBackup) {
      const sanitizedConn = new Database(pendingPath, { fileMustExist: true });
      try {
        sanitizedConn.pragma("foreign_keys = ON");
        sanitizedConn.pragma("busy_timeout = 5000");
        sanitizedConn.pragma("journal_mode = DELETE");
        sanitizedConn.pragma("synchronous = FULL");

        const hasAppSettings = sanitizedConn
          .prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'app_settings'")
          .get();
        if (hasAppSettings) {
          const rows = sanitizedConn.prepare("SELECT key FROM app_settings").all() as Array<{ key: string }>;
          const deleteSecretStmt = sanitizedConn.prepare("DELETE FROM app_settings WHERE key = ?");
          for (const row of rows) {
            if (/secret|token|credential|password|api[_-]?key|auth/i.test(row.key)) {
              deleteSecretStmt.run(row.key);
            }
          }
        }
        verifyDatabaseHealth(sanitizedConn, `${description} (sanitized)`);
      } finally {
        if (sanitizedConn.open) sanitizedConn.close();
      }
      for (const suffix of ["-wal", "-shm"]) {
        rmSync(`${pendingPath}${suffix}`, { force: true });
      }
    }

    let sqliteVersion = "";
    const verifyConn = new Database(pendingPath, { readonly: true, fileMustExist: true });
    try {
      verifyDatabaseHealth(verifyConn, description);
      sqliteVersion = verifyConn.prepare("SELECT sqlite_version()").pluck().get() as string;
    } finally {
      if (verifyConn.open) verifyConn.close();
    }

    rmSync(resolvedTarget, { force: true });
    renameSync(pendingPath, resolvedTarget);
    const stat = statSync(resolvedTarget);
    return {
      databaseSha256: computeFileSha256(resolvedTarget),
      sizeBytes: stat.size,
      sqliteVersion,
    };
  } catch (err) {
    cleanupPending();
    throw err;
  }
}

export function writeFileAtomically(filePath: string, content: Buffer | string): void {
  const resolved = resolve(filePath);
  const parent = dirname(resolved);
  mkdirSync(parent, { recursive: true });
  const temp = join(parent, `.tmp-${randomUUID()}`);
  try {
    writeFileSync(temp, content);
    renameSync(temp, resolved);
  } catch (err) {
    rmSync(temp, { force: true });
    throw err;
  }
}

export function removeSqliteSidecars(dbPath: string): void {
  for (const suffix of ["-wal", "-shm", "-journal"]) {
    rmSync(`${dbPath}${suffix}`, { force: true });
  }
}

export function moveSqliteFilesIfPresent(fromDbPath: string, toDbPath: string): void {
  if (existsSync(fromDbPath)) {
    rmSync(toDbPath, { force: true });
    renameSync(fromDbPath, toDbPath);
  }
  for (const suffix of ["-wal", "-shm"]) {
    const srcSidecar = `${fromDbPath}${suffix}`;
    const dstSidecar = `${toDbPath}${suffix}`;
    if (existsSync(/*turbopackIgnore: true*/ srcSidecar)) {
      rmSync(dstSidecar, { force: true });
      renameSync(srcSidecar, dstSidecar);
    } else {
      rmSync(dstSidecar, { force: true });
    }
  }
}

export function copySqliteFilesIfPresent(fromDbPath: string, toDbPath: string): void {
  if (existsSync(fromDbPath)) {
    copyFileSync(fromDbPath, toDbPath);
  }
  for (const suffix of ["-wal", "-shm"]) {
    const srcSidecar = `${fromDbPath}${suffix}`;
    const dstSidecar = `${toDbPath}${suffix}`;
    if (existsSync(/*turbopackIgnore: true*/ srcSidecar)) {
      copyFileSync(srcSidecar, dstSidecar);
    } else {
      rmSync(dstSidecar, { force: true });
    }
  }
}

export function readPendingRestoreJournal(dataDirectory: string): RestoreJournalRecord | null {
  const journalPath = join(resolve(dataDirectory), RESTORE_JOURNAL_FILENAME);
  if (!existsSync(journalPath)) {
    return null;
  }
  try {
    const raw = JSON.parse(readFileSync(journalPath, "utf8")) as Partial<RestoreJournalRecord>;
    if (
      typeof raw.validationId === "string" &&
      (raw.status === "prepared" || raw.status === "replacing" || raw.status === "verifying") &&
      typeof raw.liveDbPath === "string" &&
      typeof raw.displacedOldPath === "string"
    ) {
      return raw as RestoreJournalRecord;
    }
    return null;
  } catch {
    return null;
  }
}

export function reconcilePendingRestoreJournal(dataDirectory: string): RestoreJournalRecoveryResult {
  const dir = resolve(dataDirectory);
  const journalPath = join(dir, RESTORE_JOURNAL_FILENAME);
  const journal = readPendingRestoreJournal(dir);
  if (!journal) {
    return { recovered: false, action: "none", message: null };
  }

  const liveDbPath = join(dir, "novel-studio.sqlite");

  if (journal.status === "prepared") {
    rmSync(journalPath, { force: true });
    return {
      recovered: true,
      action: "aborted_prepared_restore",
      message: "Cleared an interrupted restore preparation before database replacement.",
    };
  }

  if (journal.status === "verifying" && existsSync(liveDbPath)) {
    try {
      const checkDb = new Database(liveDbPath, { fileMustExist: true });
      try {
        checkDb.pragma("foreign_keys = ON");
        checkDb.pragma("busy_timeout = 5000");
        verifyDatabaseHealth(checkDb, "Interrupted restore candidate");
        checkDb
          .prepare("UPDATE extraction_runs SET status = 'cancelled' WHERE status IN ('queued', 'running')")
          .run();
        checkDb
          .prepare("UPDATE ai_runs SET status = 'cancelled' WHERE status IN ('queued', 'running')")
          .run();
      } finally {
        if (checkDb.open) checkDb.close();
      }
      rmSync(journalPath, { force: true });
      return {
        recovered: true,
        action: "completed_pending_restore",
        message: "Completed verification for an interrupted database restore.",
      };
    } catch {
      // Candidate verification failed; fall back to restoring the displaced original database below.
    }
  }

  if (existsSync(journal.displacedOldPath)) {
    removeSqliteSidecars(liveDbPath);
    moveSqliteFilesIfPresent(journal.displacedOldPath, liveDbPath);
    const verifyOld = new Database(liveDbPath, { readonly: true, fileMustExist: true });
    try {
      verifyDatabaseHealth(verifyOld, "Recovered original database");
    } finally {
      if (verifyOld.open) verifyOld.close();
    }
    rmSync(journalPath, { force: true });
    return {
      recovered: true,
      action: "rolled_back_to_previous_live",
      message:
        "Recovered original live manuscript database after an interrupted restore replacement.",
    };
  }

  throw new Error(
    `Unresolved restore journal at ${journalPath}, and rollback snapshot ${journal.displacedOldPath} was missing.`,
  );
}
