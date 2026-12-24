import { createHash, randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from "node:fs";
import { join, resolve } from "node:path";
import Database from "better-sqlite3";
import { position, resolveSingularSlot } from "../../reference/temporal.mjs";
import { openDatabaseConnection } from "../db/connection.ts";
import {
  clearLastRecoveryNotice,
  closeRuntimeDatabase,
  getRuntimeDatabase,
  pauseRuntimeDatabase,
  resolveMigrationsDirectory,
} from "../db/runtime.ts";
import {
  computeFileSha256,
  copySqliteFilesIfPresent,
  createVerifiedOnlineSnapshot,
  moveSqliteFilesIfPresent,
  readAppliedMigrationsLedger,
  readMigrationsFromDirectory,
  readPendingRestoreJournal,
  removeSqliteSidecars,
  RESTORE_JOURNAL_FILENAME,
  STARTUP_LOCK_FILENAME,
  verifyDatabaseHealth,
  writeFileAtomically,
  type RestoreJournalRecord,
} from "../db/sqlite-snapshot.ts";
import {
  AppServiceError,
  badRequest,
  corruptArchive,
  incompatibleSchema,
  isAppServiceError,
  notFound,
  stateConflict,
} from "../domain/errors.ts";
import { assertValidOpaqueId } from "../domain/ids.ts";
import { createZipArchive, extractZipArchive, DEFAULT_MAX_ENTRY_BYTES, DEFAULT_MAX_TOTAL_UNCOMPRESSED_BYTES, type ZipLimits } from "../domain/zip.ts";
import { cancelActiveGenerations } from "./generation-service.ts";

export const BACKUP_FORMAT_VERSION = "novel-studio.backup.v1";
export const BACKUP_APP_NAME = "novel-studio";
export const BACKUP_APP_VERSION = "0.1.0";
export const MAX_BACKUP_ARCHIVE_BYTES = 50 * 1024 * 1024;
const VALIDATION_TTL_MS = 15 * 60 * 1000;

export const DEFAULT_RETENTION_POLICY = {
  keepDaily: 7,
  keepWeekly: 4,
  keepRecentSameDay: 8,
} as const;

export interface RetentionPolicy {
  keepDaily: number;
  keepWeekly: number;
  keepRecentSameDay?: number;
}

export interface BackupRecordCounts {
  projects: number;
  books: number;
  chapters: number;
  scenes: number;
  activeScenes: number;
  archivedScenes: number;
  sceneRevisions: number;
  entities: number;
  activeEntities: number;
  sceneEntities: number;
  canonVersions: number;
  canonHeads: number;
  contextPassages: number;
  entityAliases?: number;
  entityAttributes?: number;
  sceneBeats?: number;
  writingSessions?: number;
  snippets?: number;
  passageSources?: number;
  promptTemplates?: number;
}

export interface BackupProjectSummary {
  id: string;
  title: string;
  sceneCount: number;
  revisionCount: number;
  entityCount: number;
}

export interface BackupManifest {
  formatVersion: typeof BACKUP_FORMAT_VERSION;
  appName: typeof BACKUP_APP_NAME;
  appVersion: typeof BACKUP_APP_VERSION;
  createdAt: string;
  sqliteVersion: string;
  schemaMigrations: Array<{ version: string; checksum: string }>;
  files: {
    "novel-studio.sqlite": {
      sha256: string;
      sizeBytes: number;
    };
  };
  recordCounts: BackupRecordCounts;
  projects: BackupProjectSummary[];
  excludesSecretsAndCaches: true;
}

export interface BackupSummaryDto {
  backupId: string;
  kind: "manual" | "pre-restore";
  label: string;
  filename: string;
  createdAt: string;
  archiveSha256: string;
  databaseSha256: string;
  sizeBytes: number;
  manifest: BackupManifest;
}

export interface RestorePreviewDto {
  formatVersion: string;
  createdAt: string;
  archiveSha256: string;
  databaseSha256: string;
  compatible: true;
  migrations: Array<{ version: string; checksum: string }>;
  counts: BackupRecordCounts;
  projects: BackupProjectSummary[];
  ftsRebuilt: true;
  temporalCheckPassed: true;
}

export interface ValidateRestoreResult {
  validationId: string;
  archiveSha256: string;
  expiresAt: string;
  preview: RestorePreviewDto;
}

export interface CommitRestoreResult {
  restored: true;
  restoredAt: string;
  preRestoreBackup: BackupSummaryDto;
  preview: RestorePreviewDto;
}

interface StoredValidationMetadata {
  validationId: string;
  archiveSha256: string;
  candidateDatabaseSha256: string;
  createdAt: string;
  expiresAt: string;
  candidateDbPath: string;
  preview: RestorePreviewDto;
}

const VALID_BACKUP_ID_RE = /^bkp_[A-Za-z0-9._-]{4,120}$/;
const VALID_VALIDATION_ID_RE = /^val_[A-Za-z0-9._-]{4,120}$/;

const RESTORE_MUTEX_KEY = Symbol.for("novel-studio.recovery.mutex");

function getMutexMap(): Map<string, Promise<void>> {
  const g = globalThis as Record<symbol, Map<string, Promise<void>> | undefined>;
  if (!g[RESTORE_MUTEX_KEY]) {
    g[RESTORE_MUTEX_KEY] = new Map();
  }
  return g[RESTORE_MUTEX_KEY]!;
}

async function withDataDirLock<T>(dataDirectory: string, fn: () => Promise<T>): Promise<T> {
  const key = resolve(dataDirectory);
  const map = getMutexMap();
  const previous = map.get(key) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolveFn) => {
    release = resolveFn;
  });
  const chained = previous.then(() => gate);
  map.set(key, chained);

  await previous;
  try {
    return await fn();
  } finally {
    release();
    if (map.get(key) === chained) {
      map.delete(key);
    }
  }
}

