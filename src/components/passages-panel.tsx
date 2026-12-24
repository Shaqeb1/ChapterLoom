"use client";

import { useEffect, useState, type FormEvent } from "react";
import { passageAudiences, type PassageAudience } from "../domain/passage-retrieval.ts";
import type { CanonCatalog } from "../services/canon-catalog-service.ts";
import type { EntityDto, ProjectTreeDto, SceneTreeNodeDto } from "../services/manuscript-service.ts";
import type { AuthorPassage, createPassageService, PassageReviewReceipt } from "../services/passage-service.ts";
import { CanonField, CanonSelect, canonJson, fieldClass, primaryButton, sceneOptions, secondaryButton } from "./canon-controls.tsx";

type PassageList = ReturnType<ReturnType<typeof createPassageService>["list"]>;
type Retrieval = ReturnType<ReturnType<typeof createPassageService>["retrieve"]>;
const audienceLabels: Record<PassageAudience, string> = { public: "Public", pov: "Selected character", reader: "Reader only", author: "Author only" };

function post(path: string, csrf: string, body: object) {
  return fetch(path, { method: "POST", headers: { "Content-Type": "application/json", "X-CSRF-Token": csrf }, body: JSON.stringify(body) });
}

function PassagePreview({ scene, epoch, csrfToken, characters }: {
  scene: SceneTreeNodeDto; epoch: number; csrfToken: string; characters: { id: string; label: string }[];
}) {
  const [mode, setMode] = useState("strict_pov");
  const [pov, setPov] = useState(scene.povEntityId ?? "");
  const [boundary, setBoundary] = useState("entry");
  const [query, setQuery] = useState("");
  const [pending, setPending] = useState(false);
  const [result, setResult] = useState<Retrieval | null>(null);
  const [error, setError] = useState("");
  const current = result?.contextEpoch === epoch ? result : null;

  async function preview(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!csrfToken) return;
    setPending(true);
    setResult(null);
    setError("");
    try {
      const response = await post("/api/v1/passages/retrieve", csrfToken, { projectId: scene.projectId, sceneId: scene.id,
        boundary, mode, ...(mode === "strict_pov" && { povEntityId: pov }), query, expectedContextEpoch: epoch });
      setResult(await canonJson<Retrieval>(response));
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : "Could not retrieve passages.");
    } finally {
      setPending(false);
    }
  }

  return <section aria-label="Eligible passage preview" className="studio-card space-y-2">
    <h3 className="text-sm font-semibold">Eligible passage preview</h3>
    <form onSubmit={preview} onChange={() => { setResult(null); setError(""); }}>
      <fieldset disabled={pending} className="space-y-2">
        <CanonSelect label="Preview boundary" value={boundary} onChange={setBoundary} options={[{ id: "entry", label: "Scene entry" }, { id: "exit", label: "Scene exit" }]} />
        <CanonSelect label="Preview mode" value={mode} onChange={setMode} options={[{ id: "strict_pov", label: "Strict POV" }, { id: "reader_safe", label: "Reader safe" }]} />
        {mode === "strict_pov" && <CanonSelect label="Preview viewpoint" value={pov} options={characters} onChange={setPov} empty="Select character" required />}
        <CanonField label="Search approved passages">
          <input className={fieldClass} value={query} maxLength={500} required onChange={(event) => setQuery(event.target.value)} />
        </CanonField>
        <button className={secondaryButton} disabled={!csrfToken || !query.trim()}>{pending ? "Retrieving…" : "Retrieve passages"}</button>
      </fieldset>
    </form>
    {error && <p role="alert" className="text-sm text-[var(--status-danger-ink)]">{error}</p>}
    {current && <div aria-live="polite" className="space-y-2 text-sm">
      {current.passages.length === 0 && <p>No eligible passages matched.</p>}
      {current.passages.map((passage, index) => <article key={passage.passageId} className="rounded border border-[var(--border-subtle)] bg-[var(--surface-paper)] p-2">
        <p className="break-words">{passage.snippet}</p>
        <p className="text-xs text-[var(--ink-muted)] [overflow-wrap:anywhere]">Source revision {current.safeTrace[index]?.sourceRevisionId}</p>
      </article>)}
    </div>}
  </section>;
}

