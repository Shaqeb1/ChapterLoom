"use client";

import { useEffect, useRef, useState } from "react";
import type { SnippetDto } from "../../services/insights-service.ts";
import { useWorkspaceLayout } from "../workspace/layout-store.tsx";
import { useManuscript } from "../workspace/manuscript-store.tsx";

type Kind = SnippetDto["category"];
const categories = { idea: "Idea", research: "Research", note: "Note", cut: "Cut prose" };
const filters = { all: "All notes", idea: "Ideas", research: "Research", note: "Notes", cut: "Cut prose", pinned: "Pinned" };
const path = (id: string) => "/api/v1/projects/" + encodeURIComponent(id) + "/snippets";

function sourceLink(text: string) {
  try {
    const url = new URL(text);
    if (["http:", "https:"].includes(url.protocol)) return url.href;
  } catch { /* A book or interview citation can be plain text. */ }
}

export function NoteDialog({note, quick, initial = "note", onClose}: {
  note?: SnippetDto; quick?: boolean; initial?: Kind; onClose: () => void;
}) {
  const {tree, csrfToken, setStatusMessage} = useManuscript();
  const dialog = useRef<HTMLDialogElement>(null);
  const [kind, setKind] = useState<Kind>(note?.category ?? (quick ? "idea" : initial));
  const [body, setBody] = useState(note?.contentMd ?? "");
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [conflict, setConflict] = useState(false);

  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    el.querySelector<HTMLElement>(quick ? "textarea" : "input")?.focus();
    return () => el.close();
  }, [quick]);

  function cancel() {
    if (!busy && (!dirty || window.confirm("Discard unsaved changes?"))) onClose();
  }

  async function remove() {
    if (!note || busy || !csrfToken || !window.confirm('Permanently delete "' + note.title + '" from this notebook?')) return;
    setBusy(true);
    try {
      const response = await fetch(path(note.projectId), {
        method: "DELETE",
        headers: {"Content-Type": "application/json", "X-CSRF-Token": csrfToken},
        body: JSON.stringify({snippetId: note.id, expectedUpdatedAt: note.updatedAt}),
      });
      if (!response.ok) throw new Error((await response.json()).error?.message ?? "Delete failed.");
      window.dispatchEvent(new Event("notebook-changed"));
      setStatusMessage("Note deleted");
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not delete this note.");
    } finally { setBusy(false); }
  }

  async function save(form: HTMLFormElement, copy = false) {
    if (!tree || !csrfToken || busy) return;
    const values = new FormData(form);
    const title = String(values.get("title") ?? "").trim() ||
      Array.from(body.trim().split(/\r?\n/)[0].replace(/\s+/g, " ")).slice(0, 64).join("");
    if (!title) return setError("Write your idea or add a title first.");
    const tags = [...new Set(String(values.get("tags") ?? "").split(",").map(tag => tag.trim()).filter(Boolean))];
    if (tags.length > 20 || tags.some(t => t.length > 40)) return setError("Use up to 20 tags of 40 characters each.");
    setBusy(true);
    setError("");
    try {
      const update = note && !copy;
      const res = await fetch(path(tree.project.id), {
        method: update ? "PATCH" : "POST",
        headers: {"Content-Type": "application/json", "X-CSRF-Token": csrfToken},
        body: JSON.stringify({
          ...(update && {snippetId: note.id, expectedUpdatedAt: note.updatedAt}),
          category: kind, title, contentMd: body, tags,
          pinned: values.has("pinned"), source: String(values.get("source") ?? "").trim(),
        }),
      });
      const result = await res.json();
      if (!res.ok) {
        if (note && [404,409].includes(res.status)) setConflict(true);
        throw new Error(result.error?.message ?? "Could not save this note.");
      }
      window.dispatchEvent(new Event("notebook-changed"));
      setStatusMessage(quick ? "Idea saved to Notebook" : "Note saved");
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save this note.");
    } finally { setBusy(false); }
  }

  return <dialog className="note-dialog" ref={dialog} aria-labelledby="note-heading"
    onCancel={e => { e.preventDefault(); cancel(); }}>
    <form onChange={() => setDirty(true)} onSubmit={e => { e.preventDefault(); void save(e.currentTarget); }}
      onKeyDown={e => {
        if ((e.ctrlKey || e.metaKey) && e.key === "Enter" && !e.nativeEvent.isComposing) {
          e.preventDefault();
          e.currentTarget.requestSubmit();
        }
      }}>
      <small>{tree?.project.title} · Private notebook</small>
      <h2 id="note-heading">{quick ? "Quick idea" : note ? "Edit note" : "New note"}</h2>
      <fieldset disabled={busy}>
        {!quick && <>
          <label>Title<input name="title" maxLength={200} placeholder="Optional · uses the first line" defaultValue={note?.title}/></label>
          <div className="note-row">
            <label>Category<select value={kind} onChange={e => setKind(e.target.value as Kind)}>
              {Object.entries(categories).map(([id,label]) => <option key={id} value={id}>{label}</option>)}
            </select></label>
            <label className="note-pin"><input type="checkbox" name="pinned" defaultChecked={note?.pinned}/> Pin to top</label>
          </div>
        </>}
        <textarea aria-label="Note text" rows={quick ? 5 : 9} maxLength={50000} required={quick}
          placeholder={quick ? "What just came to mind?" : kind === "research" ? "What did you learn? How might it shape your story?" : "Write a thought, a line of dialogue, or a question…"}
          value={body} onChange={e => setBody(e.target.value)}/>
        {!quick && <>
          <label>Source<input name="source" maxLength={2048} defaultValue={note?.source} placeholder="Book and page, interview, or web address"/></label>
          <label>Tags<input name="tags" defaultValue={note?.tags.join(", ")} placeholder="e.g. lighthouse, chapter 3"/></label>
        </>}
      </fieldset>
      {error && <p role="alert" className="studio-alert">{error}</p>}
      <footer className="note-row">
        {note ? <button type="button" className="note-delete" disabled={busy} onClick={() => void remove()}>Delete note</button>
          : <small>Ctrl / ⌘ + Enter to save</small>}
        <button type="button" disabled={busy} onClick={cancel}>Cancel</button>
        {conflict ? <button className="studio-primary" type="button" disabled={busy}
          onClick={e => void save(e.currentTarget.form!, true)}>Save a copy</button> :
          <button className="studio-primary" disabled={!csrfToken || busy}>{busy ? "Saving…" : quick ? "Save idea" : "Save note"}</button>}
      </footer>
    </form>
  </dialog>;
}

