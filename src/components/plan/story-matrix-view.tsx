"use client";

import { useState } from "react";
import { useManuscript } from "../workspace/manuscript-store.tsx";

export function StoryMatrixView({ onOpenInWrite }: { onOpenInWrite: (sceneId: string) => void }) {
  const { tree, entities, selectedScene, continuitySummary } = useManuscript();
  const [filterSubplot, setFilterSubplot] = useState<string>("all");
  const [showUnassignedOnly, setShowUnassignedOnly] = useState(false);

  if (!tree) {
    return <p className="studio-empty">Select or create a project to inspect the Story Matrix.</p>;
  }

  const entityMap = new Map(entities.map((e) => [e.id, e.authorLabel]));
  const rows = tree.books.flatMap((book) =>
    book.chapters.flatMap((chapter) =>
      chapter.scenes.map((scene) => ({
        bookTitle: book.title,
        chapterTitle: chapter.title,
        scene,
      })),
    ),
  ).map((row, globalIdx) => ({ ...row, readerOrder: globalIdx + 1 }));

  const colorTags = Array.from(
    new Set(rows.map((r) => r.scene.colorTag).filter((c): c is string => Boolean(c))),
  ).sort();

  const filtered = rows.filter((row) => {
    if (filterSubplot !== "all" && row.scene.colorTag !== filterSubplot) return false;
    if (showUnassignedOnly && row.scene.worldEntryId && row.scene.worldExitId && row.scene.povEntityId) {
      return false;
    }
    return true;
  });

  const staleCount = continuitySummary?.staleCount ?? 0;
  const diagnosticCount = continuitySummary?.diagnosticCount ?? 0;

  return (
    <section aria-label="Story matrix" data-testid="plan-story-matrix-view" className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-subtle)] px-3 py-2 text-xs">
        <div className="flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-1.5 text-[var(--ink-secondary)]">
            <span>Track / Color</span>
            <select
              aria-label="Filter matrix by track"
              value={filterSubplot}
              onChange={(e) => setFilterSubplot(e.target.value)}
              className="studio-tool-select"
            >
              <option value="all">All tracks</option>
              {colorTags.map((tag) => (
                <option key={tag} value={tag}>
                  {tag}
                </option>
              ))}
            </select>
          </label>
          <label className="flex items-center gap-1.5 text-[var(--ink-secondary)]">
            <input
              type="checkbox"
              checked={showUnassignedOnly}
              onChange={(e) => setShowUnassignedOnly(e.target.checked)}
            />
            <span>Gaps only (missing POV or world time)</span>
          </label>
        </div>
        <span className="text-[var(--ink-muted)]">
          Project continuity: {staleCount} stale · {diagnosticCount} diagnostics
        </span>
      </div>

      <div className="overflow-x-auto rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-paper)]">
        <table className="w-full border-collapse text-left text-xs">
          <thead>
            <tr className="border-b border-[var(--border-subtle)] bg-[var(--surface-subtle)] text-[11px] uppercase tracking-wide text-[var(--ink-muted)]">
              <th className="px-3 py-2">#</th>
              <th className="px-3 py-2">Scene</th>
              <th className="px-3 py-2">Chapter</th>
              <th className="px-3 py-2">POV</th>
              <th className="px-3 py-2">World Time</th>
              <th className="px-3 py-2">Track</th>
              <th className="px-3 py-2">Status</th>
              <th className="px-3 py-2 text-right">Words</th>
              <th className="px-3 py-2">Synopsis</th>
            </tr>
          </thead>
          <tbody>
            {filtered.map((row) => {
              const { scene } = row;
              const isSelected = selectedScene?.scene.id === scene.id;
              const pov = scene.povEntityId ? (entityMap.get(scene.povEntityId) ?? "Unknown") : "—";
              const worldLabel =
                scene.worldEntryOrdinal !== null
                  ? `#${scene.worldEntryOrdinal} ${scene.worldEntryLabel ?? ""}${
                      scene.worldExitOrdinal !== null && scene.worldExitOrdinal !== scene.worldEntryOrdinal
                        ? ` → #${scene.worldExitOrdinal}`
                        : ""
                    }`
                  : "Unassigned";
              return (
                <tr
                  key={scene.id}
                  data-testid={`matrix-row-${scene.id}`}
                  className={`border-b border-[var(--border-subtle)] last:border-b-0 ${isSelected ? "bg-[var(--accent-soft)]" : "hover:bg-[var(--surface-hover)]"}`}
                >
                  <td className="px-3 py-2 font-mono text-[var(--ink-muted)]">{scene.seriesOrder ?? row.readerOrder}</td>
                  <td className="px-3 py-2 font-medium text-[var(--ink-primary)]">
                    <button
                      type="button"
                      onClick={() => {
                        onOpenInWrite(scene.id);
                      }}
                      className="text-left hover:underline"
                    >
                      {scene.title}
                    </button>
                  </td>
                  <td className="px-3 py-2 text-[var(--ink-secondary)]">{row.chapterTitle}</td>
                  <td className="px-3 py-2">
                    {scene.povEntityId ? (
                      <span className="studio-pill">{pov}</span>
                    ) : (
                      <span className="text-[var(--status-warn-ink)]">Unassigned</span>
                    )}
                  </td>
                  <td className="px-3 py-2">
                    {scene.worldEntryOrdinal !== null ? (
                      <span className="studio-pill">{worldLabel}</span>
                    ) : (
                      <span className="text-[var(--status-warn-ink)]">Unassigned</span>
                    )}
                  </td>
                  <td className="px-3 py-2 text-[var(--ink-secondary)]">{scene.colorTag ?? "Main"}</td>
                  <td className="px-3 py-2 capitalize text-[var(--ink-secondary)]">{scene.status}</td>
                  <td className="px-3 py-2 text-right font-mono text-[var(--ink-secondary)]">
                    {scene.wordCount.toLocaleString()}
                  </td>
                  <td className="max-w-xs truncate px-3 py-2 text-[var(--ink-muted)]" title={scene.synopsis}>
                    {scene.synopsis || "—"}
                  </td>
                </tr>
              );
            })}
            {filtered.length === 0 && (
              <tr>
                <td colSpan={9} className="px-3 py-6 text-center text-[var(--ink-muted)]">
                  No scenes match the current matrix filter.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}
