"use client";

import React, { useEffect, useState } from "react";
import type { WorldTimePointDto } from "../services/manuscript-service.ts";

export interface WorldTimePanelProps {
  projectId: string | null;
  worldTimePoints: WorldTimePointDto[];
  disabled: boolean;
  onCreatePoint: (input: { ordinal: number; label: string }) => Promise<boolean>;
  onUpdatePoint: (
    pointId: string,
    input: { ordinal?: number; label?: string; confirmCanonImpact?: boolean },
  ) => Promise<{ ok: boolean; requiresConfirmation?: boolean; message?: string }>;
  onDeletePoint: (pointId: string) => Promise<boolean>;
}

export function WorldTimePanel({
  projectId,
  worldTimePoints,
  disabled,
  onCreatePoint,
  onUpdatePoint,
  onDeletePoint,
}: WorldTimePanelProps) {
  const [ordinalInput, setOrdinalInput] = useState<string>("");
  const [labelInput, setLabelInput] = useState<string>("");
  const [submittingCreate, setSubmittingCreate] = useState<boolean>(false);

  const [editingPointId, setEditingPointId] = useState<string | null>(null);
  const [editOrdinalInput, setEditOrdinalInput] = useState<string>("");
  const [editLabelInput, setEditLabelInput] = useState<string>("");
  const [impactConfirmPointId, setImpactConfirmPointId] = useState<string | null>(null);
  const [impactWarning, setImpactWarning] = useState<string | null>(null);
  const [mutatingPointId, setMutatingPointId] = useState<string | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);

  useEffect(() => {
    setEditingPointId(null);
    setImpactConfirmPointId(null);
    setImpactWarning(null);
    setLocalError(null);
  }, [projectId]);

  const suggestedNextOrdinal =
    worldTimePoints.length === 0 ? 10 : worldTimePoints[worldTimePoints.length - 1].ordinal + 10;

  async function handleCreateSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!projectId) return;

    const rawOrd = ordinalInput.trim();
    const parsedOrdinal = Number(rawOrd);
    if (rawOrd.length === 0 || !Number.isInteger(parsedOrdinal) || !Number.isSafeInteger(parsedOrdinal)) {
      setLocalError("Enter an integer world ordinal (negative, zero, or positive).");
      return;
    }
    const trimmedLabel = labelInput.trim();
    if (!trimmedLabel) {
      setLocalError("Enter a display label for this world-time point.");
      return;
    }

    setLocalError(null);
    setSubmittingCreate(true);
    try {
      const ok = await onCreatePoint({ ordinal: parsedOrdinal, label: trimmedLabel });
      if (ok) {
        setOrdinalInput("");
        setLabelInput("");
      }
    } finally {
      setSubmittingCreate(false);
    }
  }

  function beginEdit(pt: WorldTimePointDto) {
    setLocalError(null);
    setImpactConfirmPointId(null);
    setImpactWarning(null);
    setEditingPointId(pt.id);
    setEditOrdinalInput(String(pt.ordinal));
    setEditLabelInput(pt.label);
  }

  async function submitEdit(pt: WorldTimePointDto, confirmCanonImpact = false) {
    const rawOrd = editOrdinalInput.trim();
    const parsedOrdinal = Number(rawOrd);
    if (rawOrd.length === 0 || !Number.isInteger(parsedOrdinal) || !Number.isSafeInteger(parsedOrdinal)) {
      setLocalError("Ordinal must be an integer coordinate.");
      return;
    }
    const trimmedLabel = editLabelInput.trim();
    if (!trimmedLabel) {
      setLocalError("Label cannot be empty.");
      return;
    }

    setLocalError(null);
    setMutatingPointId(pt.id);
    try {
      const res = await onUpdatePoint(pt.id, {
        ...(parsedOrdinal !== pt.ordinal ? { ordinal: parsedOrdinal } : {}),
        ...(trimmedLabel !== pt.label ? { label: trimmedLabel } : {}),
        ...(confirmCanonImpact ? { confirmCanonImpact: true } : {}),
      });
      if (res.ok) {
        setEditingPointId(null);
        setImpactConfirmPointId(null);
        setImpactWarning(null);
      } else if (res.requiresConfirmation) {
        setImpactConfirmPointId(pt.id);
        setImpactWarning(res.message ?? "Confirm chronology reordering impact before applying.");
      }
    } finally {
      setMutatingPointId(null);
    }
  }

  async function handleDelete(pointId: string) {
    setLocalError(null);
    setMutatingPointId(pointId);
    try {
      await onDeletePoint(pointId);
    } finally {
      setMutatingPointId(null);
    }
  }

  return (
    <div data-testid="world-time-panel" className="flex flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-2 border-b border-[var(--border-subtle)] pb-3">
        <div>
          <h2 className="text-sm font-semibold uppercase tracking-wide text-[var(--ink-secondary)]">World Chronology</h2>
          <p className="mt-1 text-xs text-[var(--ink-muted)]" data-testid="world-time-sorting-note">
            Sorted numerically by integer ordinal (#). Labels are display-only and never sorted lexicographically.
          </p>
        </div>
        <span
          data-testid="world-point-total-count"
          className="rounded-full bg-[var(--surface-subtle)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--ink-secondary)]"
        >
          {worldTimePoints.length} {worldTimePoints.length === 1 ? "point" : "points"}
        </span>
      </div>

      {localError && (
        <div
          role="alert"
          data-testid="world-point-local-error"
          className="rounded-lg border border-[var(--status-danger-dot)] bg-[var(--status-danger-bg)] px-3 py-2 text-xs text-[var(--status-danger-ink)]"
        >
          {localError}
        </div>
      )}

      <form
        onSubmit={handleCreateSubmit}
        data-testid="world-point-create-form"
        className="flex flex-col gap-2.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-paper)] p-3"
      >
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-semibold text-[var(--ink-primary)]">New World-Time Point</span>
          <span className="text-[11px] text-[var(--ink-muted)]">e.g. #{suggestedNextOrdinal} or -10</span>
        </div>

        <div className="flex gap-2">
          <input
            type="number"
            step="1"
            aria-label="World point ordinal"
            data-testid="world-point-ordinal-input"
            value={ordinalInput}
            onChange={(e) => setOrdinalInput(e.target.value)}
            disabled={disabled || submittingCreate || !projectId}
            placeholder={String(suggestedNextOrdinal)}
            className="w-24 rounded border border-[var(--border-strong)] bg-[var(--surface-paper)] px-2.5 py-1.5 font-mono text-sm text-[var(--ink-primary)]"
          />
          <input
            type="text"
            aria-label="World point label"
            data-testid="world-point-label-input"
            value={labelInput}
            onChange={(e) => setLabelInput(e.target.value)}
            disabled={disabled || submittingCreate || !projectId}
            placeholder="Label (e.g., Winter Day 4)"
            maxLength={160}
            className="min-w-0 flex-1 rounded border border-[var(--border-strong)] bg-[var(--surface-paper)] px-2.5 py-1.5 text-sm text-[var(--ink-primary)]"
          />
        </div>

        <div className="flex justify-end">
          <button
            type="submit"
            data-testid="world-point-create-submit"
            disabled={disabled || submittingCreate || !projectId}
            className="rounded bg-[var(--accent-primary)] px-3 py-1.5 text-xs font-medium text-[var(--accent-contrast)] transition hover:bg-[var(--accent-primary-hover)] disabled:opacity-50"
          >
            {submittingCreate ? "Adding..." : "Add World Point"}
          </button>
        </div>
      </form>

      <div className="flex flex-col gap-2" data-testid="world-point-list">
        {worldTimePoints.length === 0 ? (
          <p
            data-testid="world-point-empty"
            className="rounded-lg border border-dashed border-[var(--border-strong)] bg-[var(--surface-subtle)] px-3 py-4 text-center text-xs text-[var(--ink-muted)]"
          >
            No world-time points in this project yet. Unset scenes remain valid with unknown chronology.
          </p>
        ) : (
          worldTimePoints.map((pt) => {
            const isEditing = editingPointId === pt.id;
            const isMutating = disabled || mutatingPointId === pt.id;
            const isReferenced = pt.referencedBySceneCount > 0 || pt.referencedByCanonCount > 0;

            return (
              <div
                key={pt.id}
                data-testid={`world-point-card-${pt.id}`}
                className="flex flex-col gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-paper)] p-3"
              >
                {isEditing ? (
                  <div className="flex flex-col gap-2" data-testid={`world-point-edit-form-${pt.id}`}>
                    <div className="flex gap-2">
                      <input
                        type="number"
                        step="1"
                        aria-label="Edit world point ordinal"
                        data-testid={`world-point-edit-ordinal-${pt.id}`}
                        value={editOrdinalInput}
                        onChange={(e) => setEditOrdinalInput(e.target.value)}
                        disabled={isMutating}
                        className="w-24 rounded border border-[var(--border-strong)] bg-[var(--surface-paper)] px-2 py-1 font-mono text-xs text-[var(--ink-primary)]"
                      />
                      <input
                        type="text"
                        aria-label="Edit world point label"
                        data-testid={`world-point-edit-label-${pt.id}`}
                        value={editLabelInput}
                        onChange={(e) => setEditLabelInput(e.target.value)}
                        disabled={isMutating}
                        maxLength={160}
                        className="min-w-0 flex-1 rounded border border-[var(--border-strong)] bg-[var(--surface-paper)] px-2 py-1 text-xs text-[var(--ink-primary)]"
                      />
                    </div>
                    {impactConfirmPointId === pt.id && impactWarning && (
                      <div
                        role="alert"
                        className="rounded border border-[var(--status-warn-dot)] bg-[var(--status-warn-bg)] p-2 text-[11px] text-[var(--status-warn-ink)]"
                      >
                        <p>{impactWarning}</p>
                        <button
                          type="button"
                          data-testid={`world-point-confirm-impact-${pt.id}`}
                          disabled={isMutating}
                          onClick={() => void submitEdit(pt, true)}
                          className="mt-1.5 rounded bg-[var(--status-warn-dot)] px-2 py-1 text-[11px] font-medium text-white"
                        >
                          Confirm Impact &amp; Apply
                        </button>
                      </div>
                    )}
                    <div className="flex justify-end gap-1.5">
                      <button
                        type="button"
                        data-testid={`world-point-edit-cancel-${pt.id}`}
                        onClick={() => {
                          setEditingPointId(null);
                          setImpactConfirmPointId(null);
                          setImpactWarning(null);
                        }}
                        disabled={isMutating}
                        className="rounded border border-[var(--border-strong)] px-2.5 py-1 text-xs text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        data-testid={`world-point-edit-save-${pt.id}`}
                        onClick={() => void submitEdit(pt, false)}
                        disabled={isMutating}
                        className="rounded bg-[var(--accent-primary)] px-2.5 py-1 text-xs font-medium text-[var(--accent-contrast)] hover:bg-[var(--accent-primary-hover)] disabled:opacity-50"
                      >
                        Save
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          data-testid={`world-point-ordinal-${pt.id}`}
                          className="rounded bg-[var(--status-ok-bg)] px-1.5 py-0.5 font-mono text-[11px] font-semibold text-[var(--status-ok-ink)]"
                        >
                          #{pt.ordinal}
                        </span>
                        <span
                          data-testid={`world-point-label-${pt.id}`}
                          className="break-words text-sm font-semibold text-[var(--ink-primary)]"
                        >
                          {pt.label}
                        </span>
                      </div>
                      <p className="mt-1 text-[11px] text-[var(--ink-muted)]">
                        {pt.referencedBySceneCount} scene ref{pt.referencedBySceneCount === 1 ? "" : "s"} ·{" "}
                        {pt.referencedByCanonCount} canon ref{pt.referencedByCanonCount === 1 ? "" : "s"}
                      </p>
                    </div>

                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        data-testid={`world-point-edit-btn-${pt.id}`}
                        onClick={() => beginEdit(pt)}
                        disabled={isMutating}
                        className="rounded border border-[var(--border-strong)] px-2 py-1 text-xs text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] disabled:opacity-50"
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        data-testid={`world-point-delete-btn-${pt.id}`}
                        onClick={() => void handleDelete(pt.id)}
                        disabled={isMutating || isReferenced}
                        title={isReferenced ? "Clear scene/canon references before deleting this anchor" : "Delete unused point"}
                        className="rounded border border-[var(--status-danger-dot)] bg-[var(--status-danger-bg)] px-2 py-1 text-xs text-[var(--status-danger-ink)] hover:opacity-90 disabled:opacity-40"
                      >
                        Delete
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
