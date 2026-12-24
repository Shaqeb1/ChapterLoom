import { join, resolve } from "node:path";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import * as schema from "../../reference/schema.ts";

export type AppDrizzleDb = ReturnType<typeof drizzle<typeof schema>>;

export interface DatabaseConnection {
  sqlite: Database.Database;
  db: AppDrizzleDb;
  dataDirectory: string;
  databasePath: string;
  close: () => void;
}

export function configureDatabasePragmas(sqlite: Database.Database): void {
  sqlite.pragma("foreign_keys = ON");
  sqlite.pragma("busy_timeout = 5000");
  const journalMode = sqlite.pragma("journal_mode = WAL", { simple: true });
  if (journalMode !== "wal") {
    throw new Error(`Expected SQLite WAL journal_mode, received ${String(journalMode)}.`);
  }
  sqlite.pragma("synchronous = FULL");

  const foreignKeys = sqlite.pragma("foreign_keys", { simple: true });
  if (foreignKeys !== 1) {
    throw new Error("SQLite foreign_keys enforcement could not be enabled.");
  }
}

export function openDatabaseConnection(dataDirectory: string): DatabaseConnection {
  const resolvedDir = resolve(dataDirectory);
  const databasePath = join(resolvedDir, "novel-studio.sqlite");
  const sqlite = new Database(databasePath, { fileMustExist: true });
  try {
    configureDatabasePragmas(sqlite);
    const db = drizzle(sqlite, { schema });
    return {
      sqlite,
      db,
      dataDirectory: resolvedDir,
      databasePath,
      close: () => {
        if (sqlite.open) {
          sqlite.close();
        }
      },
    };
  } catch (error) {
    if (sqlite.open) {
      sqlite.close();
    }
    throw error;
  }
}

export function runImmediateTransaction<T>(
  sqlite: Database.Database,
  work: () => T,
  maxBusyRetries = 3,
): T {
  const tx = sqlite.transaction(work);
  for (let attempt = 0; ; attempt += 1) {
    try {
      return tx.immediate();
    } catch (error) {
      const isBusy =
        error instanceof Database.SqliteError &&
        (error.code === "SQLITE_BUSY" || error.code === "SQLITE_BUSY_SNAPSHOT");
      if (!isBusy || attempt >= maxBusyRetries) {
        throw error;
      }
      // Yield synchronously briefly using Atomics.wait when available on a local Int32Array.
      const sleeper = new Int32Array(new SharedArrayBuffer(4));
      Atomics.wait(sleeper, 0, 0, 15 * (attempt + 1));
    }
  }
}
