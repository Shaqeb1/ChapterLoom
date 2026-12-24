"use client";

import { useEffect, useRef, useState } from "react";
import type { CatalogEvidence } from "../services/canon-catalog-service.ts";
import type { ContinuityEntry, createContinuityService } from "../services/continuity-service.ts";
import type { ProjectTreeDto, SceneDetailDto } from "../services/manuscript-service.ts";
import { canonJson, canonKindLabel, fieldClass, primaryButton, sceneOptions, secondaryButton } from "./canon-controls.tsx";
import { CanonEvidenceFields } from "./canon-evidence-fields.tsx";
import { useWorkspaceLayout } from "./workspace/layout-store.tsx";
import { useManuscript } from "./workspace/manuscript-store.tsx";

type Queue = ReturnType<ReturnType<typeof createContinuityService>["inspect"]>;
type Receipt = { commitId: string; contextEpoch: number; canonRevision: number };
type SaveReview = (path: string, body: object) => Promise<void>;

function entryId(entry: ContinuityEntry) {
  return entry.kind === "canon" ? entry.item.versionId : entry.item.id;
}

function entryLabel(entry: ContinuityEntry) {
  if (entry.kind === "passage") return `${entry.item.kind} · ${entry.item.text.slice(0, 100)}`;
  const { fact } = entry.item;
  return `${canonKindLabel[fact.kind]} · ${Object.values(fact.value).join(" ").slice(0, 100) || fact.predicate}`;
}

function PageButtons({ title, offset, pageSize, total, onChange }: {
  title: string; offset: number; pageSize: number; total: number; onChange: (value: number) => void;
}) {
  if (!offset && total <= pageSize) return null;
  return <nav aria-label={title} className="flex flex-wrap items-center gap-2 text-xs">
    <button type="button" className={secondaryButton} disabled={offset === 0} onClick={() => onChange(Math.max(0, offset - pageSize))}>Previous</button>
    <span>{Math.min(offset + 1, total)}–{Math.min(offset + pageSize, total)} of {total}</span>
    <button type="button" className={secondaryButton} disabled={offset + pageSize >= total} onClick={() => onChange(offset + pageSize)}>Next</button>
  </nav>;
}

