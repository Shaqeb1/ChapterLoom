import { useEffect, useState } from "react";
import type { EntityDto, createManuscriptService } from "../../services/manuscript-service.ts";
import { StudioDialog } from "../studio-dialog.tsx";
import { useOptionalCodexHost } from "./codex-host-context.tsx";
import { guides, Portrait, profileValue } from "./profile-guides.tsx";

type Appearance = ReturnType<ReturnType<typeof createManuscriptService>["listEntityScenes"]>[number];

function SceneList({ entry, disabled }: { entry: EntityDto; disabled: boolean }) {
  const host = useOptionalCodexHost();
  const [rows, setRows] = useState<Appearance[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (!host?.csrfToken) return;
    const controller = new AbortController();
    setRows(null);
    setFailed(false);
    fetch("/api/v1/entities/" + encodeURIComponent(entry.id) + "?projectId=" + encodeURIComponent(entry.projectId),
      { cache: "no-store", signal: controller.signal })
      .then(async response => {
        if (!response.ok) throw new Error();
        const result = await response.json();
        if (!controller.signal.aborted) setRows(result.scenes);
      })
      .catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [entry.id, entry.projectId, host?.csrfToken, host?.tree?.contextEpoch, retry]);

  if (failed) return <p role="alert">Could not load scenes. <button className="studio-secondary" onClick={() => setRetry(retry + 1)}>Try again</button></p>;
  if (!rows) return <p>Loading scenes…</p>;
  return <>
    <p>Scenes in reading order with an explicit attachment or viewpoint assignment.</p>
    {!rows.length && <p>Use Attach to Scene to link this entry to the open scene.</p>}
    {rows.map(row => (
      <button className="home-item" key={row.sceneId} disabled={disabled} onClick={() => host?.onJumpToScene(row.sceneId)}>
        <span className="home-number">{row.position}</span>
        <span><strong>{row.title}</strong><small>{row.book} · {row.chapter} · {row.viewpoint ? "Viewpoint" : "Attached"}</small></span>
        <span aria-hidden="true">→</span>
      </button>
    ))}
  </>;
}

type Draft = { key: string; value: string; target?: string };
export function GuidedProfile({ entry, disabled }: { entry: EntityDto; disabled: boolean }) {
  const host = useOptionalCodexHost();
  const [page, setPage] = useState("Profile");
  const [draft, setDraft] = useState<Draft | null>(null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  if (!host || host.tree?.project.id !== entry.projectId) return null;
  const others = host.entities.filter(person => person.id !== entry.id && person.projectId === entry.projectId);
  const fields = guides[entry.kind];
  const pages = entry.kind === "character" ? ["Profile", "Character arc", "Relationships", "Scenes"] : ["Profile", "Relationships", "Scenes"];
  const connections = entry.attributes.filter(a => a.attrKey.startsWith("connection:"));
  const available = others.filter(person => !connections.some(a => a.attrKey === "connection:" + person.id));
  const key = draft?.target !== undefined ? "connection:" + draft.target : draft?.key ?? "";
  const existing = profileValue(entry, key);

  function start(next: Draft) {
    setError("");
    setDraft(next);
  }

  async function commit(remove = false) {
    if (!host || !draft || saving || disabled) return;
    setSaving(true);
    try {
      const ok = remove && existing
        ? await host.onRemoveAttribute(entry.id, existing.id)
        : await host.onUpsertAttribute(entry.id, existing?.attrKey ?? key, draft.value);
      if (ok) setDraft(null);
      else setError("Could not save. Your draft is still here.");
    } finally { setSaving(false); }
  }

  return <section className="guide" aria-label="Private planning">
    <div className="story-switch">
      {pages.map(name => <button key={name} aria-pressed={page === name} onClick={() => setPage(name)}>{name}</button>)}
    </div>
    {page === "Scenes" ? <SceneList entry={entry} disabled={disabled} /> : page === "Relationships" ? <>
      <p>Private planning links. Use Canon for confirmed story facts.</p>
      {connections.map(attr => {
        const person = others.find(e => "connection:" + e.id === attr.attrKey);
        return <div key={attr.id} className="story-link">
          {person && <Portrait entry={person}/>}
          <div>
            {person ? <button className="home-link" onClick={() => host.onSelectCodexEntity(person.id)}>{person.authorLabel} →</button> : <strong>Unavailable entry</strong>}
            <p>{attr.attrValue}</p>
          </div>
          <button className="studio-secondary" disabled={disabled} onClick={() => start({key: attr.attrKey, value: attr.attrValue})}>Edit</button>
        </div>;
      })}
      {others.map(person => {
        const incoming = person.attributes.find(a => a.attrKey === "connection:" + entry.id);
        return incoming && <div key={person.id} className="story-link">
          <Portrait entry={person}/><div>
            <button className="home-link" onClick={() => host.onSelectCodexEntity(person.id)}>From {person.authorLabel} →</button>
            <p>{incoming.attrValue}</p>
          </div>
        </div>;
      })}
      {available.length ? <button className="studio-secondary" disabled={disabled}
        onClick={() => start({key:"", value:"", target:available[0].id})}>＋ Add relationship</button>
        : !others.length && <p>Create another character or world entry to connect them here.</p>}
    </> : <>
      <p>{page === "Character arc" ? "Trace the change from the first page to the last." : "Choose a prompt to add a private detail. Skip anything you haven’t decided."}</p>
      <div className="guide-fields" data-arc={page === "Character arc"}>
        {Object.entries(fields).filter(([name]) => name.startsWith("Arc · ") === (page === "Character arc")).map(([name, prompt]) => {
          const value = profileValue(entry, name)?.attrValue;
          return <button key={name} disabled={disabled} onClick={() => start({key:name, value:value ?? ""})}>
            <strong>{name.replace("Arc · ", "")}</strong>
            <span data-filled={!!value}>{value || prompt}</span>
          </button>;
        })}
      </div>
    </>}
    {draft && <StudioDialog title={key.startsWith("connection:") ? "Relationship" : draft.key}
      onClose={() => { if (!saving) setDraft(null); }}>
      <form className="novel-form" onSubmit={event => {event.preventDefault(); void commit();}}>
        {draft.target !== undefined && <label>Connect {entry.authorLabel} to
          <select value={draft.target} disabled={saving} onChange={event => setDraft({...draft, target:event.target.value})}>
            {available.map(person => <option key={person.id} value={person.id}>{person.authorLabel} · {person.kind}</option>)}
          </select>
        </label>}
        <label>{fields[draft.key] ?? "What binds them together? What could pull them apart?"}
          <textarea rows={5} required maxLength={2000} value={draft.value} disabled={saving}
            onChange={event => setDraft({...draft, value:event.target.value})}/>
        </label>
        <p>Private to your project. This does not change canon.</p>
        {error && <p role="alert">{error}</p>}
        <div className="home-row">
          <button className="studio-primary" disabled={saving || disabled || !draft.value.trim()}>Save detail</button>
          {existing && <button type="button" className="studio-secondary" disabled={saving || disabled}
            onClick={() => { if (window.confirm("Remove this saved detail?")) void commit(true); }}>Remove detail</button>}
        </div>
      </form>
    </StudioDialog>}
  </section>;
}
