"use client";

import { useEffect, useState } from "react";
import type { AuthorStateInspection, SceneStateMode, SceneStateProjection } from "../../domain/scene-state.ts";
import type { EntityDto, SceneDetailDto } from "../../services/manuscript-service.ts";

interface SafeStateResponse extends SceneStateProjection {
  contextEpoch: number;
  sourceRevisionId: string;
}

async function computeSafeEntityRefBrowser(projectId: string, entityId: string): Promise<string> {
  const encoded = new TextEncoder().encode(JSON.stringify([projectId, entityId]));
  const digest = await crypto.subtle.digest("SHA-256", encoded);
  const hex = Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return `entity_${hex.slice(0, 24)}`;
}

function formatFactLine(fact: SafeStateResponse["facts"][number]): string {
  const head = [fact.kind, fact.predicate?.replaceAll("_", " ")].filter(Boolean).join(" · ");
  const vals = Object.values(fact.value).filter(Boolean).join(" · ");
  return vals ? `${head}: ${vals}` : head;
}

export function MentionHoverCard({
  entity,
  candidates,
  matchedTerm,
  rect,
  scene,
  csrfToken,
  boundary,
  mode,
  povEntityId,
  onSelectEntityInCodex,
  onSwitchCandidate,
  onClose,
}: {
  entity: EntityDto;
  candidates: EntityDto[];
  matchedTerm: string;
  rect: { left: number; top: number; bottom: number; right: number };
  scene: SceneDetailDto;
  csrfToken: string | null;
  boundary: "entry" | "exit";
  mode: SceneStateMode;
  povEntityId: string | null;
  onSelectEntityInCodex: (entityId: string) => void;
  onSwitchCandidate: (entityId: string) => void;
  onClose: () => void;
}) {
  const [safeState, setSafeState] = useState<{
    loading: boolean;
    error: string | null;
    safeRef: string | null;
    data: SafeStateResponse | null;
  }>({ loading: false, error: null, safeRef: null, data: null });

  const [showAuthorNotes, setShowAuthorNotes] = useState(false);
  const [authorInspection, setAuthorInspection] = useState<{
    loading: boolean;
    error: string | null;
    data: AuthorStateInspection | null;
  }>({ loading: false, error: null, data: null });

  const worldPointId = boundary === "entry" ? scene.scene.worldEntryId : scene.scene.worldExitId;
  const effectivePovId = mode === "strict_pov" ? povEntityId ?? scene.scene.povEntityId : null;
  const canQueryState = Boolean(
    csrfToken &&
      worldPointId &&
      (mode === "reader_safe" || effectivePovId),
  );

  useEffect(() => {
    setShowAuthorNotes(false);
    setAuthorInspection({ loading: false, error: null, data: null });
  }, [entity.id, scene.scene.id, boundary, mode, povEntityId]);

  useEffect(() => {
    if (!canQueryState) {
      setSafeState({ loading: false, error: null, safeRef: null, data: null });
      return;
    }
    const controller = new AbortController();
    setSafeState((prev) => ({ ...prev, loading: true, error: null }));

    void (async () => {
      try {
        const safeRef = await computeSafeEntityRefBrowser(scene.scene.projectId, entity.id);
        const query = new URLSearchParams({
          projectId: scene.scene.projectId,
          boundary,
          mode,
        });
        if (mode === "strict_pov" && effectivePovId) {
          query.set("povEntityId", effectivePovId);
        }
        const res = await fetch(
          `/api/v1/scenes/${encodeURIComponent(scene.scene.id)}/state?${query.toString()}`,
          {
            cache: "no-store",
            headers: csrfToken ? { "X-CSRF-Token": csrfToken } : undefined,
            signal: controller.signal,
          },
        );
        const payload = (await res.json()) as SafeStateResponse & { error?: { message?: string } };
        if (!res.ok) {
          throw new Error(payload.error?.message ?? "Could not resolve scene state.");
        }
        if (!controller.signal.aborted) {
          setSafeState({ loading: false, error: null, safeRef, data: payload });
        }
      } catch (err) {
        if (!controller.signal.aborted) {
          setSafeState({
            loading: false,
            error: err instanceof Error ? err.message : "Could not load safe state.",
            safeRef: null,
            data: null,
          });
        }
      }
    })();

    return () => controller.abort();
  }, [canQueryState, scene.scene.projectId, scene.scene.id, scene.contextEpoch, entity.id, boundary, mode, effectivePovId]);

  useEffect(() => {
    if (!showAuthorNotes || !canQueryState || !csrfToken) {
      return;
    }
    const controller = new AbortController();
    setAuthorInspection({ loading: true, error: null, data: null });

    const query = new URLSearchParams({
      projectId: scene.scene.projectId,
      boundary,
      mode,
    });
    if (mode === "strict_pov" && effectivePovId) {
      query.set("povEntityId", effectivePovId);
    }

    fetch(`/api/v1/scenes/${encodeURIComponent(scene.scene.id)}/author-inspection?${query.toString()}`, {
      cache: "no-store",
      headers: { "X-CSRF-Token": csrfToken },
      signal: controller.signal,
    })
      .then(async (res) => {
        const data = (await res.json()) as AuthorStateInspection & { error?: { message?: string } };
        if (!res.ok) throw new Error(data.error?.message ?? "Could not load author inspection.");
        if (!controller.signal.aborted) setAuthorInspection({ loading: false, error: null, data });
      })
      .catch((err) => {
        if (!controller.signal.aborted) {
          setAuthorInspection({
            loading: false,
            error: err instanceof Error ? err.message : "Could not load author inspection.",
            data: null,
          });
        }
      });

    return () => controller.abort();
  }, [showAuthorNotes, canQueryState, csrfToken, scene.scene.projectId, scene.scene.id, boundary, mode, effectivePovId]);

  const matchingFacts =
    safeState.data && safeState.safeRef
      ? safeState.data.facts.filter(
          (f) => f.subjectRef === safeState.safeRef || f.objectRef === safeState.safeRef,
        )
      : [];
  const matchingKnowledge =
    safeState.data && safeState.safeRef
      ? safeState.data.knowledge.filter(
          (k) =>
            k.target.subjectRef === safeState.safeRef || k.target.objectRef === safeState.safeRef,
        )
      : [];

  const viewportWidth = typeof window === "undefined" ? 1280 : window.innerWidth;
  const viewportHeight = typeof window === "undefined" ? 800 : window.innerHeight;
  const clampedLeft = Math.max(12, Math.min(rect.left, viewportWidth - 340));
  const placeAbove = rect.bottom + 260 > viewportHeight && rect.top > 240;
  const style = placeAbove
    ? { left: `${clampedLeft}px`, bottom: `${Math.max(12, viewportHeight - rect.top + 8)}px` }
    : { left: `${clampedLeft}px`, top: `${Math.min(viewportHeight - 200, rect.bottom + 8)}px` };

  return (
    <div
      role="dialog"
      aria-label="Entity mention details"
      data-testid="entity-mention-card"
      style={style}
      className="studio-mention-card"
    >
      <div className="flex items-start justify-between gap-2 border-b border-[var(--border-subtle)] pb-2">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="rounded bg-[var(--accent-soft)] px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-[var(--accent-ink)]">
              {entity.kind}
            </span>
            <strong data-testid="mention-card-title" className="truncate text-sm font-semibold text-[var(--ink-primary)]">
              {entity.authorLabel}
            </strong>
          </div>
          {matchedTerm.toLocaleLowerCase() !== entity.authorLabel.toLocaleLowerCase() && (
            <p className="mt-0.5 text-[11px] text-[var(--ink-muted)]">Matched alias: “{matchedTerm}”</p>
          )}
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close mention card"
          className="studio-secondary min-h-6 px-1.5 py-0 text-xs"
        >
          ×
        </button>
      </div>

      {candidates.length > 1 && (
        <div className="flex flex-wrap items-center gap-1 text-[11px]">
          <span className="text-[var(--ink-muted)]">Multiple entries:</span>
          {candidates.map((c) => (
            <button
              key={c.id}
              type="button"
              onClick={() => onSwitchCandidate(c.id)}
              className="studio-chip-btn"
              data-active={c.id === entity.id || undefined}
            >
              {c.authorLabel}
            </button>
          ))}
        </div>
      )}

      <div className="space-y-1.5 border-t border-[var(--border-subtle)] pt-2 text-xs">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-semibold uppercase tracking-wide text-[var(--ink-muted)]">
            {mode === "strict_pov" ? "POV-Safe Canon" : "Reader-Safe Canon"} ({boundary})
          </span>
        </div>

        {!canQueryState ? (
          <p className="text-[11px] text-[var(--ink-muted)]">
            {!worldPointId
              ? "Set the time in Scene details to view timeline-safe facts."
              : "Assign a POV character to view Strict POV facts."}
          </p>
        ) : safeState.loading ? (
          <p className="text-[11px] text-[var(--ink-muted)]">Checking temporal eligibility…</p>
        ) : safeState.error ? (
          <p role="alert" className="text-[11px] text-[var(--status-danger-ink)]">
            {safeState.error}
          </p>
        ) : matchingFacts.length === 0 && matchingKnowledge.length === 0 ? (
          <p data-testid="mention-card-empty-facts" className="text-[11px] text-[var(--ink-muted)]">
            No {mode === "strict_pov" ? "POV-eligible" : "reader-revealed"} canon facts established at this point.
          </p>
        ) : (
          <ul data-testid="mention-card-safe-facts" className="space-y-1 text-[11px]">
            {matchingFacts.map((fact) => (
              <li
                key={fact.sourceVersionId}
                className="rounded border border-[var(--border-subtle)] bg-[var(--surface-subtle)] px-2 py-1 text-[var(--ink-primary)]"
              >
                {formatFactLine(fact)}
              </li>
            ))}
            {matchingKnowledge.map((k) => (
              <li
                key={k.sourceVersionId}
                className="rounded border border-[var(--border-subtle)] bg-[var(--surface-subtle)] px-2 py-1 text-[var(--ink-primary)]"
              >
                POV {k.stance}: {formatFactLine(k.target)}
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-2">
        <button
          type="button"
          data-testid="mention-toggle-author-notes"
          aria-pressed={showAuthorNotes}
          onClick={() => setShowAuthorNotes((prev) => !prev)}
          className="studio-secondary min-h-6 px-2 py-0.5 text-[11px]"
        >
          {showAuthorNotes ? "Hide Author Notes" : "Show Author Notes"}
        </button>
        <button
          type="button"
          data-testid="mention-open-codex"
          onClick={() => {
            onClose();
            onSelectEntityInCodex(entity.id);
          }}
          className="studio-tool-link text-[11px]"
        >
          Open in Codex
        </button>
      </div>

      {showAuthorNotes && (
        <div
          data-testid="mention-author-notes-box"
          className="space-y-1.5 rounded border border-[var(--status-warn-dot)] bg-[var(--status-warn-bg)] p-2 text-[11px] text-[var(--status-warn-ink)]"
        >
          <div className="font-semibold">Author-Only Notes (never sent to AI)</div>
          <p className="whitespace-pre-wrap text-[var(--ink-primary)]">
            {entity.authorNotes || "No private notes recorded."}
          </p>
          {(entity.aliases?.length ?? 0) > 0 && (
            <div className="flex flex-wrap gap-1">
              {entity.aliases.map((a) => (
                <span
                  key={a.id}
                  className="rounded border border-[var(--border-subtle)] bg-[var(--surface-subtle)] px-1.5 py-0.5 text-[10px] text-[var(--ink-secondary)]"
                >
                  {a.alias}
                </span>
              ))}
            </div>
          )}
          {(entity.attributes?.length ?? 0) > 0 && (
            <dl className="grid grid-cols-[auto_1fr] gap-x-2 gap-y-0.5 text-[11px]">
              {entity.attributes.filter(attr => !attr.attrKey.startsWith("connection:")).slice(0, 4).map((attr) => (
                <div key={attr.id} className="contents">
                  <dt className="font-medium text-[var(--ink-muted)]">{attr.attrKey}:</dt>
                  <dd className="truncate text-[var(--ink-primary)]">{attr.attrValue || "—"}</dd>
                </div>
              ))}
            </dl>
          )}
          {authorInspection.loading && <p>Loading withheld facts…</p>}
          {authorInspection.error && <p className="text-[var(--status-danger-ink)]">{authorInspection.error}</p>}
          {authorInspection.data && authorInspection.data.withheld.length > 0 && (
            <div className="pt-1">
              <div className="font-semibold">Scene withheld items ({authorInspection.data.withheld.length})</div>
              <ul className="mt-1 space-y-0.5 text-[10px]">
                {authorInspection.data.withheld.slice(0, 4).map((w) => (
                  <li key={w.versionId}>
                    {w.kind} · {w.predicate || "fact"}: {Object.values(w.value).filter(Boolean).join(" ") || w.reason} (
                    {w.reason.replaceAll("_", " ")})
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
