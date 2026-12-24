"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { computeLineDiff } from "../domain/diff.ts";
import type {
  ListSceneRevisionsResult,
  RestoreSceneRevisionResult,
  SceneRevisionDto,
} from "../services/manuscript-service.ts";

type RevisionEntry = SceneRevisionDto & { isCurrent: boolean };

interface SceneRevisionsPanelProps {
  sceneId: string;
  projectId: string;
  currentRevisionId: string | null;
  currentProseText: string;
  readOnly: boolean;
  hasUnsavedChanges: boolean;
  refreshVersion: number;
  csrfToken: string | null;
  onRestored: (result: RestoreSceneRevisionResult) => void;
  onError: (message: string) => void;
  onClose: () => void;
}

export function SceneRevisionsPanel({
  sceneId,
  projectId,
  currentRevisionId,
  currentProseText,
  readOnly,
  hasUnsavedChanges,
  refreshVersion,
  csrfToken,
  onRestored,
  onError,
  onClose,
}: SceneRevisionsPanelProps) {
  const [changesOnly, setChangesOnly] = useState(false);
  const [mounted, setMounted] = useState(false);
  const [loading, setLoading] = useState(true);
  const [restoring, setRestoring] = useState(false);
  const [total, setTotal] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [revisions, setRevisions] = useState<RevisionEntry[]>([]);
  const [selectedRevisionId, setSelectedRevisionId] = useState<string | null>(null);

  useEffect(() => {
    setMounted(true);
  }, []);

  const fetchRevisions = useCallback(
    async (offset: number, append: boolean) => {
      setLoading(true);
      try {
        const res = await fetch(
          `/api/v1/scenes/${encodeURIComponent(sceneId)}/revisions?projectId=${encodeURIComponent(projectId)}&limit=30&offset=${offset}`,
          { method: "GET", cache: "no-store" },
        );
        const payload = (await res.json()) as ListSceneRevisionsResult & {
          error?: { code?: string; message?: string };
        };
        if (!res.ok) {
          throw new Error(payload.error?.message ?? `Failed to load revisions (${res.status}).`);
        }
        setTotal(payload.total);
        setHasMore(payload.hasMore);
        setRevisions((prev) => (append ? [...prev, ...payload.revisions] : payload.revisions));
        if (!append) {
          const initialChoice =
            payload.revisions.find((r) => !r.isCurrent) ?? payload.revisions[0] ?? null;
          setSelectedRevisionId(initialChoice?.id ?? null);
        }
      } catch (err) {
        onError(err instanceof Error ? err.message : "Could not load scene revisions.");
      } finally {
        setLoading(false);
      }
    },
    [sceneId, projectId, onError],
  );

  useEffect(() => {
    void fetchRevisions(0, false);
  }, [fetchRevisions, refreshVersion]);

  const selectedRevision = useMemo(
    () => revisions.find((r) => r.id === selectedRevisionId) ?? null,
    [revisions, selectedRevisionId],
  );

  const diffLines = useMemo(() => {
    if (!selectedRevision) return [];
    return computeLineDiff(selectedRevision.proseText, currentProseText);
  }, [selectedRevision, currentProseText]);

  const added = diffLines.filter(line => line.kind === "added").length;
  const removed = diffLines.filter(line => line.kind === "removed").length;
  const compared = changesOnly ? diffLines.filter(line => line.kind !== "unchanged") : diffLines;

  const handleRestore = async () => {
    if (!selectedRevision || !currentRevisionId || readOnly) return;
    if (!csrfToken) {
      onError("Local session is not ready yet.");
      return;
    }
    if (hasUnsavedChanges) {
      onError("Save or discard unsaved editor edits before restoring an earlier revision.");
      return;
    }

    setRestoring(true);
    try {
      const res = await fetch(`/api/v1/scenes/${encodeURIComponent(sceneId)}/restore-revision`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-CSRF-Token": csrfToken,
        },
        body: JSON.stringify({
          projectId,
          revisionId: selectedRevision.id,
          baseRevisionId: currentRevisionId,
        }),
      });
      const payload = (await res.json()) as RestoreSceneRevisionResult & {
        error?: { code?: string; message?: string };
      };
      if (!res.ok) {
        await fetchRevisions(0, false);
        const codePrefix = payload.error?.code ? `${payload.error.code}: ` : "";
        throw new Error(`${codePrefix}${payload.error?.message ?? `Restore failed (${res.status}).`}`);
      }
      onRestored(payload);
      await fetchRevisions(0, false);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to restore revision.");
    } finally {
      setRestoring(false);
    }
  };

  return (
    <section
      aria-label="Scene revision history"
      data-testid="revision-history-panel"
      className="studio-library"
    >
      <div className="studio-panel-head">
        <div>
          <h3 className="studio-panel-title">
            Revision History ({total})
          </h3>
          <p className="text-xs text-[var(--ink-muted)]">
            Immutable snapshots, autosaves, and restores. Restoring creates a new revision without erasing history.
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="rounded border border-[var(--border-strong)] bg-[var(--surface-paper)] px-2.5 py-1 text-xs font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-hover)]"
        >
          Close History
        </button>
      </div>

      {loading && revisions.length === 0 ? (
        <p className="text-xs text-[var(--ink-muted)]">Loading revision history…</p>
      ) : (
        <div className="studio-split">
          <div className="studio-index space-y-2">
            <ul aria-label="Scene revisions" className="studio-list">
              {revisions.map((rev) => {
                const isSelected = rev.id === selectedRevisionId;
                return (
                  <li key={rev.id}>
                    <button
                      type="button"
                      data-testid={`revision-item-${rev.id}`}
                      aria-pressed={isSelected}
                      onClick={() => setSelectedRevisionId(rev.id)}
                      className="studio-record text-xs"
                    >
                      <div className="flex items-center justify-between gap-1.5">
                        <span className="rounded bg-[var(--surface-subtle)] px-1.5 py-0.5 font-mono text-[11px] uppercase text-[var(--ink-secondary)]">
                          {rev.reason}
                        </span>
                        {rev.isCurrent && (
                          <span className="rounded bg-[var(--accent-primary)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--accent-contrast)]">
                            Current
                          </span>
                        )}
                      </div>
                      <div className="mt-1 flex items-center justify-between text-[11px] text-[var(--ink-muted)]">
                        <span>{rev.wordCount} words</span>
                        <span>{mounted ? new Date(rev.createdAt).toLocaleString(undefined, {dateStyle:"medium", timeStyle:"short"}) : rev.createdAt}</span>
                      </div>
                      <span className="sr-only">{rev.id}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
            {hasMore && (
              <button
                type="button"
                disabled={loading}
                onClick={() => void fetchRevisions(revisions.length, true)}
                className="w-full rounded border border-[var(--border-strong)] bg-[var(--surface-paper)] px-2.5 py-1 text-xs font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-hover)] disabled:opacity-50"
              >
                Load Older Revisions
              </button>
            )}
          </div>

          {selectedRevision ? (
            <div data-testid="revision-compare-view" className="studio-card space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs text-[var(--ink-secondary)]">
                  Comparing the {selectedRevision.reason} from {mounted ? new Date(selectedRevision.createdAt).toLocaleString() : selectedRevision.createdAt} ({selectedRevision.wordCount} words) with the current draft
                </div>
                {!readOnly && !selectedRevision.isCurrent && (
                  <button
                    type="button"
                    data-testid="restore-revision-btn"
                    disabled={restoring || !csrfToken || hasUnsavedChanges}
                    onClick={() => void handleRestore()}
                    className="rounded border border-[var(--accent-primary)] bg-[var(--accent-primary)] px-3 py-1 text-xs font-medium text-[var(--accent-contrast)] disabled:opacity-50"
                  >
                    {restoring ? "Restoring…" : "Restore This Revision"}
                  </button>
                )}
              </div>

              {hasUnsavedChanges && !readOnly && !selectedRevision.isCurrent && (
                <p className="rounded border border-[var(--status-warn-dot)] bg-[var(--status-warn-bg)] px-2.5 py-1.5 text-xs text-[var(--status-warn-ink)]">
                  You have unsaved editor edits. Save or snapshot them before restoring an older revision.
                </p>
              )}

              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                <div className="rounded border border-[var(--border-subtle)] bg-[var(--surface-paper)] p-2.5">
                  <div className="text-[11px] font-semibold uppercase tracking-wide text-[var(--ink-muted)]">
                    Selected Revision ({selectedRevision.reason})
                  </div>
                  <p
                    data-testid="compare-selected-prose"
                    className="mt-1.5 max-h-40 overflow-y-auto whitespace-pre-wrap text-xs leading-relaxed text-[var(--ink-primary)]"
                  >
                    {selectedRevision.proseText || "(Empty document)"}
                  </p>
                </div>

                <div className="rounded border border-[var(--border-subtle)] bg-[var(--surface-paper)] p-2.5">
                  <div className="text-[11px] font-semibold uppercase tracking-wide text-[var(--ink-muted)]">
                    Current Scene Text
                  </div>
                  <p
                    data-testid="compare-current-prose"
                    className="mt-1.5 max-h-40 overflow-y-auto whitespace-pre-wrap text-xs leading-relaxed text-[var(--ink-primary)]"
                  >
                    {currentProseText || "(Empty document)"}
                  </p>
                </div>
              </div>

              <div className="rounded border border-[var(--border-subtle)] bg-[var(--surface-paper)] p-2.5">
                <div className="text-[11px] font-semibold uppercase tracking-wide text-[var(--ink-muted)]">
                  Line comparison · {added} added · {removed} removed
                  <label className="mt-2 flex items-center gap-2 text-xs normal-case tracking-normal">
                    <input type="checkbox" checked={changesOnly} onChange={e => setChangesOnly(e.target.checked)}/>
                    Show changes only
                  </label>
                </div>
                <div
                  data-testid="compare-line-diff"
                  className="mt-1.5 max-h-44 space-y-0.5 overflow-y-auto font-mono text-xs"
                >
                  {added + removed === 0 ? (
                    <p className="text-[var(--ink-muted)]">No plain-text lines differ.</p>
                  ) : (
                    compared.map((line, index) => (
                      <div
                        key={index}
                        className={`whitespace-pre-wrap rounded px-1.5 py-0.5 ${
                          line.kind === "removed"
                            ? "bg-[var(--status-danger-bg)] text-[var(--status-danger-ink)]"
                            : line.kind === "added"
                              ? "bg-[var(--status-ok-bg)] text-[var(--status-ok-ink)]"
                              : "text-[var(--ink-secondary)]"
                        }`}
                      >
                        {line.kind === "removed" ? "- " : line.kind === "added" ? "+ " : "  "}
                        {line.text || " "}
                      </div>
                    ))
                  )}
                </div>
              </div>
            </div>
          ) : (
            <p className="text-xs text-[var(--ink-muted)]">Select a revision to inspect and compare.</p>
          )}
        </div>
      )}
    </section>
  );
}