export function PassagesPanel({ tree, currentScene, entities, csrfToken, disabled, onCommitted }: {
  tree: ProjectTreeDto; currentScene: SceneTreeNodeDto | null; entities: EntityDto[]; csrfToken: string | null; disabled: boolean;
  onCommitted: (projectId: string, epoch: number, revision: number) => void;
}) {
  const [sourceId, setSourceId] = useState("");
  const [kind, setKind] = useState("summary");
  const [audience, setAudience] = useState<PassageAudience>("author");
  const [pov, setPov] = useState("");
  const [reveal, setReveal] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [catalog, setCatalog] = useState<AuthorPassage[]>([]);
  const [canon, setCanon] = useState<CanonCatalog["items"]>([]);
  const [refresh, setRefresh] = useState(0);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [loadError, setLoadError] = useState("");
  const [status, setStatus] = useState("");
  const projectId = tree.project.id;
  const epoch = tree.contextEpoch;
  const scenes = sceneOptions(tree);
  const source = scenes.find(({ id }) => id === (sourceId || currentScene?.id));
  const characters = entities.filter(({ kind: entityKind }) => entityKind === "character").map(({ id, authorLabel }) => ({ id, label: authorLabel }));
  const boundaries = [...(tree.project.projectStartBoundaryId ? [{ id: tree.project.projectStartBoundaryId, label: "Project start" }] : []), ...scenes.flatMap((scene) =>
    [scene.entryBoundaryId, scene.exitBoundaryId].flatMap((id, index) => id ? [{ id, label: `${scene.label} / ${index === 0 ? "Entry" : "Exit"}` }] : []))];

  useEffect(() => {
    if (!csrfToken) return;
    const request = new AbortController();
    const options = { cache: "no-store" as const, signal: request.signal, headers: { "X-CSRF-Token": csrfToken } };
    const query = new URLSearchParams({ projectId });
    setLoadError("");
    void Promise.all([
      fetch(`/api/v1/passages?${query}`, options).then(canonJson<PassageList>),
      fetch(`/api/v1/canon?${query}`, options).then(canonJson<CanonCatalog>),
    ]).then(([passages, heads]) => {
      if (request.signal.aborted) return;
      setCatalog(passages.passages);
      setLoaded(true);
      setCanon(heads.items.filter(({ lifecycle, freshness }) => lifecycle === "active" && freshness === "valid"));
    }).catch((problem: unknown) => {
      if (!request.signal.aborted) setLoadError(problem instanceof Error ? problem.message : "Could not load the passage library.");
    });
    return () => request.abort();
  }, [projectId, epoch, refresh, csrfToken]);

  async function write(operation: (token: string) => Promise<void>, message: string) {
    if (!csrfToken) return;
    setPending(true);
    setError("");
    setStatus("");
    try {
      await operation(csrfToken);
      setStatus(message);
      setRefresh((value) => value + 1);
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : "Could not save the passage.");
    } finally {
      setPending(false);
    }
  }

  function draft(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const values = new FormData(form);
    const input = { projectId, sourceRevisionId: source?.currentRevisionId, kind, audience, text: values.get("text"),
      povEntityId: audience === "pov" ? pov : undefined, revealBoundaryId: reveal || undefined, dependencyIds: values.getAll("dependency"),
      expectedContextEpoch: epoch, idempotencyKey: crypto.randomUUID() };
    void write(async (token) => {
      await canonJson(await post("/api/v1/passages", token, input));
      form.reset();
    }, "Passage draft saved.");
  }

  function review(event: FormEvent<HTMLFormElement>, passage: AuthorPassage) {
    event.preventDefault();
    const button = (event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
    const action = button?.value;
    if (!action) return;
    const replacesPassageId = action === "approve" ? new FormData(event.currentTarget).get("replace") || undefined : undefined;
    void write(async (token) => {
      const receipt = await canonJson<PassageReviewReceipt>(await post(`/api/v1/passages/${encodeURIComponent(passage.id)}/review`, token,
        { projectId, action, replacesPassageId, expectedContextEpoch: epoch, idempotencyKey: crypto.randomUUID() }));
      onCommitted(projectId, receipt.contextEpoch, receipt.canonRevision);
    }, action === "approve" ? "Passage approved." : action === "reject" ? "Passage rejected." : "Passage retired.");
  }

  const locked = disabled || pending || !csrfToken;
  return <aside aria-label="Passages" className="studio-library">
    <header className="studio-panel-head"><div><h2>Passages</h2><p>Draft scene summaries or excerpts for author approval.</p></div></header>
    {status && <p role="status">{status}</p>}
    {(loadError || error) && <p role="alert" className="studio-alert">{error || loadError}</p>}
    <div className="studio-split studio-split-balanced">
    <form onSubmit={draft} className="studio-card">
      <fieldset disabled={locked} className="space-y-2">
        <legend className="text-sm font-semibold">Draft a passage</legend>
        <CanonSelect label="Source scene" value={source?.id ?? ""} options={scenes} onChange={(id) => { setSourceId(id); setReveal(""); }} empty="Select source scene" required />
        {source && !source.worldExitId && <p className="text-xs">Set the source scene’s world exit before drafting.</p>}
        <CanonSelect label="Passage kind" value={kind} onChange={setKind} options={[{ id: "summary", label: "Summary" }, { id: "excerpt", label: "Excerpt" }]} />
        <CanonSelect label="Passage audience" value={audience} onChange={(value) => setAudience(value as PassageAudience)} options={passageAudiences.map((id) => ({ id, label: audienceLabels[id] }))} />
        {audience === "pov" && <CanonSelect label="Passage viewpoint" value={pov} onChange={setPov} options={characters} empty="Select character" required />}
        <CanonSelect label="Passage reveal" value={reveal} options={boundaries} onChange={setReveal} empty="Source scene exit" />
        <CanonField label="Passage text"><textarea name="text" className={fieldClass} rows={4} maxLength={4000} required /></CanonField>
        {kind === "excerpt" && <p className="text-xs">Copy an exact excerpt from the saved scene.</p>}
        {canon.length > 0 && <CanonField label="Canon dependencies">
          <select multiple name="dependency" size={3} className={fieldClass}>
            {canon.map(({ versionId, fact }) => <option key={versionId} value={versionId}>{fact.predicate ?? fact.kind} · {Object.values(fact.value).join(" ").slice(0, 80)} · {versionId.slice(-8)}</option>)}
          </select>
        </CanonField>}
        <button className={primaryButton} disabled={!source?.worldExitId || !source.currentRevisionId}>Save passage draft</button>
      </fieldset>
    </form>
    <section aria-label="Author passage library" className="studio-index space-y-2">
      <h3 className="text-sm font-semibold">Author passage library</h3>
      {!loaded && !loadError && <p role="status" className="studio-empty">Loading passages…</p>}
      {loaded && !catalog.length && <p className="studio-empty">Saved drafts and approved passages appear here.</p>}
      {catalog.map((passage) => {
        const replacements = catalog.filter((other) => other.approval === "approved" && other.kind === passage.kind && other.sourceSceneId === passage.sourceSceneId);
        const stale = passage.freshness === "stale" || !passage.sourceIsCurrent || passage.worldThroughId !== passage.sourceWorldExitId;
        return <details key={passage.id} className="studio-card studio-catalog-row space-y-2">
          <summary className="cursor-pointer break-words">{passage.kind} · {passage.approval === "pending" ? "draft" : passage.approval}{stale ? " · stale" : ""} · {audienceLabels[passage.audience]} · {scenes.find(({ id }) => id === passage.sourceSceneId)?.title ?? "Archived scene"}</summary>
          <p className="whitespace-pre-wrap break-words text-sm">{passage.text}</p>
          <p className="[overflow-wrap:anywhere]">Reveal {boundaries.find(({ id }) => id === passage.revealBoundaryId)?.label ?? passage.revealBoundaryId}</p>
          <p className="[overflow-wrap:anywhere]">Source revision {passage.sourceRevisionId}</p>
          {passage.dependencyIds.length > 0 && <p className="[overflow-wrap:anywhere]">Canon versions {passage.dependencyIds.join(", ")}</p>}
          <form onSubmit={(event) => review(event, passage)}>
            <fieldset disabled={locked} className="space-y-2">
              {passage.approval === "pending" && <>
                {replacements.length > 0 && !stale && <CanonField label="Replace approved passage"><select className={fieldClass} name="replace">
                  <option value="">Keep existing passages</option>
                  {replacements.map(({ id, text }) => <option value={id} key={id}>{text.slice(0, 72)}</option>)}
                </select></CanonField>}
                <div className="flex gap-2">
                  <button className={primaryButton} value="approve" disabled={stale}>Approve passage</button>
                  <button className={secondaryButton} value="reject">Reject passage</button>
                </div>
              </>}
              {passage.approval === "approved" && passage.freshness === "valid" && <button className={secondaryButton} value="retire">Retire passage</button>}
            </fieldset>
          </form>
        </details>;
      })}
    </section>
    </div>
    {currentScene && csrfToken && <PassagePreview key={`${currentScene.id}/${currentScene.currentRevisionId}`} scene={currentScene} epoch={epoch} csrfToken={csrfToken} characters={characters} />}
  </aside>;
}
