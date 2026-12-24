"use client";

import React, { useCallback, useEffect, useState } from "react";
import type {
  BackupSummaryDto,
  CommitRestoreResult,
  ValidateRestoreResult,
} from "../services/recovery-service.ts";

interface BackupsListResponse {
  backups: BackupSummaryDto[];
  retentionPolicy: { keepDaily: number; keepWeekly: number };
  storageWarning: string;
}

export interface ImportCommittedInfo {
  projectId: string;
  firstSceneId: string | null;
  createdChapters: number;
  createdScenes: number;
}

export interface RecoveryPanelProps {
  projectId: string | null;
  projectTitle: string | null;
  csrfToken: string | null;
  disabled: boolean;
  onBeforeRestore: () => Promise<void>;
  onRestoreCommitted: (result: CommitRestoreResult) => Promise<void>;
  onImportCommitted?: (result: ImportCommittedInfo) => Promise<void>;
  onRestoreFinished: () => void;
  onStatus: (message: string) => void;
  onError: (message: string) => void;
  onClose: () => void;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

async function parseApiError(res: Response): Promise<string> {
  try {
    const body = (await res.json()) as { error?: { code?: string; message?: string } };
    if (body.error?.code && body.error?.message) {
      return `${body.error.code}: ${body.error.message}`;
    }
    return body.error?.message ?? `Request failed (${res.status}).`;
  } catch {
    return `Request failed (${res.status}).`;
  }
}

const recoveryViews = [["exports", "Exports"], ["backups", "Backups"], ["restore", "Restore"]] as const;
type RecoveryView = typeof recoveryViews[number][0];

export function RecoveryPanel({
  projectId,
  projectTitle,
  csrfToken,
  disabled,
  onBeforeRestore,
  onRestoreCommitted,
  onImportCommitted,
  onRestoreFinished,
  onStatus,
  onError,
  onClose,
}: RecoveryPanelProps) {
  const [view, setView] = useState<RecoveryView>("exports");
  const [mounted, setMounted] = useState(false);
  const [backups, setBackups] = useState<BackupSummaryDto[]>([]);
  const [storageWarning, setStorageWarning] = useState<string>(
    "Local snapshot backups live on this computer's disk and do not protect against drive loss. Download copies to external storage.",
  );
  const [retentionPolicy, setRetentionPolicy] = useState<{ keepDaily: number; keepWeekly: number }>({
    keepDaily: 7,
    keepWeekly: 4,
  });
  const [backupLabel, setBackupLabel] = useState<string>("");
  const [loadingBackups, setLoadingBackups] = useState<boolean>(false);
  const [creatingBackup, setCreatingBackup] = useState<boolean>(false);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [validatingRestore, setValidatingRestore] = useState<boolean>(false);
  const [committingRestore, setCommittingRestore] = useState<boolean>(false);
  const [stagedValidation, setStagedValidation] = useState<ValidateRestoreResult | null>(null);
  const [restoreError, setRestoreError] = useState<string | null>(null);
  const [includeNotesInMarkdown, setIncludeNotesInMarkdown] = useState<boolean>(false);
  const [importFile, setImportFile] = useState<{ filename: string; contentBase64: string } | null>(null);
  const [importHeadingMode, setImportHeadingMode] = useState<"h1_chapter_h2_scene" | "h1_scene">("h1_chapter_h2_scene");
  const [importPreview, setImportPreview] = useState<{
    totalScenes: number;
    totalWords: number;
    chapters: Array<{ title: string; scenes: Array<{ title: string; wordCount: number }> }>;
  } | null>(null);
  const [importing, setImporting] = useState(false);

  useEffect(() => {
    setMounted(true);
  }, []);

  const fetchBackups = useCallback(async () => {
    if (!csrfToken) return;
    setLoadingBackups(true);
    try {
      const res = await fetch("/api/v1/backups", { method: "GET", cache: "no-store" });
      if (!res.ok) throw new Error(await parseApiError(res));
      const payload = (await res.json()) as BackupsListResponse;
      setBackups(payload.backups);
      setRetentionPolicy(payload.retentionPolicy);
      setStorageWarning(payload.storageWarning);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to load local backups.");
    } finally {
      setLoadingBackups(false);
    }
  }, [csrfToken, onError]);

  useEffect(() => {
    void fetchBackups();
  }, [fetchBackups]);

  const handleCreateBackup = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!csrfToken) return;
    setRestoreError(null);
    setCreatingBackup(true);
    try {
      const trimmedLabel = backupLabel.trim();
      const res = await fetch("/api/v1/backups", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-CSRF-Token": csrfToken,
        },
        body: JSON.stringify(trimmedLabel ? { label: trimmedLabel } : {}),
      });
      if (!res.ok) throw new Error(await parseApiError(res));
      const payload = (await res.json()) as { backup: BackupSummaryDto; backups: BackupSummaryDto[] };
      setBackups(payload.backups);
      setBackupLabel("");
      onStatus(`Created verified SQLite backup (${payload.backup.backupId})`);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to create SQLite backup.");
    } finally {
      setCreatingBackup(false);
    }
  };

  const submitArchiveForValidation = async (archiveBlob: Blob, filename: string) => {
    if (!csrfToken) return;
    setRestoreError(null);
    setStagedValidation(null);
    setValidatingRestore(true);
    try {
      const formData = new FormData();
      formData.append("archive", archiveBlob, filename);
      const res = await fetch("/api/v1/restore/validate", {
        method: "POST",
        headers: {
          "X-CSRF-Token": csrfToken,
        },
        body: formData,
      });
      if (!res.ok) {
        const message = await parseApiError(res);
        setRestoreError(message);
        return;
      }
      const validation = (await res.json()) as ValidateRestoreResult;
      setStagedValidation(validation);
      onStatus(`Validated backup candidate (${validation.preview.counts.scenes} scenes)`);
    } catch (err) {
      setRestoreError(err instanceof Error ? err.message : "Backup validation failed.");
    } finally {
      setValidatingRestore(false);
    }
  };

  const handleValidateSelectedFile = async () => {
    if (!selectedFile) {
      setRestoreError("Choose a .zip backup archive first.");
      return;
    }
    await submitArchiveForValidation(selectedFile, selectedFile.name);
  };

  const handleValidateLocalBackup = async (backup: BackupSummaryDto) => {
    setView("restore");
    setStagedValidation(null);
    setRestoreError(null);
    setValidatingRestore(true);
    try {
      const downloadRes = await fetch(`/api/v1/backups/${encodeURIComponent(backup.backupId)}/download`, {
        method: "GET",
        cache: "no-store",
      });
      if (!downloadRes.ok) {
        setRestoreError(await parseApiError(downloadRes));
        return;
      }
      const blob = await downloadRes.blob();
      await submitArchiveForValidation(blob, backup.filename);
    } catch (err) {
      setRestoreError(err instanceof Error ? err.message : "Could not stage local backup.");
    } finally {
      setValidatingRestore(false);
    }
  };

  const handleConfirmRestore = async () => {
    if (!csrfToken || !stagedValidation) return;
    setRestoreError(null);
    setCommittingRestore(true);
    try {
      await onBeforeRestore();
      const res = await fetch("/api/v1/restore/commit", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-CSRF-Token": csrfToken,
        },
        body: JSON.stringify({
          validationId: stagedValidation.validationId,
          archiveSha256: stagedValidation.archiveSha256,
          confirm: true,
        }),
      });
      if (!res.ok) {
        const message = await parseApiError(res);
        setRestoreError(message);
        return;
      }
      const committed = (await res.json()) as CommitRestoreResult;
      setStagedValidation(null);
      setSelectedFile(null);
      await onRestoreCommitted(committed);
      await fetchBackups();
    } catch (err) {
      setRestoreError(err instanceof Error ? err.message : "Restore replacement failed.");
    } finally {
      setCommittingRestore(false);
      onRestoreFinished();
    }
  };

  const isBusy = disabled || creatingBackup || validatingRestore || committingRestore;

  return (
    <section
      id="workspace-recovery"
      aria-label="Export, Backup, and Restore"
      data-testid="recovery-panel"
      className="studio-recovery mx-auto mt-4 max-w-7xl px-4 sm:px-6"
    >
      <div className="studio-library">
        <header className="studio-panel-head">
          <div>
            <h2>Recovery</h2>
            <p>Export your project, back up the local database, or validate an archive before restoring it.</p>
          </div>
          <button
            type="button"
            data-testid="close-recovery-panel"
            onClick={onClose}
            className="rounded border border-[var(--border-strong)] bg-[var(--surface-paper)] px-2.5 py-1 text-xs font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-hover)]"
          >
            Close
          </button>
        </header>

        <div role="group" aria-label="Recovery views" className="studio-filters">
          {recoveryViews.map(([value, label]) => <button key={value} type="button"
            aria-pressed={view === value} aria-controls={`recovery-${value}`} onClick={() => setView(value)}>{label}</button>)}
        </div>
        <div>
          <div id="recovery-exports" hidden={view !== "exports"} className="studio-card space-y-3">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-[var(--ink-secondary)]">
              Project Exports
            </h3>
            <p className="text-xs text-[var(--ink-muted)]">
              Active project:{" "}
              <span className="font-medium text-[var(--ink-primary)]">{projectTitle ?? "No active project"}</span>
            </p>
            <p className="text-[11px] text-[var(--ink-muted)]">
              Markdown exports active books, chapters, and scenes in reading order without internal notes, scene beats, or author markers unless opted in below. Portable JSON exports stable IDs, revisions, boundaries, Bible entities, aliases, attributes, and scene attachments.
            </p>
            {projectId ? (
              <div className="space-y-2.5">
                <label className="flex items-center gap-2 text-xs font-medium text-[var(--ink-secondary)]">
                  <input
                    type="checkbox"
                    data-testid="export-include-notes-checkbox"
                    checked={includeNotesInMarkdown}
                    onChange={(event) => setIncludeNotesInMarkdown(event.target.checked)}
                  />
                  <span>Include Author Notes &amp; Scene Beats in Markdown</span>
                </label>
                <div className="flex flex-wrap gap-2">
                  <a
                    data-testid="export-markdown-btn"
                    href={`/api/v1/projects/${encodeURIComponent(projectId)}/export?format=markdown${
                      includeNotesInMarkdown ? "&includeNotes=1" : ""
                    }`}
                    download
                    className="studio-primary"
                  >
                    Download Markdown (.md)
                  </a>
                  <a
                    data-testid="export-json-btn"
                    href={`/api/v1/projects/${encodeURIComponent(projectId)}/export?format=json`}
                    download
                    className="studio-secondary"
                  >
                    Download Portable JSON (.json)
                  </a>
                  <a
                    data-testid="export-docx-btn"
                    href={`/api/v1/projects/${encodeURIComponent(projectId)}/export?format=docx`}
                    download
                    className="studio-secondary"
                  >
                    Download Manuscript (.docx)
                  </a>
                  <a
                    data-testid="export-epub-btn"
                    href={`/api/v1/projects/${encodeURIComponent(projectId)}/export?format=epub`}
                    download
                    className="studio-secondary"
                  >
                    Download Ebook (.epub)
                  </a>
                </div>

                <div className="mt-4 space-y-2 border-t border-[var(--border-subtle)] pt-3">
                  <h4 className="text-xs font-semibold uppercase tracking-wide text-[var(--ink-secondary)]">
                    Import Manuscript (.md / .docx)
                  </h4>
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <input
                      type="file"
                      accept=".md,.markdown,.txt,.docx"
                      aria-label="Manuscript file to import"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        setImportPreview(null);
                        if (!file) {
                          setImportFile(null);
                          return;
                        }
                        const reader = new FileReader();
                        reader.onload = () => {
                          const dataUrl = String(reader.result ?? "");
                          const commaIdx = dataUrl.indexOf(",");
                          setImportFile({
                            filename: file.name,
                            contentBase64: commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : "",
                          });
                        };
                        reader.readAsDataURL(file);
                      }}
                      className="text-xs"
                    />
                    <select
                      aria-label="Import heading split mode"
                      value={importHeadingMode}
                      onChange={(e) => {
                        setImportHeadingMode(e.target.value as "h1_chapter_h2_scene" | "h1_scene");
                        setImportPreview(null);
                      }}
                      className="studio-tool-select text-xs"
                    >
                      <option value="h1_chapter_h2_scene">H1 = Chapter, H2 = Scene</option>
                      <option value="h1_scene">H1 = Scene</option>
                    </select>
                    <button
                      type="button"
                      disabled={!importFile || !csrfToken || importing}
                      onClick={async () => {
                        if (!importFile || !csrfToken) return;
                        setImporting(true);
                        try {
                          const res = await fetch(`/api/v1/projects/${encodeURIComponent(projectId)}/import`, {
                            method: "POST",
                            headers: { "Content-Type": "application/json", "X-CSRF-Token": csrfToken },
                            body: JSON.stringify({
                              action: "preview",
                              filename: importFile.filename,
                              contentBase64: importFile.contentBase64,
                              headingMode: importHeadingMode,
                            }),
                          });
                          if (!res.ok) throw new Error(await parseApiError(res));
                          setImportPreview(await res.json());
                        } catch (err) {
                          onError(err instanceof Error ? err.message : "Could not preview import.");
                        } finally {
                          setImporting(false);
                        }
                      }}
                      className="studio-secondary min-h-7 px-2.5 py-1 text-xs"
                    >
                      Preview Import
                    </button>
                  </div>
                  {importPreview && (
                    <div className="space-y-2 rounded border border-[var(--border-subtle)] bg-[var(--surface-subtle)] p-2.5 text-xs">
                      <div className="font-medium text-[var(--ink-primary)]">
                        Ready to import {importPreview.chapters.length} chapters, {importPreview.totalScenes} scenes ({importPreview.totalWords.toLocaleString()} words)
                      </div>
                      <button
                        type="button"
                        disabled={!importFile || !csrfToken || importing}
                        onClick={async () => {
                          if (!importFile || !csrfToken) return;
                          setImporting(true);
                          try {
                            const res = await fetch(`/api/v1/projects/${encodeURIComponent(projectId)}/import`, {
                              method: "POST",
                              headers: { "Content-Type": "application/json", "X-CSRF-Token": csrfToken },
                              body: JSON.stringify({
                                action: "commit",
                                filename: importFile.filename,
                                contentBase64: importFile.contentBase64,
                                headingMode: importHeadingMode,
                              }),
                            });
                            if (!res.ok) throw new Error(await parseApiError(res));
                            const result = (await res.json()) as {
                              projectId?: string;
                              firstSceneId?: string | null;
                              createdChapters: number;
                              createdScenes: number;
                            };
                            setImportPreview(null);
                            setImportFile(null);
                            await onImportCommitted?.({
                              projectId: result.projectId ?? projectId,
                              firstSceneId: result.firstSceneId ?? null,
                              createdChapters: result.createdChapters,
                              createdScenes: result.createdScenes,
                            });
                            onStatus(`Imported ${result.createdChapters} chapters and ${result.createdScenes} scenes.`);
                          } catch (err) {
                            onError(err instanceof Error ? err.message : "Import commit failed.");
                          } finally {
                            setImporting(false);
                          }
                        }}
                        className="studio-primary min-h-7 px-3 py-1 text-xs"
                      >
                        Confirm Import into Project
                      </button>
                    </div>
                  )}
                </div>
              </div>
            ) : (
              <p className="text-xs italic text-[var(--ink-muted)]">Select an active project to export.</p>
            )}
          </div>

          <div id="recovery-backups" hidden={view !== "backups"} className="studio-card space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-[var(--ink-secondary)]">
                SQLite Snapshot Backups
              </h3>
              <span className="rounded bg-[var(--surface-subtle)] px-2 py-0.5 text-[10px] font-medium text-[var(--ink-secondary)]">
                {retentionPolicy.keepDaily}d / {retentionPolicy.keepWeekly}w rotation
              </span>
            </div>

            <p data-testid="backup-disk-warning" className="rounded border border-[var(--status-warn-dot)] bg-[var(--status-warn-bg)] px-2.5 py-2 text-[11px] text-[var(--status-warn-ink)]">
              {storageWarning}
            </p>

            <form onSubmit={(e) => void handleCreateBackup(e)} className="flex flex-wrap gap-2">
              <input
                type="text"
                aria-label="Backup label"
                data-testid="backup-label-input"
                value={backupLabel}
                onChange={(e) => setBackupLabel(e.target.value)}
                disabled={isBusy || !csrfToken}
                placeholder="Optional snapshot note"
                maxLength={120}
                className="min-w-0 flex-1 rounded border border-[var(--border-strong)] bg-[var(--surface-paper)] px-2.5 py-1 text-xs text-[var(--ink-primary)]"
              />
              <button
                type="submit"
                data-testid="create-backup-btn"
                disabled={isBusy || !csrfToken}
                className="rounded border border-transparent bg-[var(--accent-primary)] px-3 py-1 text-xs font-medium text-[var(--accent-contrast)] hover:bg-[var(--accent-primary-hover)] disabled:opacity-50"
              >
                {creatingBackup ? "Snapshotting..." : "Create Backup (.zip)"}
              </button>
            </form>

            <div className="studio-catalog" data-testid="backup-list">
              {loadingBackups && backups.length === 0 ? (
                <p className="text-xs text-[var(--ink-muted)]">Loading local backups...</p>
              ) : backups.length === 0 ? (
                <p data-testid="backups-empty" className="text-xs italic text-[var(--ink-muted)]">
                  No local backup archives yet.
                </p>
              ) : (
                backups.map((b) => (
                  <div
                    key={b.backupId}
                    data-testid={`backup-item-${b.backupId}`}
                    className="rounded border border-[var(--border-subtle)] bg-[var(--surface-subtle)] p-2.5 text-xs"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-1">
                      <span className="font-semibold text-[var(--ink-primary)]">{b.label}</span>
                      <span className="rounded bg-[var(--surface-paper)] px-1.5 py-0.5 text-[10px] font-medium uppercase text-[var(--ink-secondary)]">
                        {b.kind}
                      </span>
                    </div>
                    <p className="mt-1 font-mono text-[10px] text-[var(--ink-muted)]">
                      {mounted ? new Date(b.createdAt).toLocaleString() : b.createdAt} · {formatBytes(b.sizeBytes)}
                    </p>
                    <p className="mt-0.5 text-[11px] text-[var(--ink-secondary)]">
                      {b.manifest.recordCounts.projects} projects · {b.manifest.recordCounts.scenes} scenes ·{" "}
                      {b.manifest.recordCounts.sceneRevisions} revisions · {b.manifest.recordCounts.activeEntities} entities
                    </p>
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      <a
                        data-testid={`download-backup-${b.backupId}`}
                        href={`/api/v1/backups/${encodeURIComponent(b.backupId)}/download`}
                        download={b.filename}
                        className="rounded border border-[var(--border-strong)] bg-[var(--surface-paper)] px-2 py-0.5 text-[11px] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-hover)]"
                      >
                        Download .zip
                      </a>
                      <button
                        type="button"
                        data-testid={`stage-local-backup-${b.backupId}`}
                        disabled={isBusy || !csrfToken}
                        onClick={() => void handleValidateLocalBackup(b)}
                        className="rounded border border-[var(--accent-primary)] bg-[var(--surface-paper)] px-2 py-0.5 text-[11px] font-medium text-[var(--accent-ink)] hover:bg-[var(--accent-soft)] disabled:opacity-50"
                      >
                        Stage for Restore
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>

          <div id="recovery-restore" hidden={view !== "restore"} className="studio-card space-y-3">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-[var(--ink-secondary)]">
              Staged Database Restore
            </h3>
            <p className="text-[11px] text-[var(--ink-muted)]">
              Archives validate manifest checksums, schema compatibility, integrity, and foreign keys in a separate temporary database before replacing live files.
            </p>

            <div className="flex flex-col gap-2">
              <input
                type="file"
                accept=".zip,application/zip"
                aria-label="Backup archive file"
                data-testid="restore-file-input"
                disabled={isBusy}
                onChange={(e) => {
                  setRestoreError(null);
                  setSelectedFile(e.target.files?.[0] ?? null);
                }}
                className="text-xs text-[var(--ink-primary)] file:mr-2 file:rounded file:border file:border-[var(--border-strong)] file:bg-[var(--surface-subtle)] file:px-2.5 file:py-1 file:text-xs file:font-medium file:text-[var(--ink-primary)]"
              />
              <button
                type="button"
                data-testid="validate-restore-btn"
                disabled={isBusy || !csrfToken || !selectedFile}
                onClick={() => void handleValidateSelectedFile()}
                className="rounded border border-[var(--border-strong)] bg-[var(--surface-paper)] px-3 py-1.5 text-xs font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-hover)] disabled:opacity-50"
              >
                {validatingRestore ? "Validating Archive..." : "Validate Archive Preview"}
              </button>
            </div>

            {restoreError && (
              <div
                role="alert"
                data-testid="restore-error"
                className="rounded border border-[var(--status-danger-dot)] bg-[var(--status-danger-bg)] px-3 py-2 text-xs text-[var(--status-danger-ink)]"
              >
                {restoreError}
              </div>
            )}

            {stagedValidation && (
              <div
                data-testid="restore-preview-card"
                className="flex flex-col gap-2 rounded-lg border border-[var(--status-ok-dot)] bg-[var(--status-ok-bg)] p-3 text-xs"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-[var(--status-ok-ink)]">Validated Restore Preview</span>
                  <span className="rounded bg-[var(--surface-paper)] px-1.5 py-0.5 text-[10px] font-semibold uppercase text-[var(--status-ok-ink)]">
                    Compatible
                  </span>
                </div>
                <dl className="space-y-1 text-[11px] text-[var(--ink-primary)]">
                  <div>
                    <dt className="inline text-[var(--ink-muted)]">Snapshot date: </dt>
                    <dd className="inline font-mono">
                      {mounted ? new Date(stagedValidation.preview.createdAt).toLocaleString() : stagedValidation.preview.createdAt}
                    </dd>
                  </div>
                  <div>
                    <dt className="inline text-[var(--ink-muted)]">Contents: </dt>
                    <dd className="inline font-medium" data-testid="restore-preview-counts">
                      {stagedValidation.preview.counts.projects} projects, {stagedValidation.preview.counts.scenes} scenes,{" "}
                      {stagedValidation.preview.counts.sceneRevisions} revisions,{" "}
                      {stagedValidation.preview.counts.activeEntities} entities,{" "}
                      {stagedValidation.preview.counts.sceneEntities} attachments
                    </dd>
                  </div>
                  <div>
                    <dt className="inline text-[var(--ink-muted)]">Projects: </dt>
                    <dd className="inline">
                      {stagedValidation.preview.projects.map((p) => p.title).join(", ") || "None"}
                    </dd>
                  </div>
                  <div>
                    <dt className="inline text-[var(--ink-muted)]">Archive SHA-256: </dt>
                    <dd className="inline font-mono">{stagedValidation.archiveSha256.slice(0, 16)}…</dd>
                  </div>
                  <div className="text-[10px] text-[var(--status-ok-ink)]">
                    FTS5 index rebuilt &amp; temporal invariant check passed. Automatic pre-restore backup will be taken before swap.
                  </div>
                </dl>

                <div className="mt-1 flex flex-wrap gap-2">
                  <button
                    type="button"
                    data-testid="confirm-restore-btn"
                    disabled={isBusy || !csrfToken}
                    onClick={() => void handleConfirmRestore()}
                    className="rounded border border-[var(--status-danger-dot)] bg-[var(--status-danger-bg)] px-3 py-1.5 text-xs font-medium text-[var(--status-danger-ink)] hover:opacity-90 disabled:opacity-50"
                  >
                    {committingRestore ? "Restoring Database..." : "Confirm Replace Live Database"}
                  </button>
                  <button
                    type="button"
                    data-testid="cancel-restore-btn"
                    disabled={isBusy}
                    onClick={() => setStagedValidation(null)}
                    className="rounded border border-[var(--border-strong)] bg-[var(--surface-paper)] px-2.5 py-1 text-xs text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] disabled:opacity-50"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
