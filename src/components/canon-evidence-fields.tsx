"use client";

import { useEffect, useRef, useState } from "react";
import type { CatalogEvidence } from "../services/canon-catalog-service.ts";
import type { SceneDetailDto } from "../services/manuscript-service.ts";
import { CanonSelect, canonJson, fieldClass, secondaryButton, type CanonOption } from "./canon-controls.tsx";

export function CanonEvidenceFields({ projectId, scenes, selectedSceneId, evidence, sourceRevisionId, onChange }: {
  projectId: string; scenes: CanonOption[]; selectedSceneId: string | null; evidence: CatalogEvidence[];
  sourceRevisionId: string | null; onChange: (evidence: CatalogEvidence[], sourceRevisionId: string | null) => void;
}) {
  const [sceneId, setSceneId] = useState(selectedSceneId ?? "");
  const [saved, setSaved] = useState<SceneDetailDto | null>(null);
  const [adding, setAdding] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selection, setSelection] = useState({ start: 0, end: 0 });
  const request = useRef<AbortController | null>(null);

  useEffect(() => () => request.current?.abort(), []);

  async function loadRevision() {
    request.current?.abort();
    const aborter = new AbortController();
    request.current = aborter;
    setLoading(true);
    setError(null);
    setSaved(null);
    setSelection({ start: 0, end: 0 });
    try {
      const response = await fetch(`/api/v1/scenes/${encodeURIComponent(sceneId)}?projectId=${encodeURIComponent(projectId)}`, {
        cache: "no-store", signal: aborter.signal,
      });
      const detail = await canonJson<SceneDetailDto>(response);
      if (!aborter.signal.aborted) setSaved(detail);
    } catch (problem) {
      if (!aborter.signal.aborted) setError(problem instanceof Error ? problem.message : "Could not load saved prose.");
    } finally {
      if (!aborter.signal.aborted) setLoading(false);
    }
  }

  function addSelection() {
    if (!saved || selection.start >= selection.end) return;
    const revision = saved.currentRevision;
    const span: CatalogEvidence = {
      sceneId: saved.scene.id, current: true, sourceRevisionId: revision.id, contentHash: revision.contentHash,
      startUtf16: selection.start, endUtf16: selection.end,
      quote: revision.proseText.slice(selection.start, selection.end),
    };
    if (evidence.some((row) => row.sourceRevisionId === span.sourceRevisionId && row.startUtf16 === span.startUtf16 && row.endUtf16 === span.endUtf16)) {
      setError("This selection is already attached.");
      return;
    }
    onChange([...evidence, span], sourceRevisionId ?? span.sourceRevisionId);
    setAdding(false);
    setError(null);
  }

  return (
    <fieldset className="space-y-3 rounded-lg border border-[var(--border-subtle)] p-3">
      <legend className="px-1.5 text-sm font-semibold">Source evidence</legend>
      {evidence.length === 0 && <p className="text-xs text-[var(--ink-muted)]">No manuscript evidence attached.</p>}
      {evidence.map((span, index) => (
        <div className="rounded border border-[var(--border-subtle)] bg-[var(--surface-paper)] p-2" key={index}>
          <blockquote className="whitespace-pre-wrap break-words text-sm">{span.quote}</blockquote>
          <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-[var(--ink-muted)]">
            <span>{scenes.find(({ id }) => id === span.sceneId)?.label ?? "Archived source scene"} · {span.current ? "Current when selected" : "Stale source"}</span>
            {sourceRevisionId === span.sourceRevisionId && <span>Primary revision</span>}
            <button type="button" className={secondaryButton} onClick={() => {
              const remaining = evidence.filter((_, at) => at !== index);
              const primary = remaining.some((row) => row.sourceRevisionId === sourceRevisionId) ? sourceRevisionId : remaining[0]?.sourceRevisionId ?? null;
              onChange(remaining, primary);
            }}>Remove evidence {index + 1}</button>
          </div>
        </div>
      ))}
      {adding ? (
        <div className="space-y-2">
          <CanonSelect label="Evidence source scene" value={sceneId} options={scenes} empty="Choose a scene" onChange={(id) => {
            request.current?.abort();
            setLoading(false);
            setSaved(null);
            setError(null);
            setSceneId(id);
          }} />
          <button type="button" className={secondaryButton} disabled={!sceneId || loading} onClick={() => void loadRevision()}>
            {loading ? "Loading saved prose…" : "Load saved prose"}
          </button>
          {saved && (
            <label className="block text-xs font-medium text-[var(--ink-secondary)]">
              Select a quotation in the saved prose
              <textarea className={`${fieldClass} mt-1`} rows={5} readOnly value={saved.currentRevision.proseText}
                onSelect={(event) => setSelection({ start: event.currentTarget.selectionStart, end: event.currentTarget.selectionEnd })} />
            </label>
          )}
          <div className="flex gap-2">
            <button type="button" className={secondaryButton} disabled={!saved || selection.start >= selection.end} onClick={addSelection}>Attach quotation</button>
            <button type="button" className={secondaryButton} onClick={() => {
              request.current?.abort(); setLoading(false); setAdding(false); setSaved(null); setError(null);
            }}>Cancel evidence selection</button>
          </div>
          {error && <p role="alert" className="text-xs text-[var(--status-danger-ink)]">{error}</p>}
        </div>
      ) : <button type="button" className={secondaryButton} onClick={() => setAdding(true)}>Add evidence</button>}
    </fieldset>
  );
}
