"use client";

import { useEffect, useMemo, useState } from "react";
import type { CanonFact } from "../domain/canon-command.ts";
import type { CanonCatalog, CanonCatalogItem } from "../services/canon-catalog-service.ts";
import type { EntityDto, ProjectTreeDto, SceneTreeNodeDto, WorldTimePointDto } from "../services/manuscript-service.ts";
import { canonJson, canonKindLabel, fieldClass, primaryButton, sceneOptions, secondaryButton } from "./canon-controls.tsx";
import { CanonFactForm } from "./canon-fact-form.tsx";

type DraftMode = { item: CanonCatalogItem | null; epoch: number } | null;

export function CanonPanel({ tree, currentScene, entities, worldPoints, csrfToken, disabled, onCommitted }: {
  tree: ProjectTreeDto; currentScene: SceneTreeNodeDto | null; entities: EntityDto[]; worldPoints: WorldTimePointDto[];
  csrfToken: string | null; disabled: boolean; onCommitted: (projectId: string, epoch: number, revision: number) => void;
}) {
  const { id: projectId, projectStartBoundaryId } = tree.project;
  const [catalog, setCatalog] = useState<CanonCatalog | null>(null);
  const [draftMode, setDraftMode] = useState<DraftMode>(null);
  const [retracting, setRetracting] = useState<string | null>(null);
  const [retractBusy, setRetractBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  const [reload, setReload] = useState(0);

  useEffect(() => {
    if (!csrfToken) return;
    const request = new AbortController();
    fetch(`/api/v1/canon?projectId=${encodeURIComponent(projectId)}`, {
      headers: { "X-CSRF-Token": csrfToken }, cache: "no-store", signal: request.signal,
    }).then((response) => canonJson<CanonCatalog>(response)).then((result) => {
      if (!request.signal.aborted) { setCatalog(result); setError(null); }
    }).catch((problem: unknown) => {
      if (!request.signal.aborted) setError(problem instanceof Error ? problem.message : "Could not load canon.");
    });
    return () => request.abort();
  }, [csrfToken, projectId, tree.contextEpoch, reload]);

  const scenes = useMemo(() => sceneOptions(tree), [tree]);
  const worldOptions = worldPoints.slice().sort((a, b) => a.ordinal - b.ordinal)
    .map(({ id, label, ordinal }) => ({ id, label: `${label} (#${ordinal})` }));
  const activeBoundaries = scenes.flatMap((scene) => [
    ...(scene.entryBoundaryId ? [{ id: scene.entryBoundaryId, label: `#${scene.seriesOrder} ${scene.label} · Entry` }] : []),
    ...(scene.exitBoundaryId ? [{ id: scene.exitBoundaryId, label: `#${scene.seriesOrder} ${scene.label} · Exit` }] : []),
  ]);
  const boundaryOptions = [
    ...(projectStartBoundaryId ? [{ id: projectStartBoundaryId, label: "Project start" }] : []),
    ...activeBoundaries,
  ];
  const label = (id: string | null, options: { id: string; label: string }[], absent: string, unavailable: string) =>
    id ? options.find((option) => option.id === id)?.label ?? unavailable : absent;
  const entityLabel = (id: string | null) => entities.find((entity) => entity.id === id)?.authorLabel ?? (id ? "Archived entity" : "");

  async function submit(operations: unknown[], epoch: number, success: string) {
    if (!csrfToken) throw new Error("The local session is unavailable. Reload the workspace.");
    const response = await fetch("/api/v1/canon/commits", {
      method: "POST", headers: { "Content-Type": "application/json", "X-CSRF-Token": csrfToken },
      body: JSON.stringify({ projectId, expectedContextEpoch: epoch, idempotencyKey: crypto.randomUUID(), operations }),
    });
    const receipt = await canonJson<{ contextEpoch: number; canonRevision: number }>(response);
    onCommitted(projectId, receipt.contextEpoch, receipt.canonRevision);
    setNotice(success);
    setReload((previous) => previous + 1);
  }

  async function retract(item: CanonCatalogItem) {
    if (retractBusy || !catalog) return;
    setRetractBusy(true);
    setError(null);
    setNotice(null);
    try {
      await submit([{ op: "retract", logicalId: item.logicalId, baseVersionId: item.versionId }], catalog.contextEpoch, "Canon fact retracted.");
      setRetracting(null);
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : "Could not retract canon.");
      setReload((previous) => previous + 1);
    } finally {
      setRetractBusy(false);
    }
  }

  const items = catalog?.items ?? [];
  const filtered = items.filter(({ fact }) => [canonKindLabel[fact.kind], fact.predicate, entityLabel(fact.subjectEntityId), ...Object.values(fact.value)]
    .join(" ").toLowerCase().includes(filter.trim().toLowerCase()));
  function factLabel({ fact }: typeof items[number]) {
    return Object.values(fact.value).filter(Boolean).join(" · ")
      || [entityLabel(fact.subjectEntityId), entityLabel(fact.objectEntityId)].filter(Boolean).join(" · ")
      || canonKindLabel[fact.kind];
  }
  const active = filtered.find(item => item.logicalId === selectedId) ?? filtered[0];
  const fact = active?.fact;
  const canEdit = Boolean(!disabled && csrfToken && catalog && catalog.contextEpoch >= tree.contextEpoch && projectStartBoundaryId && !retractBusy);
  return (
    <aside aria-label="Canon library" className="studio-library">
      <header className="studio-panel-head">
        <div><h2>Canon</h2><p>Browse approved facts, recorded evidence, and current versions.</p></div>
        <button type="button" className={primaryButton} disabled={!canEdit} onClick={() => {
          if (catalog) { setNotice(null); setDraftMode({ item: null, epoch: catalog.contextEpoch }); }
        }}>New canon fact</button>
      </header>
      {notice && <p role="status" className="text-xs text-[var(--status-ok-ink)]">{notice}</p>}
      {error && <div role="alert" className="space-y-2 text-xs text-[var(--status-danger-ink)]"><p>{error}</p>
        <button type="button" className={secondaryButton} onClick={() => setReload((previous) => previous + 1)}>Reload canon</button>
      </div>}
      {!catalog && !error && <p role="status" className="text-xs text-[var(--ink-muted)]">Loading canon…</p>}
      {catalog && items.length === 0 && <p className="studio-empty">No canon facts yet.</p>}
      {items.length > 0 && <input type="search" aria-label="Filter canon" placeholder="Find a canon fact" className={fieldClass} value={filter} onChange={(event) => setFilter(event.target.value)} />}
      {items.length > 0 && filtered.length === 0 && <p className="text-xs text-[var(--ink-muted)]">No matching canon facts.</p>}
      {active && fact && <div className="studio-split">
      <ul className="studio-list studio-index" aria-label="Canon facts">
        {filtered.map((item) => {
          const { fact } = item;
          const summary = factLabel(item);
          return <li key={item.logicalId}>
            <button type="button" className="studio-record" aria-current={item.logicalId === active.logicalId ? "true" : undefined}
              onClick={() => { setSelectedId(item.logicalId); setRetracting(null); }}>
              <strong>{summary.length > 100 ? `${summary.slice(0, 100)}…` : summary}</strong>
              <small>{canonKindLabel[fact.kind]} · v{item.versionNo} · {item.lifecycle} · {item.freshness}</small>
            </button>
          </li>;
        })}
      </ul>
      <article key={active.logicalId} aria-label="Canon fact details" className="studio-card studio-detail space-y-3">
          <h3 className="studio-detail-title">{factLabel(active)}</h3>
          <p className="studio-count">{canonKindLabel[fact.kind]} · Version {active.versionNo} · {active.lifecycle} · {active.freshness}</p>
        <dl className="grid grid-cols-[auto_1fr] gap-x-2 gap-y-1 text-[var(--ink-secondary)]">
          <dt>Predicate</dt><dd>{fact.predicate || "—"}</dd>
          <dt>Audience</dt><dd>{fact.audience}</dd>
          <dt>World interval</dt><dd>{fact.temporalMode === "atemporal" ? "Atemporal" : `${label(fact.worldFromId, worldOptions, "Unknown", "Unavailable point")} → ${label(fact.worldToId, worldOptions, "Open-ended", "Unavailable point")}`}</dd>
          <dt>Reveal</dt><dd>{label(fact.revealBoundaryId, boundaryOptions, "Unknown", "Archived boundary")}</dd>
          <dt>Hide</dt><dd>{label(fact.hideBoundaryId, boundaryOptions, "Open-ended", "Archived boundary")}</dd>
          <dt>Version</dt><dd className="font-mono [overflow-wrap:anywhere]">{active.versionId}</dd>
        </dl>
        {fact.evidence.map((span, index) => <blockquote key={index} className="studio-evidence">
          <p className="whitespace-pre-wrap">{span.quote}</p>
          <p className="mt-1 text-[var(--ink-muted)]">{label(span.sceneId, scenes, "Unknown source", "Archived source")} · {span.current ? "Current revision" : "Stale source"}</p>
          <code className="text-[var(--ink-muted)] [overflow-wrap:anywhere]">{span.sourceRevisionId}</code>
        </blockquote>)}
        <div className="flex flex-wrap gap-2">
          <button type="button" className={secondaryButton} disabled={!canEdit} onClick={() => {
            if (catalog) { setNotice(null); setDraftMode({ item: active, epoch: catalog.contextEpoch }); }
          }}>{active.lifecycle === "retracted" ? "Append to reactivate" : "Edit fact"}</button>
          {active.lifecycle === "active" && (retracting === active.logicalId ? <>
            <button type="button" className={secondaryButton} disabled={!canEdit} onClick={() => void retract(active)}>Confirm retraction</button>
            <button type="button" className={secondaryButton} disabled={retractBusy} onClick={() => setRetracting(null)}>Cancel</button>
          </> : <button type="button" className={secondaryButton} disabled={!canEdit} onClick={() => setRetracting(active.logicalId)}>Retract fact</button>)}
        </div>
      </article>
      </div>}
      {draftMode && projectStartBoundaryId && (
        <CanonFactForm item={draftMode.item} projectId={projectId} startBoundary={projectStartBoundaryId}
          defaultWorldPoint={currentScene?.worldEntryId ?? null} selectedSceneId={currentScene?.id ?? null}
          scenes={scenes} boundaryOptions={boundaryOptions} worldOptions={worldOptions} entities={entities} items={items}
          onClose={() => setDraftMode(null)} onSave={(fact: CanonFact) => {
            const item = draftMode.item;
            return submit([item ? { op: "append", logicalId: item.logicalId, baseVersionId: item.versionId, fact }
              : { op: "create", fact }], draftMode.epoch, item ? "New canon version saved." : "Canon fact created.");
          }} />
      )}
    </aside>
  );
}