export function ContinuityPanel({ tree, csrfToken, disabled, onCommitted }: {
  tree: ProjectTreeDto; csrfToken: string | null; disabled: boolean;
  onCommitted: (projectId: string, epoch: number, canonRevision: number) => void;
}) {
  const layout = useWorkspaceLayout();
  const manuscript = useManuscript();
  const { id: projectId, canonRevision } = tree.project;
  const [queue, setQueue] = useState<Queue | null>(null);
  const [offset, setOffset] = useState(0);
  const [diagnosticOffset, setDiagnosticOffset] = useState(0);
  const [reload, setReload] = useState(0);
  const [review, setReview] = useState<{ entry: ContinuityEntry; epoch: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const attempt = useRef<{ body: string; key: string } | null>(null);
  const reviewRegion = useRef<HTMLDivElement | null>(null);

  useEffect(() => { if (review) reviewRegion.current?.focus(); }, [review]);

  useEffect(() => {
    if (!csrfToken) return;
    const controller = new AbortController();
    const query = new URLSearchParams({ projectId, offset: String(offset), diagnosticOffset: String(diagnosticOffset) });
    fetch(`/api/v1/continuity?${query}`, {
      cache: "no-store", headers: { "X-CSRF-Token": csrfToken }, signal: controller.signal,
    }).then(canonJson<Queue>).then(data => { if (!controller.signal.aborted) setQueue(data); })
      .catch(problem => { if (!controller.signal.aborted) setError(problem.message); });
    return () => controller.abort();
  }, [csrfToken, projectId, tree.contextEpoch, canonRevision, offset, diagnosticOffset, reload]);

  async function submit(path: string, input: object, message: string, useKey: boolean) {
    if (!csrfToken || busy) return;
    setBusy(true); setError(""); setNotice("");
    const signature = JSON.stringify([path, input]);
    if (attempt.current?.body !== signature) attempt.current = { body: signature, key: crypto.randomUUID() };
    try {
      const response = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json", "X-CSRF-Token": csrfToken },
        body: JSON.stringify({ ...input, ...(useKey ? { idempotencyKey: attempt.current.key } : {}) }),
      });
      const receipt = await canonJson<Receipt>(response);
      onCommitted(projectId, receipt.contextEpoch, receipt.canonRevision);
      setNotice(message);
      if (useKey) setReview(null);
      attempt.current = null;
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : "Continuity review could not be saved.");
    } finally {
      setBusy(false);
      setReload(value => value + 1);
    }
  }

  const locked = disabled || busy || !csrfToken || !queue || tree.contextEpoch > queue.contextEpoch;
  const reviewStale = review && Math.max(tree.contextEpoch, queue?.contextEpoch ?? 0) !== review.epoch;
  const unassignedByChapter = tree.books.flatMap((book) =>
    book.chapters
      .map((ch) => ({
        chapterId: ch.id,
        chapterTitle: ch.title,
        scenes: ch.scenes.filter((s) => !s.worldEntryId || !s.worldExitId),
      }))
      .filter((ch) => ch.scenes.length > 0),
  );
  return <section aria-label="Continuity review" className="studio-library">
    <header className="studio-panel-head">
      <div>
      <h2 className="font-serif text-lg font-semibold">Continuity</h2>
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          className={secondaryButton}
          aria-pressed={layout.cadenceMode === "audit"}
          onClick={() => layout.setCadenceMode(layout.cadenceMode === "draft_flow" ? "audit" : "draft_flow")}
        >
          {layout.cadenceMode === "draft_flow" ? "Switch to Audit Mode" : "Switch to Draft Flow"}
        </button>
        <button type="button" className={secondaryButton} disabled={busy || !csrfToken} onClick={() => { setError(""); setReload(value => value + 1); }}>Refresh continuity</button>
      </div>
      </div>
    </header>
    {layout.cadenceMode === "draft_flow" ? (
      <p role="status" className="rounded border border-[var(--border-subtle)] bg-[var(--surface-subtle)] px-3 py-2 text-xs text-[var(--ink-secondary)]">
        Draft Flow active — stale items ({queue?.total ?? 0}) and unassigned scene coordinates are queued calmly without interrupting writing.
      </p>
    ) : (
      <section aria-label="Chapter Reconciliation Queue" className="studio-card space-y-2 text-xs">
        <div className="flex items-center justify-between gap-2">
          <h3 className="font-semibold text-[var(--ink-primary)]">Chapter Reconciliation Queue (Audit Mode)</h3>
          <span className="text-[var(--ink-muted)]">
            {unassignedByChapter.reduce((sum, ch) => sum + ch.scenes.length, 0)} scenes need world coordinates
          </span>
        </div>
        {unassignedByChapter.length === 0 ? (
          <p className="text-[var(--ink-secondary)]">All active scenes have assigned world-time coordinates.</p>
        ) : (
          <ul className="space-y-1.5">
            {unassignedByChapter.map((ch) => (
              <li key={ch.chapterId} className="flex flex-wrap items-center gap-1.5">
                <strong className="text-[var(--ink-secondary)]">{ch.chapterTitle}:</strong>
                {ch.scenes.map((sc) => (
                  <button
                    key={sc.id}
                    type="button"
                    onClick={() => {
                      void manuscript.handleSelectScene(sc.id);
                      layout.selectView("write");
                    }}
                    className="studio-pill hover:border-[var(--accent-primary)]"
                  >
                    {sc.title}
                  </button>
                ))}
              </li>
            ))}
          </ul>
        )}
      </section>
    )}
    {error && <p role="alert" className="text-[var(--status-danger-ink)]">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    {!queue && !error && <p role="status">Loading continuity review…</p>}
    {queue && <>
      <div className="studio-split">
      <section aria-label="Stale canon and passages" className="studio-index space-y-2">
        <h3 className="font-semibold">Needs revalidation</h3>
        {queue.total === 0 && <p>No canon or passages need revalidation.</p>}
        {queue.entries.map(entry => <article key={entryId(entry)} className="studio-card space-y-2">
          <h4 className="font-medium [overflow-wrap:anywhere]">{entryLabel(entry)}</h4>
          <ul className="list-disc space-y-1 pl-4 text-xs">
            {entry.reasons.map(reason => <li key={reason}>{reason}</li>)}
          </ul>
          {entry.dependencies.length > 0 && <DependencyReview dependencies={entry.dependencies} />}
          {entry.kind === "canon" && entry.item.fact.evidence.length > 0 && <details className="text-xs">
            <summary>Recorded quotations</summary>
            {entry.item.fact.evidence.map((span, index) => <blockquote className="mt-2 whitespace-pre-wrap border-l-2 pl-2" key={index}>
              {span.quote}<span className="block [overflow-wrap:anywhere]">{span.sourceRevisionId} · {span.current ? "Current" : "Stale"}</span>
            </blockquote>)}
          </details>}
          <button type="button" className={secondaryButton} disabled={locked || !entry.canRevalidate}
            onClick={() => { setError(""); setNotice(""); setReview({ entry, epoch: queue.contextEpoch }); }}>
            {entry.kind === "canon" ? "Review canon evidence" : "Review passage"}
          </button>
        </article>)}
        <PageButtons title="Stale review pages" offset={offset} pageSize={queue.pageSize} total={queue.total} onChange={setOffset} />
      </section>
      <div className="studio-detail">
      {review ? <div ref={reviewRegion} tabIndex={-1}><RevalidationForm key={entryId(review.entry)} entry={review.entry} tree={tree} disabled={locked || Boolean(reviewStale)}
        stale={Boolean(reviewStale)} onClose={() => setReview(null)} onSave={(path, body) => submit(
          path, { ...body, projectId, expectedContextEpoch: review.epoch },
          review.entry.kind === "canon" ? "Revalidated canon as a new version." : "Approved a replacement passage.", true,
        )} /></div> : <p className="studio-empty">Choose an item to inspect its evidence and revalidate it.</p>}
      </div>
      </div>
      <section aria-label="Advisory diagnostics" className="studio-card space-y-2">
        <h3 className="font-semibold">Advisory diagnostics</h3>
        {queue.diagnosticTotal === 0 && <p>No continuity diagnostics in current canon.</p>}
        {queue.diagnostics.map(diagnostic => <article key={diagnostic.id} className="space-y-2 rounded border border-[var(--border-subtle)] bg-[var(--surface-paper)] p-2.5 text-[var(--ink-primary)]">
          <p>{diagnostic.reason}</p>
          <ul className="list-disc space-y-1 pl-4 text-xs">{diagnostic.versions.map(version => <li key={version.id} className="[overflow-wrap:anywhere]">
            {version.label}<span className="block font-mono">{version.id}</span>
          </li>)}</ul>
          {diagnostic.acknowledged ? <p className="text-xs">Acknowledged</p> : <button type="button" className={secondaryButton}
            disabled={locked} onClick={() => void submit("/api/v1/continuity",
              { projectId, diagnosticId: diagnostic.id, expectedContextEpoch: queue.contextEpoch }, "Diagnostic acknowledged.", false)}>
            Acknowledge diagnostic
          </button>}
        </article>)}
        <PageButtons title="Diagnostic pages" offset={diagnosticOffset} pageSize={queue.pageSize} total={queue.diagnosticTotal} onChange={setDiagnosticOffset} />
      </section>
    </>}
  </section>;
}

