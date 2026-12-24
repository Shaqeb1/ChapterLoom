"use client";

import { useEffect, useState } from "react";
import type { AuthorStateInspection } from "../../domain/scene-state.ts";
import type { createContextCompilerService } from "../../services/context-compiler-service.ts";
import type { EntityDto, SceneDetailDto } from "../../services/manuscript-service.ts";

export type CompiledContextBundle = ReturnType<
  ReturnType<typeof createContextCompilerService>["compileSceneContext"]
>;
export type CowriterMode = "strict_pov" | "reader_safe" | "author_planning";

const MODE_OPTIONS: Array<{ value: CowriterMode; label: string; hint: string }> = [
  {
    value: "strict_pov",
    label: "Strict POV",
    hint: "Only facts the viewpoint character knows or observed by this moment.",
  },
  {
    value: "reader_safe",
    label: "Reader Safe",
    hint: "Facts revealed to the reader up to this scene boundary, hiding later reveals.",
  },
  {
    value: "author_planning",
    label: "Author Planning",
    hint: "Full timeline planning context; never exposes private Notes locked fields unless allowed.",
  },
];

export interface ContextShieldPanelProps {
  projectId: string | null;
  scene: SceneDetailDto | null;
  entities: EntityDto[];
  csrfToken: string | null;
  mode: CowriterMode;
  onModeChange: (mode: CowriterMode) => void;
  boundary: "entry" | "exit";
  povEntityId: string;
  compiledBundle: CompiledContextBundle | null;
  excludedVersionIds: string[];
  excludedPassageIds: string[];
  onExcludeVersions: (versionIds: string[]) => void;
  onExcludePassage: (passageId: string) => void;
  onClearExclusions: () => void;
  draftEstimateChars: number;
}

