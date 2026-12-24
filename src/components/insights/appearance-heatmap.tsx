"use client";

import type { ProjectAnalyticsDto } from "../../services/insights-service.ts";

export function AppearanceHeatmap({ analytics }: { analytics: ProjectAnalyticsDto }) {
  const cellLookup = new Map<string, (typeof analytics.cells)[number]>();
  for (const cell of analytics.cells) {
    cellLookup.set(`${cell.entityId}::${cell.chapterId}`, cell);
  }

  return (
    <section aria-label="Codex Appearance Heatmap" data-testid="appearance-heatmap" className="studio-card space-y-3 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold text-[var(--ink-primary)]">Appearance Heatmap</h3>
          <p className="text-[var(--ink-muted)]">
            Tracks attached, POV, and prose-mentioned Codex entities per chapter to spot characters who vanish for too long.
          </p>
        </div>
        <span className="text-[11px] text-[var(--ink-muted)]">
          {analytics.entities.length} entities × {analytics.chapters.length} chapters
        </span>
      </div>

      {analytics.entities.length === 0 || analytics.chapters.length === 0 ? (
        <p className="text-[var(--ink-muted)]">Add chapters and Codex entities to inspect chapter presence.</p>
      ) : (
        <div className="overflow-x-auto rounded border border-[var(--border-subtle)]">
          <table className="w-full border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-[var(--border-subtle)] bg-[var(--surface-subtle)] text-[11px] text-[var(--ink-muted)]">
                <th className="px-2.5 py-2">Entity</th>
                {analytics.chapters.map((ch, idx) => (
                  <th key={ch.chapterId} className="px-2 py-2 text-center font-medium" title={ch.chapterTitle}>
                    Ch {idx + 1}
                  </th>
                ))}
                <th className="px-2.5 py-2 text-right">Total</th>
              </tr>
            </thead>
            <tbody>
              {analytics.entities.map((ent) => (
                <tr key={ent.entityId} className="border-b border-[var(--border-subtle)] last:border-b-0">
                  <td className="px-2.5 py-1.5 font-medium text-[var(--ink-primary)]">
                    <span>{ent.authorLabel}</span>
                    <span className="ml-1.5 text-[10px] uppercase text-[var(--ink-muted)]">{ent.kind}</span>
                  </td>
                  {analytics.chapters.map((ch) => {
                    const cell = cellLookup.get(`${ent.entityId}::${ch.chapterId}`);
                    const count = cell?.totalScenes ?? 0;
                    const bg =
                      count === 0
                        ? "transparent"
                        : count === 1
                          ? "color-mix(in srgb, var(--accent-primary) 22%, transparent)"
                          : count === 2
                            ? "color-mix(in srgb, var(--accent-primary) 48%, transparent)"
                            : "var(--accent-primary)";
                    const textColor = count >= 3 ? "var(--surface-paper)" : "var(--ink-primary)";
                    return (
                      <td
                        key={ch.chapterId}
                        className="border-l border-[var(--border-subtle)] px-2 py-1.5 text-center font-mono text-[11px]"
                        style={{ backgroundColor: bg, color: textColor }}
                        title={
                          cell
                            ? `${ent.authorLabel} in ${ch.chapterTitle}: ${cell.totalScenes} scenes (POV: ${cell.povScenes}, Attached: ${cell.attachedScenes}, Mentioned: ${cell.mentionedScenes})`
                            : `${ent.authorLabel} absent in ${ch.chapterTitle}`
                        }
                      >
                        {count > 0 ? count : "·"}
                      </td>
                    );
                  })}
                  <td className="border-l border-[var(--border-subtle)] px-2.5 py-1.5 text-right font-mono text-[var(--ink-secondary)]">
                    {ent.totalAppearances}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
