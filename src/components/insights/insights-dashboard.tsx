"use client";

import { useCallback, useEffect, useState } from "react";
import type { ProjectAnalyticsDto, WritingSessionsSummaryDto } from "../../services/insights-service.ts";
import { useWorkspaceLayout } from "../workspace/layout-store.tsx";
import { useManuscript } from "../workspace/manuscript-store.tsx";
import { AppearanceHeatmap } from "./appearance-heatmap.tsx";
import { PacingBreakdown } from "./pacing-breakdown.tsx";
import { WritingGoalsCard } from "./writing-goals-card.tsx";

export function InsightsDashboard() {
  const layout = useWorkspaceLayout();
  const { tree, csrfToken } = useManuscript();
  const projectId = tree?.project.id ?? null;

  const [analytics, setAnalytics] = useState<ProjectAnalyticsDto | null>(null);
  const [sessions, setSessions] = useState<WritingSessionsSummaryDto | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    if (!projectId || !csrfToken) return;
    setError(null);
    try {
      const [aRes, sRes] = await Promise.all([
        fetch(`/api/v1/projects/${encodeURIComponent(projectId)}/analytics`, {
          cache: "no-store",
          headers: { "X-CSRF-Token": csrfToken },
        }),
        fetch(`/api/v1/projects/${encodeURIComponent(projectId)}/writing-sessions`, {
          cache: "no-store",
          headers: { "X-CSRF-Token": csrfToken },
        }),
      ]);
      if (!aRes.ok || !sRes.ok) {
        throw new Error("Could not load manuscript analytics.");
      }
      setAnalytics((await aRes.json()) as ProjectAnalyticsDto);
      setSessions((await sRes.json()) as WritingSessionsSummaryDto);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load analytics.");
    }
  }, [projectId, csrfToken]);

  useEffect(() => {
    void loadAll();
  }, [loadAll, tree?.contextEpoch]);

  if (!projectId) {
    return <p className="studio-empty">Select or create a project to view Insights.</p>;
  }

  return (
    <section aria-label="Manuscript Insights" data-testid="insights-dashboard" className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-3">
        <div>
          <h2 className="text-base font-semibold text-[var(--ink-primary)]">Insights &amp; Analytics</h2>
          <p className="text-xs text-[var(--ink-muted)]">
            Session goals, Codex appearance heatmap, and POV/chapter pacing across your manuscript.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => layout.selectView("notebook")}
            className="studio-secondary min-h-7 px-2.5 py-1 text-xs"
          >
            Open Notebook
          </button>
          <button
            type="button"
            onClick={() => void loadAll()}
            className="studio-secondary min-h-7 px-2.5 py-1 text-xs"
          >
            Refresh
          </button>
        </div>
      </div>

      {error && <p role="alert" className="studio-alert">{error}</p>}

      {!analytics ? (
        <p className="text-xs text-[var(--ink-muted)]">Calculating manuscript analytics…</p>
      ) : (
        <div className="space-y-4">
          <WritingGoalsCard
            projectId={projectId}
            totalWords={analytics.totalWords}
            summary={sessions}
            csrfToken={csrfToken}
            onLogged={() => void loadAll()}
          />
          <PacingBreakdown analytics={analytics} />
          <AppearanceHeatmap analytics={analytics} />
        </div>
      )}
    </section>
  );
}
