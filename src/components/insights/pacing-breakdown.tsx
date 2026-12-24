"use client";

import type { ProjectAnalyticsDto } from "../../services/insights-service.ts";

export function PacingBreakdown({ analytics }: { analytics: ProjectAnalyticsDto }) {
  const maxPovWords = Math.max(1, ...analytics.povBreakdown.map((p) => p.wordCount));
  const maxChapterWords = Math.max(1, ...analytics.chapters.map((c) => c.wordCount));

  return (
    <div className="grid gap-4 md:grid-cols-2">
      <section aria-label="POV Word Count Breakdown" className="studio-card space-y-3 text-xs">
        <h3 className="text-sm font-semibold text-[var(--ink-primary)]">POV Balance</h3>
        {analytics.povBreakdown.length === 0 ? (
          <p className="text-[var(--ink-muted)]">No scenes drafted yet.</p>
        ) : (
          <div className="space-y-2">
            {analytics.povBreakdown.map((row) => {
              const pct = Math.round((row.wordCount / maxPovWords) * 100);
              const share =
                analytics.totalWords > 0 ? Math.round((row.wordCount / analytics.totalWords) * 100) : 0;
              return (
                <div key={row.entityId ?? "unassigned"} className="space-y-1">
                  <div className="flex items-center justify-between">
                    <span className="font-medium text-[var(--ink-primary)]">{row.label}</span>
                    <span className="font-mono text-[11px] text-[var(--ink-muted)]">
                      {row.wordCount.toLocaleString()}w ({share}% · {row.sceneCount}sc)
                    </span>
                  </div>
                  <div className="h-2 overflow-hidden rounded-full bg-[var(--surface-subtle)]">
                    <div className="h-full bg-[var(--accent-primary)]" style={{ width: `${pct}%` }} />
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      <section aria-label="Chapter Pacing Breakdown" className="studio-card space-y-3 text-xs">
        <h3 className="text-sm font-semibold text-[var(--ink-primary)]">Chapter Length Variance</h3>
        {analytics.chapters.length === 0 ? (
          <p className="text-[var(--ink-muted)]">No chapters created yet.</p>
        ) : (
          <div className="space-y-2">
            {analytics.chapters.map((ch) => {
              const pct = Math.round((ch.wordCount / maxChapterWords) * 100);
              return (
                <div key={ch.chapterId} className="space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate font-medium text-[var(--ink-primary)]">{ch.chapterTitle}</span>
                    <span className="shrink-0 font-mono text-[11px] text-[var(--ink-muted)]">
                      {ch.wordCount.toLocaleString()}w ({ch.sceneCount}sc)
                    </span>
                  </div>
                  <div className="h-2 overflow-hidden rounded-full bg-[var(--surface-subtle)]">
                    <div className="h-full bg-[var(--ink-secondary)] opacity-70" style={{ width: `${pct}%` }} />
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