function DependencyReview({ dependencies }: { dependencies: ContinuityEntry["dependencies"] }) {
  return <details className="text-xs">
    <summary>Canon dependencies</summary>
    <ul className="space-y-2 pt-1">
      {dependencies.map(row => <li key={row.previous.id} className="[overflow-wrap:anywhere]">
        {row.knowledgeTarget ? "Knowledge target" : "Reference"} · {row.previous.label}
        <span className="block">Recorded version: {row.previous.id}</span>
        {row.candidate?.id === row.previous.id ? <span className="block">Current version</span> :
          <span className="block">Current replacement: {row.candidate ? `${row.candidate.label} · ${row.candidate.id}` : "Needs canon review"}</span>}
      </li>)}
    </ul>
  </details>;
}

function RevalidationForm({ entry, tree, disabled, stale, onClose, onSave }: {
  entry: ContinuityEntry; tree: ProjectTreeDto; disabled: boolean; stale: boolean; onClose: () => void; onSave: SaveReview;
}) {
  const projectId = tree.project.id;
  const scenes = sceneOptions(tree);
  const fact = entry.kind === "canon" ? entry.item.fact : null;
  const [evidence, setEvidence] = useState<CatalogEvidence[]>(() => fact?.evidence.filter(span => span.current) ?? []);
  const [primary, setPrimary] = useState<string | null>(() => {
    if (entry.kind !== "canon" || !entry.item.fact.sourceRevisionId) return null;
    return entry.sources.find(pin => pin.revisionId === entry.item.fact.sourceRevisionId)?.currentRevisionId ?? null;
  });
  const [passageText, setPassageText] = useState(entry.kind === "passage" ? entry.item.text : "");
  const [source, setSource] = useState<SceneDetailDto | null>(null);
  const [loadError, setLoadError] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const passageSource = entry.kind === "passage" ? entry.source : null;
  const sceneId = passageSource?.sceneId;
  useEffect(() => {
    if (!sceneId) return;
    const controller = new AbortController();
    fetch(`/api/v1/scenes/${encodeURIComponent(sceneId)}?projectId=${encodeURIComponent(projectId)}`,
      { cache: "no-store", signal: controller.signal }).then(canonJson<SceneDetailDto>)
      .then(detail => { if (!controller.signal.aborted) setSource(detail); })
      .catch(problem => { if (!controller.signal.aborted) setLoadError(problem.message); });
    return () => controller.abort();
  }, [projectId, sceneId]);

  const missingSource = entry.kind === "canon" && entry.sources.some(pin =>
    !evidence.some(span => span.sourceRevisionId === pin.currentRevisionId && span.sceneId === pin.sceneId));
  const validPassage = Boolean(source && source.currentRevision.id === passageSource?.currentRevisionId && passageText.trim());
  const canSave = !disabled && confirmed && (entry.kind === "canon" ? !missingSource : validPassage);

  function save() {
    if (!canSave) return;
    const dependencyIds = entry.dependencies.filter(row => !row.knowledgeTarget).map(row => row.candidate!.id);
    if (entry.kind === "canon") {
      const targetVersion = entry.dependencies.find(row => row.knowledgeTarget)?.candidate?.id;
      void onSave("/api/v1/canon/commits", { operations: [{
        op: "revalidate", logicalId: entry.item.logicalId, baseVersionId: entry.item.versionId,
        provenance: {
          sourceRevisionId: entry.item.fact.sourceRevisionId ? primary : null,
          evidence: evidence.map(({ sceneId: _scene, current: _current, ...span }) => span),
          dependencies: dependencyIds, ...(targetVersion ? { targetVersion } : {}),
        },
      }] });
    } else {
      void onSave(`/api/v1/passages/${encodeURIComponent(entry.item.id)}/revalidate`,
        { sourceRevisionId: source!.currentRevision.id, text: passageText, dependencyIds });
    }
  }

  return <section aria-label="Revalidation review" className="studio-card space-y-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="font-semibold">Revalidation review</h3>
      <button type="button" className={secondaryButton} onClick={onClose}>Close review</button>
    </div>
    <p className="[overflow-wrap:anywhere]">{entryLabel(entry)}</p>
    {stale && <p role="alert">The project changed while you reviewed this item. Reopen it to review the current version.</p>}
    {entry.kind === "canon" ? <>
      <CanonEvidenceFields projectId={projectId} scenes={scenes} evidence={evidence} sourceRevisionId={primary}
        selectedSceneId={entry.sources.find(pin => pin.currentRevisionId !== pin.revisionId)?.sceneId ?? entry.sources[0]?.sceneId ?? null}
        onChange={(next, suggestedPrimary) => {
          setEvidence(next);
          const originalPrimary = entry.sources.find(pin => pin.revisionId === entry.item.fact.sourceRevisionId);
          setPrimary(originalPrimary?.currentRevisionId ?? suggestedPrimary);
          setConfirmed(false);
        }} />
      {missingSource && <p className="text-xs">Attach a current quotation from each original evidence scene before revalidating.</p>}
    </> : <>
      {loadError && <p role="alert">{loadError}</p>}
      {source && <label className="block text-xs">Current saved source <textarea className={fieldClass} readOnly rows={5}
        value={source.currentRevision.proseText} /></label>}
      <label className="block text-xs">Replacement passage <textarea className={fieldClass} rows={5} maxLength={12000}
        value={passageText} onChange={event => { setPassageText(event.target.value); setConfirmed(false); }} /></label>
    </>}
    {entry.dependencies.length > 0 && <DependencyReview dependencies={entry.dependencies} />}
    <label className="flex items-start gap-2 text-xs">
      <input type="checkbox" checked={confirmed} disabled={disabled} onChange={event => setConfirmed(event.target.checked)} />
      {entry.kind === "canon" ? "I reviewed the current evidence and exact canon references." : "I reviewed this passage against its current saved source and canon references."}
    </label>
    <button type="button" className={primaryButton} disabled={!canSave} onClick={save}>
      {entry.kind === "canon" ? "Revalidate as a new canon version" : "Approve replacement passage"}
    </button>
  </section>;
}
