import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { AppServiceError } from "../domain/errors.ts";
import { openDatabaseConnection, type DatabaseConnection } from "./connection.ts";
import { initializeDatabase } from "./migrations.ts";
import type { RestoreJournalRecoveryResult } from "./sqlite-snapshot.ts";

interface RuntimeState {
  connections: Map<string, DatabaseConnection>;
  initPromises: Map<string, Promise<void>>;
  recoveryNotices: Map<string, RestoreJournalRecoveryResult>;
  pausedDirectories: Set<string>;
}

const RUNTIME_KEY = Symbol.for("novel-studio.runtime.db");

function getRuntimeState(): RuntimeState {
  const g = globalThis as Record<symbol, RuntimeState | undefined>;
  if (!g[RUNTIME_KEY]) {
    g[RUNTIME_KEY] = {
      connections: new Map(),
      initPromises: new Map(),
      recoveryNotices: new Map(),
      pausedDirectories: new Set(),
    };
  }
  const state = g[RUNTIME_KEY]!;
  state.pausedDirectories ??= new Set();
  return state;
}

export function resolveDataDirectory(): string {
  const envDir = process.env.NOVEL_STUDIO_DATA_DIR?.trim();
  if (envDir && envDir.length > 0) {
    return resolve(envDir);
  }
  return resolve(join(process.cwd(), "data"));
}

export function resolveMigrationsDirectory(): string {
  const envMigrations = process.env.NOVEL_STUDIO_MIGRATIONS_DIR?.trim();
  if (envMigrations && envMigrations.length > 0) {
    return resolve(envMigrations);
  }
  return resolve(join(process.cwd(), "migrations"));
}

export async function getRuntimeDatabase(dataDirOverride?: string): Promise<DatabaseConnection> {
  const dataDir = dataDirOverride ? resolve(dataDirOverride) : resolveDataDirectory();
  const state = getRuntimeState();
  assertRuntimeAvailable(state, dataDir);

  const existing = state.connections.get(dataDir);
  if (existing && existing.sqlite.open && existsSync(existing.databasePath)) {
    return existing;
  }
  if (existing) {
    existing.close();
    state.connections.delete(dataDir);
  }

  let initPromise = state.initPromises.get(dataDir);
  if (!initPromise) {
    initPromise = (async () => {
      const result = await initializeDatabase(dataDir, resolveMigrationsDirectory());
      if (result.recovery.recovered) {
        state.recoveryNotices.set(dataDir, result.recovery);
      }
    })();
    state.initPromises.set(dataDir, initPromise);
  }

  try {
    await initPromise;
  } catch (error) {
    state.initPromises.delete(dataDir);
    throw error;
  }

  assertRuntimeAvailable(state, dataDir);
  const initialized = state.connections.get(dataDir);
  if (initialized?.sqlite.open) return initialized;
  const conn = openDatabaseConnection(dataDir);
  state.connections.set(dataDir, conn);
  return conn;
}

function assertRuntimeAvailable(state: RuntimeState, dataDir: string): void {
  if (state.pausedDirectories.has(dataDir)) {
    throw new AppServiceError({
      code: "SERVICE_UNAVAILABLE",
      status: 503,
      message: "Database restore is in progress. Try again when it finishes.",
      retryable: true,
    });
  }
}

export function pauseRuntimeDatabase(dataDirectory: string): () => void {
  const dataDir = resolve(dataDirectory);
  const state = getRuntimeState();
  assertRuntimeAvailable(state, dataDir);
  state.pausedDirectories.add(dataDir);
  return () => { state.pausedDirectories.delete(dataDir); };
}

export function closeRuntimeDatabase(dataDirOverride?: string): void {
  const state = getRuntimeState();
  if (dataDirOverride) {
    const dataDir = resolve(dataDirOverride);
    const conn = state.connections.get(dataDir);
    if (conn) {
      conn.close();
      state.connections.delete(dataDir);
    }
    state.initPromises.delete(dataDir);
    return;
  }

  for (const conn of state.connections.values()) {
    conn.close();
  }
  state.connections.clear();
  state.initPromises.clear();
}

export function getLastRecoveryNotice(dataDirOverride?: string): RestoreJournalRecoveryResult | null {
  const dataDir = dataDirOverride ? resolve(dataDirOverride) : resolveDataDirectory();
  return getRuntimeState().recoveryNotices.get(dataDir) ?? null;
}

export function clearLastRecoveryNotice(dataDirOverride?: string): void {
  const dataDir = dataDirOverride ? resolve(dataDirOverride) : resolveDataDirectory();
  getRuntimeState().recoveryNotices.delete(dataDir);
}