export function ContextShieldPanel({
  projectId,
  scene,
  entities,
  csrfToken,
  mode,
  onModeChange,
  boundary,
  povEntityId,
  compiledBundle,
  excludedVersionIds,
  excludedPassageIds,
  onExcludeVersions,
  onExcludePassage,
  onClearExclusions,
  draftEstimateChars,
}: ContextShieldPanelProps) {
  const [shieldOpen, setShieldOpen] = useState(false);
  const [shieldState, setShieldState] = useState<{
    loading: boolean;
    error: string | null;
    data: AuthorStateInspection | null;
  }>({ loading: false, error: null, data: null });

  const sceneId = scene?.scene.id ?? null;
  const worldPointId = scene
    ? boundary === "entry"
      ? scene.scene.worldEntryId
      : scene.scene.worldExitId
    : null;
  const effectiveShieldMode = mode === "strict_pov" && (povEntityId || scene?.scene.povEntityId)
    ? "strict_pov"
    : "reader_safe";
  const effectivePovId = povEntityId || scene?.scene.povEntityId || "";

  useEffect(() => {
    setShieldOpen(false);
    setShieldState({ loading: false, error: null, data: null });
  }, [sceneId, boundary, mode, effectivePovId]);

  useEffect(() => {
    if (!shieldOpen || !projectId || !sceneId || !worldPointId) return;
    const controller = new AbortController();
    setShieldState((prev) => ({ ...prev, loading: true, error: null }));

    const query = new URLSearchParams({
      projectId,
      boundary,
      mode: effectiveShieldMode,
    });
    if (effectiveShieldMode === "strict_pov" && effectivePovId) {
      query.set("povEntityId", effectivePovId);
    }

    fetch(`/api/v1/scenes/${encodeURIComponent(sceneId)}/author-inspection?${query.toString()}`, {
      cache: "no-store",
      headers: csrfToken ? { "X-CSRF-Token": csrfToken } : undefined,
      signal: controller.signal,
    })
      .then(async (res) => {
        const body = (await res.json()) as AuthorStateInspection & { error?: { message?: string } };
        if (!res.ok) throw new Error(body.error?.message ?? "Could not inspect withheld context.");
        if (!controller.signal.aborted) {
          setShieldState({ loading: false, error: null, data: body });
        }
      })
      .catch((err) => {
        if (!controller.signal.aborted) {
          setShieldState({
            loading: false,
            error: err instanceof Error ? err.message : "Could not inspect withheld facts.",
            data: null,
          });
        }
      });

    return () => controller.abort();
  }, [shieldOpen, projectId, sceneId, worldPointId, boundary, effectiveShieldMode, effectivePovId, csrfToken, scene?.contextEpoch]);

  const entityNameById = new Map(entities.map((e) => [e.id, e.authorLabel]));
  const totalTokens = compiledBundle
    ? compiledBundle.totalEstimatedTokens
    : Math.max(0, Math.ceil(draftEstimateChars / 4));
  const capacityTokens = compiledBundle
    ? Math.max(1, compiledBundle.budget.availableInput)
    : 6000;
  const usagePct = Math.min(100, Math.round((totalTokens / capacityTokens) * 100));
  const meterTone =
    usagePct >= 90
      ? "var(--status-danger-dot)"
      : usagePct >= 70
        ? "var(--status-warn-dot)"
        : "var(--status-ok-dot)";

  const chipItems = compiledBundle
    ? compiledBundle.safeTrace.filter(
        (item) => Boolean(item.passageId) || item.sourceVersionIds.length > 0,
      )
    : [];

  return (
    <div className="space-y-2.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-subtle)] p-2.5 text-xs">
      {/* Mode Pills */}
      <div className="space-y-1">
        <div className="text-[11px] font-semibold uppercase tracking-wide text-[var(--ink-muted)]">
          Knowledge &amp; Context Mode
        </div>
        <div role="group" aria-label="Context mode" className="grid grid-cols-3 gap-1">
          {MODE_OPTIONS.map((option) => (
            <button
              key={option.value}
              type="button"
              data-testid={`cowriter-mode-${option.value}`}
              aria-pressed={mode === option.value}
              title={option.hint}
              onClick={() => onModeChange(option.value)}
              className="studio-chip-btn justify-center py-1 text-[11px]"
              data-active={mode === option.value || undefined}
            >
              {option.label}
            </button>
          ))}
        </div>
      </div>

      {/* Live Context Token Meter */}
      <div data-testid="cowriter-token-meter" className="space-y-1 border-t border-[var(--border-subtle)] pt-2">
        <div className="flex items-center justify-between gap-2 text-[11px]">
          <span className="font-medium text-[var(--ink-secondary)]">
            {compiledBundle ? "Compiled Context Budget" : "Estimated Draft Prompt"}
          </span>
          <span className="font-mono text-[var(--ink-primary)]">
            {totalTokens.toLocaleString()} / {capacityTokens.toLocaleString()} tok ({usagePct}%)
          </span>
        </div>
        <div
          aria-hidden="true"
          className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--border-subtle)]"
        >
          <div
            style={{ width: `${usagePct}%`, backgroundColor: meterTone }}
            className="h-full transition-[width] duration-200"
          />
        </div>
        {compiledBundle && compiledBundle.omittedCounts.budget > 0 && (
          <p className="text-[10px] text-[var(--status-warn-ink)]">
            {compiledBundle.omittedCounts.budget} lower-priority item(s) omitted to preserve response headroom.
          </p>
        )}
      </div>

      {/* Inspectable & Removable Included Context Chips */}
      {(chipItems.length > 0 || excludedVersionIds.length > 0 || excludedPassageIds.length > 0) && (
        <div data-testid="cowriter-context-chips" className="space-y-1.5 border-t border-[var(--border-subtle)] pt-2">
          <div className="flex items-center justify-between gap-2 text-[11px]">
            <span className="font-medium text-[var(--ink-secondary)]">
              Included Context ({chipItems.length})
            </span>
            {(excludedVersionIds.length > 0 || excludedPassageIds.length > 0) && (
              <button
                type="button"
                data-testid="cowriter-restore-exclusions"
                onClick={onClearExclusions}
                className="text-[10px] font-medium text-[var(--accent-ink)] underline-offset-2 hover:underline"
              >
                Restore {excludedVersionIds.length + excludedPassageIds.length} excluded
              </button>
            )}
          </div>
          <div className="flex flex-wrap gap-1">
            {chipItems.map((trace, index) => {
              const targetId = trace.passageId ?? trace.sourceVersionIds[0] ?? trace.id;
              const chipKind = trace.passageId ? "passage" : "fact";
              const chipLabel = `${trace.section} (${trace.estimatedTokens}t)`;
              const canRemove = Boolean(trace.passageId || trace.sourceVersionIds.length > 0);
              return (
                <span
                  key={`${trace.id}:${index}`}
                  data-testid={`cowriter-chip-${chipKind}-${targetId}`}
                  className="inline-flex items-center gap-1 rounded border border-[var(--border-subtle)] bg-[var(--surface-paper)] px-1.5 py-0.5 text-[10px] text-[var(--ink-primary)]"
                >
                  <span className="max-w-[170px] truncate" title={chipLabel}>
                    {chipLabel}
                  </span>
                  {canRemove && (
                    <button
                      type="button"
                      data-testid={`cowriter-chip-remove-${targetId}`}
                      aria-label={`Exclude ${trace.section}`}
                      onClick={() =>
                        trace.passageId
                          ? onExcludePassage(trace.passageId)
                          : onExcludeVersions(trace.sourceVersionIds)
                      }
                      className="text-[var(--ink-muted)] hover:text-[var(--status-danger-ink)]"
                    >
                      ×
                    </button>
                  )}
                </span>
              );
            })}
          </div>
        </div>
      )}

      {/* On-Demand Spoiler Shield */}
      <div data-testid="cowriter-spoiler-shield" className="border-t border-[var(--border-subtle)] pt-2">
        <button
          type="button"
          data-testid="cowriter-spoiler-shield-toggle"
          aria-expanded={shieldOpen}
          disabled={!sceneId || !worldPointId}
          onClick={() => setShieldOpen((prev) => !prev)}
          className="flex w-full items-center justify-between gap-2 text-left text-[11px] font-semibold text-[var(--ink-secondary)] disabled:opacity-50"
        >
          <span>Spoiler Shield (Withheld Facts)</span>
          <span>{shieldOpen ? "Hide ▲" : "Inspect ▼"}</span>
        </button>

        {shieldOpen && (
          <div data-testid="cowriter-spoiler-shield-body" className="mt-2 space-y-1.5">
            {!worldPointId ? (
              <p className="text-[11px] text-[var(--ink-muted)]">
                Set World Time on this boundary to inspect Spoiler Shield withholdings.
              </p>
            ) : shieldState.loading ? (
              <p className="text-[11px] text-[var(--ink-muted)]">Inspecting timeline gates…</p>
            ) : shieldState.error ? (
              <p role="alert" className="text-[11px] text-[var(--status-danger-ink)]">
                {shieldState.error}
              </p>
            ) : shieldState.data && shieldState.data.withheld.length === 0 ? (
              <p className="text-[11px] text-[var(--ink-muted)]">
                No spoilers withheld at this {boundary} boundary
                {effectivePovId && entityNameById.get(effectivePovId)
                  ? ` for ${entityNameById.get(effectivePovId)}`
                  : ""}
                .
              </p>
            ) : (
              <ul className="max-h-40 space-y-1 overflow-y-auto text-[11px]">
                {(shieldState.data?.withheld ?? []).map((item) => (
                  <li
                    key={item.versionId}
                    className="rounded border border-[var(--border-subtle)] bg-[var(--surface-paper)] px-2 py-1"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-[var(--ink-primary)]">
                        {item.kind} · {item.predicate || "claim"}
                      </span>
                      <span className="rounded bg-[var(--status-warn-bg)] px-1 py-0.5 text-[10px] text-[var(--status-warn-ink)]">
                        {item.reason.replaceAll("_", " ")}
                      </span>
                    </div>
                    {Object.values(item.value).filter(Boolean).length > 0 && (
                      <p className="mt-0.5 truncate text-[10px] text-[var(--ink-secondary)]">
                        {Object.values(item.value).filter(Boolean).join(" · ")}
                      </p>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