function getBackupsDir(dataDirectory: string): string {
  return join(resolve(dataDirectory), "backups");
}

function getStagingRoot(dataDirectory: string): string {
  return join(resolve(dataDirectory), "restore-staging");
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function getIsoWeekKey(isoTimestamp: string): string {
  const parsed = new Date(isoTimestamp);
  const date = new Date(Date.UTC(parsed.getUTCFullYear(), parsed.getUTCMonth(), parsed.getUTCDate()));
  const dayNum = date.getUTCDay() || 7;
  date.setUTCDate(date.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(date.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(((date.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7);
  return `${date.getUTCFullYear()}-W${String(weekNo).padStart(2, "0")}`;
}

export function selectBackupIdsToPrune(
  backupsNewestFirst: ReadonlyArray<{ backupId: string; createdAt: string }>,
  policy: RetentionPolicy,
  alwaysKeepIds: ReadonlySet<string> = new Set(),
  referenceNow: Date = new Date(),
): string[] {
  const todayDayKey = referenceNow.toISOString().slice(0, 10);
  const keepRecentSameDay = policy.keepRecentSameDay ?? DEFAULT_RETENTION_POLICY.keepRecentSameDay;

  const keptDailyDays = new Set<string>();
  const keptWeeklyWeeks = new Set<string>();
  let todayKeptCount = 0;
  const toDelete: string[] = [];

  for (const item of backupsNewestFirst) {
    if (alwaysKeepIds.has(item.backupId)) {
      const dayKey = item.createdAt.slice(0, 10);
      keptDailyDays.add(dayKey);
      keptWeeklyWeeks.add(getIsoWeekKey(item.createdAt));
      if (dayKey === todayDayKey) todayKeptCount += 1;
      continue;
    }

    const dayKey = item.createdAt.slice(0, 10);
    const weekKey = getIsoWeekKey(item.createdAt);

    if (dayKey === todayDayKey && todayKeptCount < keepRecentSameDay) {
      todayKeptCount += 1;
      keptDailyDays.add(dayKey);
      keptWeeklyWeeks.add(weekKey);
      continue;
    }

    if (!keptDailyDays.has(dayKey) && keptDailyDays.size < policy.keepDaily) {
      keptDailyDays.add(dayKey);
      keptWeeklyWeeks.add(weekKey);
      continue;
    }

    if (!keptWeeklyWeeks.has(weekKey) && keptWeeklyWeeks.size < policy.keepWeekly) {
      keptWeeklyWeeks.add(weekKey);
      continue;
    }

    toDelete.push(item.backupId);
  }

  return toDelete;
}

function collectRecordCountsAndProjects(sqlite: Database.Database): {
  recordCounts: BackupRecordCounts;
  projects: BackupProjectSummary[];
} {
  const existingTables = new Set(
    sqlite
      .prepare("SELECT name FROM sqlite_schema WHERE type = 'table'")
      .pluck()
      .all() as string[],
  );
  const count = (sqlStr: string) =>
    (sqlite.prepare(sqlStr).get() as { count: number } | undefined)?.count ?? 0;
  const countIfTable = (table: string) =>
    existingTables.has(table) ? count(`SELECT COUNT(*) AS count FROM ${table}`) : undefined;

  const entityAliases = countIfTable("entity_aliases");
  const entityAttributes = countIfTable("entity_attributes");
  const sceneBeats = countIfTable("scene_beats");
  const writingSessions = countIfTable("writing_sessions");
  const snippets = countIfTable("snippets");
  const passageSources = countIfTable("passage_sources");
  const promptTemplates = countIfTable("prompt_templates");

  const recordCounts: BackupRecordCounts = {
    projects: count("SELECT COUNT(*) AS count FROM projects WHERE deleted_at IS NULL"),
    books: count("SELECT COUNT(*) AS count FROM books WHERE deleted_at IS NULL"),
    chapters: count("SELECT COUNT(*) AS count FROM chapters WHERE deleted_at IS NULL"),
    scenes: count("SELECT COUNT(*) AS count FROM scenes"),
    activeScenes: count("SELECT COUNT(*) AS count FROM scenes WHERE deleted_at IS NULL"),
    archivedScenes: count("SELECT COUNT(*) AS count FROM scenes WHERE deleted_at IS NOT NULL"),
    sceneRevisions: count("SELECT COUNT(*) AS count FROM scene_revisions"),
    entities: count("SELECT COUNT(*) AS count FROM entities"),
    activeEntities: count("SELECT COUNT(*) AS count FROM entities WHERE deleted_at IS NULL"),
    sceneEntities: count("SELECT COUNT(*) AS count FROM scene_entities"),
    canonVersions: count("SELECT COUNT(*) AS count FROM canon_versions"),
    canonHeads: count("SELECT COUNT(*) AS count FROM canon_heads"),
    contextPassages: count("SELECT COUNT(*) AS count FROM context_passages"),
    ...(entityAliases !== undefined ? { entityAliases } : {}),
    ...(entityAttributes !== undefined ? { entityAttributes } : {}),
    ...(sceneBeats !== undefined ? { sceneBeats } : {}),
    ...(writingSessions !== undefined ? { writingSessions } : {}),
    ...(snippets !== undefined ? { snippets } : {}),
    ...(passageSources !== undefined ? { passageSources } : {}),
    ...(promptTemplates !== undefined ? { promptTemplates } : {}),
  };

  const projectRows = sqlite
    .prepare("SELECT id, title FROM projects WHERE deleted_at IS NULL ORDER BY created_at ASC, id ASC")
    .all() as Array<{ id: string; title: string }>;

  const sceneCountStmt = sqlite.prepare("SELECT COUNT(*) AS count FROM scenes WHERE project_id = ?");
  const revCountStmt = sqlite.prepare("SELECT COUNT(*) AS count FROM scene_revisions WHERE project_id = ?");
  const entCountStmt = sqlite.prepare(
    "SELECT COUNT(*) AS count FROM entities WHERE project_id = ? AND deleted_at IS NULL",
  );

  const projects: BackupProjectSummary[] = projectRows.map((p) => ({
    id: p.id,
    title: p.title,
    sceneCount: (sceneCountStmt.get(p.id) as { count: number }).count,
    revisionCount: (revCountStmt.get(p.id) as { count: number }).count,
    entityCount: (entCountStmt.get(p.id) as { count: number }).count,
  }));

  return { recordCounts, projects };
}

function runCandidateTemporalInvariantCheck(): boolean {
  const facts = [
    {
      id: "restore_check_injury_none",
      kind: "state",
      temporalMode: "world",
      worldFrom: 1,
      worldTo: 10,
      revealFrom: position(1, "entry"),
      revealTo: null,
      audience: "public",
      lifecycle: "active",
      freshness: "valid",
      sourceCurrent: true,
      value: "NONE",
    },
    {
      id: "restore_check_injury_damaged",
      kind: "state",
      temporalMode: "world",
      worldFrom: 10,
      worldTo: null,
      revealFrom: position(10, "exit"),
      revealTo: null,
      audience: "public",
      lifecycle: "active",
      freshness: "valid",
      sourceCurrent: true,
      value: "DAMAGED",
    },
  ];
  const before = resolveSingularSlot(facts, {
    mode: "strict_pov",
    pov: "pov_check",
    world: 5,
    reader: position(5, "entry"),
  });
  const atEntry = resolveSingularSlot(facts, {
    mode: "strict_pov",
    pov: "pov_check",
    world: 10,
    reader: position(10, "entry"),
  });
  const atExit = resolveSingularSlot(facts, {
    mode: "strict_pov",
    pov: "pov_check",
    world: 10,
    reader: position(10, "exit"),
  });
  return (
    before.status === "resolved" &&
    before.value === "NONE" &&
    atEntry.status === "unknown" &&
    atExit.status === "resolved" &&
    atExit.value === "DAMAGED"
  );
}

function assertValidBackupManifest(raw: unknown): BackupManifest {
  if (!isPlainObject(raw)) {
    throw corruptArchive("Backup manifest must be a JSON object.");
  }
  if (raw.formatVersion !== BACKUP_FORMAT_VERSION) {
    throw incompatibleSchema(
      `Unsupported backup archive format "${String(raw.formatVersion ?? "unknown")}".`,
      { formatVersion: raw.formatVersion },
    );
  }
  if (typeof raw.createdAt !== "string" || typeof raw.sqliteVersion !== "string") {
    throw corruptArchive("Backup manifest is missing timestamp or sqliteVersion.");
  }
  if (!Array.isArray(raw.schemaMigrations) || raw.schemaMigrations.length === 0) {
    throw incompatibleSchema("Backup manifest is missing schemaMigrations.");
  }
  for (const m of raw.schemaMigrations) {
    if (!isPlainObject(m) || typeof m.version !== "string" || typeof m.checksum !== "string") {
      throw corruptArchive("Backup manifest schemaMigrations entry is malformed.");
    }
  }
  if (!isPlainObject(raw.files) || !isPlainObject(raw.files["novel-studio.sqlite"])) {
    throw corruptArchive("Backup manifest is missing novel-studio.sqlite file checksum metadata.");
  }
  const dbMeta = raw.files["novel-studio.sqlite"] as Record<string, unknown>;
  if (typeof dbMeta.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(dbMeta.sha256)) {
    throw corruptArchive("Backup manifest database sha256 checksum is invalid.");
  }
  if (typeof dbMeta.sizeBytes !== "number" || !Number.isInteger(dbMeta.sizeBytes) || dbMeta.sizeBytes <= 0) {
    throw corruptArchive("Backup manifest database sizeBytes is invalid.");
  }
  if (!isPlainObject(raw.recordCounts) || !Array.isArray(raw.projects)) {
    throw corruptArchive("Backup manifest is missing recordCounts or projects.");
  }
  return raw as unknown as BackupManifest;
}

function parseChecksumsFile(content: string): Map<string, string> {
  const result = new Map<string, string>();
  const lines = content
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  for (const line of lines) {
    const match = /^([0-9a-f]{64})\s+\*?(.+)$/.exec(line);
    if (!match) {
      throw corruptArchive("Malformed line in checksums.sha256.");
    }
    result.set(match[2], match[1]);
  }
  return result;
}

function verifyCandidateOwnershipAndLedger(
  candidateDb: Database.Database,
  manifest: BackupManifest,
  migrationsDir: string,
): void {
  const tables = candidateDb
    .prepare("SELECT name FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*'")
    .pluck()
    .all() as string[];
  if (!tables.includes("schema_migrations") || !tables.includes("projects") || !tables.includes("scenes")) {
    throw incompatibleSchema("Backup database is missing required Novel Studio schema tables.");
  }

  const localMigrations = readMigrationsFromDirectory(migrationsDir);
  const localMap = new Map(localMigrations.map((m) => [m.version, m.checksum]));

  for (const m of manifest.schemaMigrations) {
    const localChecksum = localMap.get(m.version);
    if (!localChecksum) {
      throw incompatibleSchema(
        `Backup requires unknown or newer schema migration "${m.version}".`,
        { migration: m.version },
      );
    }
    if (localChecksum !== m.checksum) {
      throw incompatibleSchema(
        `Schema migration checksum mismatch for "${m.version}".`,
        { migration: m.version },
      );
    }
  }

  const applied = readAppliedMigrationsLedger(candidateDb);
  if (applied.length === 0) {
    throw incompatibleSchema("Backup database has an empty migration ledger.");
  }
  for (let i = 0; i < applied.length; i += 1) {
    const expected = localMigrations[i];
    if (!expected || expected.version !== applied[i].version) {
      throw incompatibleSchema(
        `Backup migration history "${applied[i].version}" is incompatible with this version of Novel Studio.`,
        { migration: applied[i].version },
      );
    }
    if (expected.checksum !== applied[i].checksum) {
      throw incompatibleSchema(`Backup migration "${applied[i].version}" failed checksum verification.`);
    }
  }

  const manifestVersions = manifest.schemaMigrations.map((m) => m.version);
  const dbVersions = applied.map((a) => a.version);
  if (JSON.stringify(manifestVersions) !== JSON.stringify(dbVersions)) {
    throw corruptArchive("Backup manifest schemaMigrations do not match database ledger.");
  }

  verifyDatabaseHealth(candidateDb, "Backup candidate database");

  // Confirm every active project has a project_start anchor.
  const projectIds = candidateDb
    .prepare("SELECT id FROM projects WHERE deleted_at IS NULL")
    .pluck()
    .all() as string[];
  const hasStartStmt = candidateDb.prepare(
    "SELECT 1 FROM scene_boundaries WHERE project_id = ? AND kind = 'project_start'",
  );
  for (const projectId of projectIds) {
    if (!hasStartStmt.get(projectId)) {
      throw corruptArchive(`Backup project "${projectId}" is missing its project_start temporal boundary.`);
    }
  }

  // Confirm every scene's current_revision_id resolves cleanly within (scene_id, project_id) and has entry/exit anchors.
  const scenes = candidateDb
    .prepare("SELECT id, project_id, current_revision_id FROM scenes")
    .all() as Array<{ id: string; project_id: string; current_revision_id: string | null }>;
  const checkRevStmt = candidateDb.prepare(
    "SELECT 1 FROM scene_revisions WHERE id = ? AND scene_id = ? AND project_id = ?",
  );
  const countBoundaryStmt = candidateDb.prepare(
    "SELECT COUNT(*) AS count FROM scene_boundaries WHERE project_id = ? AND scene_id = ? AND kind IN ('entry', 'exit')",
  );
  for (const sc of scenes) {
    if (!sc.current_revision_id || !checkRevStmt.get(sc.current_revision_id, sc.id, sc.project_id)) {
      throw corruptArchive(`Backup scene "${sc.id}" has a missing or mismatched current_revision_id.`);
    }
    const bCount = (countBoundaryStmt.get(sc.project_id, sc.id) as { count: number }).count;
    if (bCount !== 2) {
      throw corruptArchive(`Backup scene "${sc.id}" is missing required entry/exit boundaries.`);
    }
  }

  const actual = collectRecordCountsAndProjects(candidateDb);
  const expectedCounts = manifest.recordCounts;
  const checkPairs: Array<readonly [keyof BackupRecordCounts, number | undefined, number | undefined]> = [
    ["projects", actual.recordCounts.projects, expectedCounts.projects],
    ["scenes", actual.recordCounts.scenes, expectedCounts.scenes],
    ["sceneRevisions", actual.recordCounts.sceneRevisions, expectedCounts.sceneRevisions],
    ["entities", actual.recordCounts.entities, expectedCounts.entities],
    ["sceneEntities", actual.recordCounts.sceneEntities, expectedCounts.sceneEntities],
    ...(typeof expectedCounts.entityAliases === "number"
      ? ([["entityAliases", actual.recordCounts.entityAliases, expectedCounts.entityAliases]] as const)
      : []),
    ...(typeof expectedCounts.entityAttributes === "number"
      ? ([["entityAttributes", actual.recordCounts.entityAttributes, expectedCounts.entityAttributes]] as const)
      : []),
    ...(typeof expectedCounts.sceneBeats === "number"
      ? ([["sceneBeats", actual.recordCounts.sceneBeats, expectedCounts.sceneBeats]] as const)
      : []),
    ...(typeof expectedCounts.writingSessions === "number"
      ? ([["writingSessions", actual.recordCounts.writingSessions, expectedCounts.writingSessions]] as const)
      : []),
    ...(typeof expectedCounts.snippets === "number"
      ? ([["snippets", actual.recordCounts.snippets, expectedCounts.snippets]] as const)
      : []),
    ...(typeof expectedCounts.passageSources === "number"
      ? ([["passageSources", actual.recordCounts.passageSources, expectedCounts.passageSources]] as const)
      : []),
    ...(typeof expectedCounts.promptTemplates === "number"
      ? ([["promptTemplates", actual.recordCounts.promptTemplates, expectedCounts.promptTemplates]] as const)
      : []),
  ];
  for (const [field, found, expected] of checkPairs) {
    if (found !== expected) {
      throw corruptArchive(
        `Backup manifest mismatch for ${field}: manifest recorded ${expected}, database has ${found}.`,
      );
    }
  }
}

interface BackupArchiveOptions {
  kind?: "manual" | "pre-restore";
  label?: string;
  now?: Date;
  migrationsDir?: string;
  retention?: RetentionPolicy;
  existingSqlite?: Database.Database;
}

export function createBackupArchive(dataDirectory: string, options: BackupArchiveOptions = {}) {
  return withDataDirLock(dataDirectory, () => createBackupArchiveUnlocked(dataDirectory, options));
}

async function createBackupArchiveUnlocked(
  dataDirectory: string,
  options: BackupArchiveOptions,
): Promise<{ backup: BackupSummaryDto; backups: BackupSummaryDto[] }> {
  const dir = resolve(dataDirectory);
  const backupsDir = getBackupsDir(dir);
  mkdirSync(backupsDir, { recursive: true });

  const now = options.now ?? new Date();
  const createdAt = now.toISOString();
  const backupId = `bkp_${now.toISOString().replace(/[:.]/g, "-")}_${randomUUID().slice(0, 8)}`;
  const kind = options.kind ?? "manual";
  const label =
    typeof options.label === "string" && options.label.trim().length > 0
      ? options.label.trim().slice(0, 120)
      : kind === "pre-restore"
        ? "Pre-restore automatic backup"
        : "Manual snapshot backup";

  const sourceSqlite = options.existingSqlite ?? (await getRuntimeDatabase(dir)).sqlite;
  const tempSnapshotPath = join(backupsDir, `.snapshot-${backupId}.sqlite`);

  try {
    const snapshotInfo = await createVerifiedOnlineSnapshot(
      sourceSqlite,
      tempSnapshotPath,
      "Online SQLite backup snapshot",
      { sanitizeForPortableBackup: true },
    );

    const snapshotDb = new Database(tempSnapshotPath, { readonly: true, fileMustExist: true });
    let metadata: { schemaMigrations: Array<{ version: string; checksum: string }>; recordCounts: BackupRecordCounts; projects: BackupProjectSummary[] };
    try {
      metadata = {
        schemaMigrations: readAppliedMigrationsLedger(snapshotDb).map(({ version, checksum }) => ({ version, checksum })),
        ...collectRecordCountsAndProjects(snapshotDb),
      };
    } finally {
      snapshotDb.close();
    }

    const snapshotBytes = readFileSync(tempSnapshotPath);
    const manifest: BackupManifest = {
      formatVersion: BACKUP_FORMAT_VERSION,
      appName: BACKUP_APP_NAME,
      appVersion: BACKUP_APP_VERSION,
      createdAt,
      sqliteVersion: snapshotInfo.sqliteVersion,
      schemaMigrations: metadata.schemaMigrations,
      files: {
        "novel-studio.sqlite": {
          sha256: snapshotInfo.databaseSha256,
          sizeBytes: snapshotInfo.sizeBytes,
        },
      },
      recordCounts: metadata.recordCounts,
      projects: metadata.projects,
      excludesSecretsAndCaches: true,
    };

    const manifestBuffer = Buffer.from(JSON.stringify(manifest, null, 2), "utf8");
    const manifestSha256 = createHash("sha256").update(manifestBuffer).digest("hex");
    const checksumsText = [
      `${manifestSha256} *manifest.json`,
      `${snapshotInfo.databaseSha256} *novel-studio.sqlite`,
      "",
    ].join("\n");
    const checksumsBuffer = Buffer.from(checksumsText, "utf8");

    const totalBytes = snapshotBytes.length + manifestBuffer.length + checksumsBuffer.length;
    if (snapshotBytes.length > DEFAULT_MAX_ENTRY_BYTES || totalBytes > DEFAULT_MAX_TOTAL_UNCOMPRESSED_BYTES) {
      throw badRequest("Backup is too large to restore. Export your project before continuing.");
    }
    const archiveBuffer = createZipArchive(
      [
        { name: "manifest.json", data: manifestBuffer },
        { name: "novel-studio.sqlite", data: snapshotBytes },
        { name: "checksums.sha256", data: checksumsBuffer },
      ],
      now,
    );
    if (archiveBuffer.length > MAX_BACKUP_ARCHIVE_BYTES) {
      throw badRequest("Backup archive is too large to restore. Export your project before continuing.");
    }

    const archiveSha256 = createHash("sha256").update(archiveBuffer).digest("hex");
    const filename = `${backupId}.zip`;
    const zipPath = join(backupsDir, filename);
    const metaPath = join(backupsDir, `${backupId}.meta.json`);

    const summary: BackupSummaryDto = {
      backupId,
      kind,
      label,
      filename,
      createdAt,
      archiveSha256,
      databaseSha256: snapshotInfo.databaseSha256,
      sizeBytes: archiveBuffer.length,
      manifest,
    };

    writeFileAtomically(zipPath, archiveBuffer);
    writeFileAtomically(metaPath, JSON.stringify(summary, null, 2));

    const retention = options.retention ?? DEFAULT_RETENTION_POLICY;
    const allCurrent = listBackups(dir).backups;
    const journal = readPendingRestoreJournal(dir);
    const preserve = new Set<string>([backupId]);
    if (journal?.preRestoreBackupId) {
      preserve.add(journal.preRestoreBackupId);
    }
    const pruneIds = selectBackupIdsToPrune(allCurrent, retention, preserve, now);
    for (const pruneId of pruneIds) {
      rmSync(join(backupsDir, `${pruneId}.zip`), { force: true });
      rmSync(join(backupsDir, `${pruneId}.meta.json`), { force: true });
    }

    return {
      backup: summary,
      backups: listBackups(dir).backups,
    };
  } finally {
    rmSync(tempSnapshotPath, { force: true });
    removeSqliteSidecars(tempSnapshotPath);
  }
}

export function listBackups(dataDirectory: string): {
  backups: BackupSummaryDto[];
  retentionPolicy: { keepDaily: number; keepWeekly: number };
  storageWarning: string;
  pendingRecoveryJournal: RestoreJournalRecord | null;
} {
  const dir = resolve(dataDirectory);
  const backupsDir = getBackupsDir(dir);
  const backups: BackupSummaryDto[] = [];

  if (existsSync(backupsDir)) {
    const files = readdirSync(backupsDir).filter((f) => f.endsWith(".meta.json"));
    for (const file of files) {
      try {
        const parsed = JSON.parse(readFileSync(join(backupsDir, file), "utf8")) as BackupSummaryDto;
        if (
          typeof parsed.backupId === "string" &&
          VALID_BACKUP_ID_RE.test(parsed.backupId) &&
          existsSync(join(backupsDir, `${parsed.backupId}.zip`))
        ) {
          backups.push(parsed);
        }
      } catch {
        // Ignore unreadable/incomplete metadata files.
      }
    }
  }

  backups.sort((a, b) => b.createdAt.localeCompare(a.createdAt, "en") || b.backupId.localeCompare(a.backupId, "en"));

  return {
    backups,
    retentionPolicy: {
      keepDaily: DEFAULT_RETENTION_POLICY.keepDaily,
      keepWeekly: DEFAULT_RETENTION_POLICY.keepWeekly,
    },
    storageWarning:
      "Local backup archives are saved on this computer's disk and do not protect against hardware drive loss. Download copies to external storage.",
    pendingRecoveryJournal: readPendingRestoreJournal(dir),
  };
}

export function readBackupArchiveFile(
  dataDirectory: string,
  backupIdInput: unknown,
): {
  summary: BackupSummaryDto;
  buffer: Buffer;
} {
  const backupId = assertValidOpaqueId(backupIdInput, "backupId");
  if (!VALID_BACKUP_ID_RE.test(backupId)) {
    throw badRequest("Invalid backup identifier format.");
  }
  const backupsDir = getBackupsDir(dataDirectory);
  const zipPath = resolve(backupsDir, `${backupId}.zip`);
  const metaPath = resolve(backupsDir, `${backupId}.meta.json`);
  if (!zipPath.startsWith(backupsDir) || !existsSync(zipPath) || !existsSync(metaPath)) {
    throw notFound("Backup archive was not found.", { backupId });
  }
  const summary = JSON.parse(readFileSync(metaPath, "utf8")) as BackupSummaryDto;
  const buffer = readFileSync(zipPath);
  const actualSha = createHash("sha256").update(buffer).digest("hex");
  if (actualSha !== summary.archiveSha256) {
    throw corruptArchive("Stored backup archive failed SHA-256 verification.", { backupId });
  }
  return { summary, buffer };
}

function cleanupExpiredStagingDirs(stagingRoot: string, preserveValidationId?: string): void {
  if (!existsSync(stagingRoot)) return;
  const now = Date.now();
  for (const name of readdirSync(stagingRoot)) {
    if (name === preserveValidationId) continue;
    const entryDir = join(stagingRoot, name);
    const metaPath = join(entryDir, "validation.json");
    try {
      if (!existsSync(metaPath)) {
        const stat = statSync(entryDir);
        if (now - stat.mtimeMs > VALIDATION_TTL_MS) {
          rmSync(entryDir, { recursive: true, force: true });
        }
        continue;
      }
      const meta = JSON.parse(readFileSync(metaPath, "utf8")) as StoredValidationMetadata;
      if (Date.parse(meta.expiresAt) < now) {
        rmSync(entryDir, { recursive: true, force: true });
      }
    } catch {
      // Ignore concurrent directory reads.
    }
  }
}

export function validateRestoreArchive(
  dataDirectory: string,
  archiveBuffer: Buffer,
  options: { migrationsDir?: string; zipLimits?: ZipLimits } = {},
): ValidateRestoreResult {
  const dir = resolve(dataDirectory);
  const migrationsDir = options.migrationsDir ?? resolveMigrationsDirectory();
  const stagingRoot = getStagingRoot(dir);
  mkdirSync(stagingRoot, { recursive: true });

  const activeJournal = readPendingRestoreJournal(dir);
  cleanupExpiredStagingDirs(stagingRoot, activeJournal?.validationId);

  const archiveSha256 = createHash("sha256").update(archiveBuffer).digest("hex");
  const files = extractZipArchive(archiveBuffer, {
    maxArchiveBytes: MAX_BACKUP_ARCHIVE_BYTES,
    maxEntries: 16,
    allowDirectories: false,
    ...options.zipLimits,
  });

  const allowedNames = new Set(["manifest.json", "novel-studio.sqlite", "checksums.sha256"]);
  for (const name of files.keys()) {
    if (!allowedNames.has(name)) {
      throw corruptArchive(`Unexpected file "${name}" inside backup archive.`);
    }
  }

  const manifestBytes = files.get("manifest.json");
  const sqliteBytes = files.get("novel-studio.sqlite");
  const checksumsBytes = files.get("checksums.sha256");
  if (!manifestBytes || !sqliteBytes || !checksumsBytes) {
    throw corruptArchive("Backup archive is missing manifest.json, novel-studio.sqlite, or checksums.sha256.");
  }

  let parsedManifestRaw: unknown;
  try {
    parsedManifestRaw = JSON.parse(manifestBytes.toString("utf8"));
  } catch {
    throw corruptArchive("Backup manifest.json is not valid JSON.");
  }
  const manifest = assertValidBackupManifest(parsedManifestRaw);

  const manifestSha = createHash("sha256").update(manifestBytes).digest("hex");
  const sqliteSha = createHash("sha256").update(sqliteBytes).digest("hex");
  if (sqliteBytes.length !== manifest.files["novel-studio.sqlite"].sizeBytes) {
    throw corruptArchive("Backup database byte size does not match manifest.");
  }
  if (sqliteSha !== manifest.files["novel-studio.sqlite"].sha256) {
    throw corruptArchive("Backup database SHA-256 checksum does not match manifest.");
  }

  const checksumMap = parseChecksumsFile(checksumsBytes.toString("utf8"));
  if (checksumMap.get("manifest.json") !== manifestSha || checksumMap.get("novel-studio.sqlite") !== sqliteSha) {
    throw corruptArchive("checksums.sha256 does not match archive contents.");
  }

  const validationId = `val_${randomUUID()}`;
  const validationDir = join(stagingRoot, validationId);
  mkdirSync(validationDir, { recursive: true });
  const candidateDbPath = join(validationDir, "candidate.sqlite");

  try {
    writeFileAtomically(candidateDbPath, sqliteBytes);

    const candidateDb = new Database(candidateDbPath, { fileMustExist: true });
    try {
      candidateDb.pragma("foreign_keys = ON");
      candidateDb.pragma("busy_timeout = 5000");
      candidateDb.pragma("journal_mode = DELETE");
      candidateDb.pragma("synchronous = FULL");

      verifyCandidateOwnershipAndLedger(candidateDb, manifest, migrationsDir);

      // Rebuild FTS from authoritative context_passages rows
      candidateDb.exec(`
        DELETE FROM context_passages_fts;
        INSERT INTO context_passages_fts(passage_id, text)
        SELECT id, text FROM context_passages;
      `);

      verifyDatabaseHealth(candidateDb, "Candidate after FTS rebuild");
    } finally {
      if (candidateDb.open) {
        candidateDb.close();
      }
    }
    removeSqliteSidecars(candidateDbPath);

    const temporalPassed = runCandidateTemporalInvariantCheck();
    if (!temporalPassed) {
      throw new AppServiceError({
        code: "INTERNAL_ERROR",
        status: 500,
        message: "Temporal invariant check failed against restore staging runtime.",
      });
    }

    const candidateDatabaseSha256 = computeFileSha256(candidateDbPath);
    const createdAt = new Date().toISOString();
    const expiresAt = new Date(Date.now() + VALIDATION_TTL_MS).toISOString();
    const preview: RestorePreviewDto = {
      formatVersion: manifest.formatVersion,
      createdAt: manifest.createdAt,
      archiveSha256,
      databaseSha256: manifest.files["novel-studio.sqlite"].sha256,
      compatible: true,
      migrations: manifest.schemaMigrations,
      counts: manifest.recordCounts,
      projects: manifest.projects,
      ftsRebuilt: true,
      temporalCheckPassed: true,
    };

    const storedMeta: StoredValidationMetadata = {
      validationId,
      archiveSha256,
      candidateDatabaseSha256,
      createdAt,
      expiresAt,
      candidateDbPath,
      preview,
    };
    writeFileAtomically(join(validationDir, "validation.json"), JSON.stringify(storedMeta, null, 2));

    return {
      validationId,
      archiveSha256,
      expiresAt,
      preview,
    };
  } catch (err) {
    rmSync(validationDir, { recursive: true, force: true });
    throw err;
  }
}

export async function commitStagedRestore(
  dataDirectory: string,
  input: {
    validationId: unknown;
    archiveSha256: unknown;
    confirm: unknown;
  },
  options: {
    migrationsDir?: string;
    retention?: RetentionPolicy;
    closeAdditionalHandles?: () => void;
    simulateFailureAfterDisplace?: () => void;
    simulateFailureBeforeVerify?: () => void;
  } = {},
): Promise<CommitRestoreResult> {
  const dir = resolve(dataDirectory);
  const migrationsDir = options.migrationsDir ?? resolveMigrationsDirectory();

  const validationId = assertValidOpaqueId(input.validationId, "validationId");
  if (!VALID_VALIDATION_ID_RE.test(validationId)) {
    throw badRequest("Invalid restore validationId format.");
  }
  if (typeof input.archiveSha256 !== "string" || !/^[0-9a-f]{64}$/.test(input.archiveSha256)) {
    throw badRequest("archiveSha256 must be a 64-character lowercase SHA-256 hex digest.");
  }
  if (input.confirm !== true) {
    throw badRequest("Explicit author confirmation (confirm: true) is required to commit a database restore.");
  }

  return withDataDirLock(dir, async () => {
    const validationDir = join(getStagingRoot(dir), validationId);
    const metaPath = join(validationDir, "validation.json");
    if (!existsSync(metaPath)) {
      throw notFound("Staged restore validation was not found or has expired.", { validationId });
    }

    const meta = JSON.parse(readFileSync(metaPath, "utf8")) as StoredValidationMetadata;
    if (Date.now() > Date.parse(meta.expiresAt)) {
      rmSync(validationDir, { recursive: true, force: true });
      throw stateConflict("Staged restore validation has expired. Re-validate the backup archive.");
    }
    if (meta.archiveSha256 !== input.archiveSha256) {
      throw stateConflict("archiveSha256 does not match the staged validation archive.");
    }
    if (!existsSync(meta.candidateDbPath)) {
      throw notFound("Staged candidate database file is missing.", { validationId });
    }
    if (computeFileSha256(meta.candidateDbPath) !== meta.candidateDatabaseSha256) {
      throw corruptArchive("Staged candidate database changed unexpectedly after validation.");
    }

    const liveConn = await getRuntimeDatabase(dir);

    let resultPayload: {
      preRestoreBackup: BackupSummaryDto;
      preview: RestorePreviewDto;
    };

    const lock = new Database(join(dir, STARTUP_LOCK_FILENAME), { timeout: 5000 });
    const resumeDatabase = pauseRuntimeDatabase(dir);
    try {
      lock.exec("BEGIN IMMEDIATE");
      cancelActiveGenerations(liveConn.sqlite);

      // Step 1: Take verified pre-restore backup while live DB is cleanly connected.
      const preRestore = await createBackupArchiveUnlocked(dir, {
        kind: "pre-restore",
        label: `Pre-restore backup before ${validationId}`,
        migrationsDir,
        retention: options.retention,
        existingSqlite: liveConn.sqlite,
      });

      const liveDbPath = join(dir, "novel-studio.sqlite");
      const displacedOldPath = join(validationDir, "previous-live.sqlite");
      const journalPath = join(dir, RESTORE_JOURNAL_FILENAME);

      const writeJournal = (status: RestoreJournalRecord["status"]) => {
        const record: RestoreJournalRecord = {
          validationId,
          status,
          startedAt: new Date().toISOString(),
          liveDbPath,
          candidateDbPath: meta.candidateDbPath,
          displacedOldPath,
          preRestoreBackupId: preRestore.backup.backupId,
          preRestoreArchivePath: join(getBackupsDir(dir), preRestore.backup.filename),
          expectedDatabaseSha256: meta.candidateDatabaseSha256,
        };
        writeFileAtomically(journalPath, JSON.stringify(record, null, 2));
      };

      writeJournal("prepared");

      // Step 2: Close all active SQLite handles (mandatory before replacing files on Windows).
      closeRuntimeDatabase(dir);
      options.closeAdditionalHandles?.();

      let displacedLive = false;
      try {
        // Step 3: Move current live DB + WAL/SHM sidecars out safely inside same NTFS volume.
        moveSqliteFilesIfPresent(liveDbPath, displacedOldPath);
        displacedLive = true;
        writeJournal("replacing");

        options.simulateFailureAfterDisplace?.();

        // Step 4: Copy verified candidate into a temporary sibling, swap onto liveDbPath.
        const tempTarget = join(dir, `.restore-target-${validationId}.sqlite`);
        copySqliteFilesIfPresent(meta.candidateDbPath, tempTarget);
        removeSqliteSidecars(liveDbPath);
        moveSqliteFilesIfPresent(tempTarget, liveDbPath);

        writeJournal("verifying");
        options.simulateFailureBeforeVerify?.();

        // Step 5: Reopen restored DB, re-verify integrity & migrations, and cancel any queued jobs.
        const reopened = openDatabaseConnection(dir);
        try {
          verifyCandidateOwnershipAndLedger(
            reopened.sqlite,
            {
              formatVersion: BACKUP_FORMAT_VERSION,
              appName: BACKUP_APP_NAME,
              appVersion: BACKUP_APP_VERSION,
              createdAt: meta.preview.createdAt,
              sqliteVersion: "",
              schemaMigrations: meta.preview.migrations,
              files: {
                "novel-studio.sqlite": {
                  sha256: meta.preview.databaseSha256,
                  sizeBytes: statSync(liveDbPath).size,
                },
              },
              recordCounts: meta.preview.counts,
              projects: meta.preview.projects,
              excludesSecretsAndCaches: true,
            },
            migrationsDir,
          );
          reopened.sqlite
            .prepare("UPDATE extraction_runs SET status = 'cancelled' WHERE status IN ('queued', 'running')")
            .run();
          reopened.sqlite
            .prepare("UPDATE ai_runs SET status = 'cancelled' WHERE status IN ('queued', 'running')")
            .run();
        } finally {
          reopened.close();
        }

        // Clean journal and temporary validation folder (keep pre-restore backup archive!)
        rmSync(journalPath, { force: true });
        rmSync(validationDir, { recursive: true, force: true });

        resultPayload = {
          preRestoreBackup: preRestore.backup,
          preview: meta.preview,
        };
      } catch (err) {
        closeRuntimeDatabase(dir);
        options.closeAdditionalHandles?.();

        if (displacedLive && existsSync(displacedOldPath)) {
          removeSqliteSidecars(liveDbPath);
          moveSqliteFilesIfPresent(displacedOldPath, liveDbPath);
          const verifyOriginal = openDatabaseConnection(dir);
          try {
            verifyDatabaseHealth(verifyOriginal.sqlite, "Rolled-back original live database");
          } finally {
            verifyOriginal.close();
          }
        }

        rmSync(journalPath, { force: true });
        rmSync(join(dir, `.restore-target-${validationId}.sqlite`), { force: true });

        if (isAppServiceError(err)) {
          throw new AppServiceError({
            code: err.code,
            status: err.status,
            message: `${err.message} Original database was restored intact.`,
            details: {
              ...err.details,
              rolledBackToOriginal: true,
              preRestoreBackupId: preRestore.backup.backupId,
            },
            cause: err,
          });
        }
        throw new AppServiceError({
          code: "INTERNAL_ERROR",
          status: 500,
          message: `Restore replacement failed and was rolled back to the preserved original database: ${
            err instanceof Error ? err.message : String(err)
          }`,
          details: {
            rolledBackToOriginal: true,
            preRestoreBackupId: preRestore.backup.backupId,
          },
          cause: err,
        });
      }
    } finally {
      try {
        if (lock.open) lock.close();
      } finally {
        resumeDatabase();
      }
    }

    // Re-open runtime connection cleanly outside the startup lock.
    await getRuntimeDatabase(dir);
    clearLastRecoveryNotice(dir);

    return {
      restored: true,
      restoredAt: new Date().toISOString(),
      preRestoreBackup: resultPayload.preRestoreBackup,
      preview: resultPayload.preview,
    };
  });
}
