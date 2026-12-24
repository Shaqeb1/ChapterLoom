"use client";

import { useEffect, useMemo, useState } from "react";
import { buildProseDiff, resolveAcceptedDiffText } from "../editor/prose-diff-applier.ts";
import { StudioDialog } from "../studio-dialog.tsx";

export interface DiffReviewDialogProps {
  currentDraftText: string;
  suggestedProseText: string;
  canApply: boolean;
  canReplaceSelection: boolean;
  staleWarning: string | null;
  busy: boolean;
  onApply: (action: "insert" | "replace", acceptedHunkIds?: string[]) => void;
  onDiscard: () => void;
  onClose: () => void;
}

export function DiffReviewDialog({
  currentDraftText,
  suggestedProseText,
  canApply,
  canReplaceSelection,
  staleWarning,
  busy,
  onApply,
  onDiscard,
  onClose,
}: DiffReviewDialogProps) {
  const diff = useMemo(
    () => buildProseDiff(currentDraftText, suggestedProseText),
    [currentDraftText, suggestedProseText],
  );

  const [acceptedHunkIds, setAcceptedHunkIds] = useState<string[]>(() =>
    diff.hunks.map((h) => h.id),
  );

  useEffect(() => {
    setAcceptedHunkIds(diff.hunks.map((h) => h.id));
  }, [diff]);

  const acceptedSet = useMemo(() => new Set(acceptedHunkIds), [acceptedHunkIds]);
  const allAccepted = diff.hunks.length > 0 && acceptedHunkIds.length === diff.hunks.length;

  const mergedPreview = useMemo(
    () =>
      resolveAcceptedDiffText(
        currentDraftText,
        suggestedProseText,
        diff.hunks.length > 0 ? acceptedSet : undefined,
      ),
    [currentDraftText, suggestedProseText, diff.hunks.length, acceptedSet],
  );

  function toggleHunk(hunkId: string) {
    setAcceptedHunkIds((prev) =>
      prev.includes(hunkId) ? prev.filter((id) => id !== hunkId) : [...prev, hunkId],
    );
  }

  return (
    <StudioDialog title="Compare suggestion" onClose={onClose} wide>
      <div data-testid="diff-review-dialog" className="space-y-4 text-sm">
        {staleWarning && (
          <div role="status" className="studio-banner studio-banner--warn">
            {staleWarning}
          </div>
        )}

        {/* Word and paragraph inline hunk diff when replacing text */}
        {canReplaceSelection && currentDraftText.length > 0 && (
          <section
            aria-label="Inline prose diff"
            data-testid="diff-inline-view"
            className="space-y-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-subtle)] p-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs font-semibold text-[var(--ink-secondary)]">
                Interactive Diff ({acceptedHunkIds.length} of {diff.hunks.length}{" "}
                {diff.hunks.length === 1 ? "change" : "changes"} selected)
              </div>
              {diff.hunks.length > 1 && (
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    data-testid="diff-accept-all-hunks-btn"
                    onClick={() => setAcceptedHunkIds(diff.hunks.map((h) => h.id))}
                    className="studio-secondary min-h-6 px-2 py-0.5 text-[11px]"
                  >
                    Accept All
                  </button>
                  <button
                    type="button"
                    data-testid="diff-reject-all-hunks-btn"
                    onClick={() => setAcceptedHunkIds([])}
                    className="studio-secondary min-h-6 px-2 py-0.5 text-[11px]"
                  >
                    Keep Original
                  </button>
                </div>
              )}
            </div>

            <div className="max-h-56 overflow-y-auto whitespace-pre-wrap rounded border border-[var(--border-subtle)] bg-[var(--surface-paper)] p-3 font-serif text-sm leading-relaxed text-[var(--ink-primary)]">
              {diff.segments.map((seg, index) => {
                if (seg.kind === "equal") {
                  return <span key={`eq-${index}`}>{seg.text}</span>;
                }
                const isAccepted = acceptedSet.has(seg.hunkId);
                return (
                  <span
                    key={seg.hunkId}
                    data-testid={`diff-hunk-${seg.hunkId}`}
                    data-accepted={isAccepted}
                    className={`studio-diff-hunk ${isAccepted ? "studio-diff-hunk--accepted" : "studio-diff-hunk--rejected"}`}
                  >
                    {seg.removed && (
                      <del className="studio-diff-del">{seg.removed}</del>
                    )}
                    {seg.added && (
                      <ins className="studio-diff-add">{seg.added}</ins>
                    )}
                    <button
                      type="button"
                      data-testid={`diff-hunk-toggle-${seg.hunkId}`}
                      aria-pressed={isAccepted}
                      onClick={() => toggleHunk(seg.hunkId)}
                      className="studio-diff-toggle"
                      title={isAccepted ? "Click to keep original" : "Click to accept AI change"}
                    >
                      {isAccepted ? "✓" : "↺"}
                    </button>
                  </span>
                );
              })}
            </div>

            {!allAccepted && diff.hunks.length > 0 && (
              <p className="text-[11px] text-[var(--ink-muted)]">
                Partial hunk selection enabled — previewing merged prose ({mergedPreview.length} chars).
              </p>
            )}
          </section>
        )}

        <div className="studio-split studio-split-balanced">
          <section
            aria-label="Current draft"
            className="rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-paper)] p-3"
          >
            <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-[var(--ink-muted)]">
              Current draft
            </h3>
            <pre className="max-h-60 overflow-auto whitespace-pre-wrap break-words font-serif text-sm text-[var(--ink-secondary)]">
              {currentDraftText || "(No prose selected; use Insert at cursor.)"}
            </pre>
          </section>

          <section
            aria-label="Suggested prose"
            className="rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-paper)] p-3"
          >
            <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-[var(--ink-muted)]">
              Suggested prose
            </h3>
            <pre className="max-h-60 overflow-auto whitespace-pre-wrap break-words font-serif text-sm text-[var(--ink-primary)]">
              {suggestedProseText}
            </pre>
          </section>
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-[var(--border-subtle)] pt-3">
          <button
            type="button"
            disabled={busy}
            onClick={onDiscard}
            className="studio-secondary text-xs"
          >
            Discard
          </button>
          <button
            type="button"
            disabled={!canApply || busy}
            onClick={() => onApply("insert")}
            className="studio-secondary text-xs"
          >
            Insert at cursor
          </button>
          <button
            type="button"
            disabled={
              !canApply ||
              !canReplaceSelection ||
              busy ||
              (diff.hunks.length > 0 && acceptedHunkIds.length === 0)
            }
            onClick={() =>
              onApply("replace", allAccepted || diff.hunks.length === 0 ? undefined : acceptedHunkIds)
            }
            className="studio-primary text-xs"
          >
            Replace selection
          </button>
        </div>
      </div>
    </StudioDialog>
  );
}