export function Notebook() {
  const {tree, csrfToken} = useManuscript();
  const {activeView} = useWorkspaceLayout();
  const projectId = tree!.project.id;
  const [notes, setNotes] = useState<SnippetDto[]>();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<keyof typeof filters>("all");
  const [editing, setEditing] = useState<SnippetDto | "new">();
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    if (!csrfToken || activeView !== "notebook") return;
    const controller = new AbortController();
    const reload = () => setRefresh(i => i + 1);
    window.addEventListener("notebook-changed", reload);
    fetch(path(projectId), {cache: "no-store", signal: controller.signal, headers: {"X-CSRF-Token": csrfToken}})
      .then(async response => {
        if (!response.ok) throw new Error();
        const data: SnippetDto[] = await response.json();
        if (!controller.signal.aborted) { setNotes(data); setError(""); }
      }).catch(() => { if (!controller.signal.aborted) setError("Could not load notes."); });
    return () => { controller.abort(); window.removeEventListener("notebook-changed", reload); };
  }, [projectId, activeView, csrfToken, refresh]);

  const matches = (notes ?? []).filter(note => [note.title, note.contentMd, note.source, ...note.tags]
    .some(s => s.toLowerCase().includes(query.trim().toLowerCase())));
  const inGroup = (n: SnippetDto, group: string) => group === "all" || (group === "pinned" ? n.pinned : n.category === group);
  const visible = matches.filter(n => inGroup(n, filter)).sort((a,b) => Number(b.pinned) - Number(a.pinned));
  return <section className="notebook">
    <header className="note-row">
      <div><h2>Notebook</h2><p>Private to this novel. Kept out of your manuscript and AI prompts.</p></div>
      <button className="studio-primary" onClick={() => setEditing("new")}>＋ New note</button>
    </header>
    <input type="search" aria-label="Search notebook" value={query} onChange={e => setQuery(e.target.value)}
      placeholder="Search notes, sources and tags…"/>
    <div className="note-filters">
      {Object.entries(filters).map(([key,label]) => <button key={key} aria-pressed={filter === key}
        onClick={() => setFilter(key as keyof typeof filters)}>{label} <span>{matches.filter(n => inGroup(n,key)).length}</span></button>)}
    </div>
    {error ? <p role="alert">{error} <button onClick={() => setRefresh(i => i + 1)}>Retry</button></p> :
      !notes ? <p>Loading notes…</p> : !visible.length ?
        <div className="studio-center-sheet note-empty">
          {query || filter !== "all" ? <><h3>No matching notes</h3><button className="studio-secondary"
            onClick={() => { setQuery(""); setFilter("all"); }}>Clear filters</button></> :
            <><h3>Keep a thought for later</h3><p>Use Quick idea while writing, or start a note here to collect research and cut passages.</p>
              <button className="studio-secondary" onClick={() => setEditing("new")}>Write your first note</button></>}
        </div> :
        <div className="note-grid">{visible.map(n => {
          const link = sourceLink(n.source);
          return <article className="studio-center-sheet" key={n.id} data-kind={n.category}>
            <div className="note-row"><strong>{categories[n.category]}</strong>{n.pinned && <span>★ Pinned</span>}
              <time dateTime={n.updatedAt}>{new Date(n.updatedAt).toLocaleDateString(undefined,{day:"numeric",month:"short",year:"numeric"})}</time></div>
            <h3><button onClick={() => setEditing(n)}>{n.title}</button></h3>
            {n.contentMd && n.title !== n.contentMd.trim() && <p>{n.contentMd}</p>}
            {n.source && <div className="note-source">{link ? <a href={link} target="_blank" rel="noopener noreferrer">↗ {n.source}</a> : n.source}</div>}
            <footer className="note-row">{n.tags.map(t => <button key={t} onClick={() => setQuery(t)}>#{t}</button>)}
              <button className="studio-secondary" onClick={() => setEditing(n)}>Open note</button></footer>
          </article>;
        })}</div>}
    {editing && <NoteDialog initial={filter === "all" || filter === "pinned" ? "note" : filter}
      note={editing === "new" ? undefined : editing} onClose={() => setEditing(undefined)}/>}
  </section>;
}
