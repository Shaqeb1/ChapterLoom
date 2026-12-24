"use client";

import {useEffect, useState} from "react";
import {createPortal} from "react-dom";
import {chaptersForPrint, defaults, htmlBlock, parseFormat, type Format, type Proof} from "../domain/publication.ts";
import {useEditorSession} from "./workspace/editor-session.tsx";
import {useManuscript} from "./workspace/manuscript-store.tsx";

function Paper({proof,format,chapter}: {proof:Proof; format:Format; chapter?:string}) {
  const chapters = chaptersForPrint(proof,format);
  return <div className="publication-paper" data-style={format.style}>
    {format.titlePage && (!chapter || chapter === "cover") && <div className="publication-cover">
      <h1>{format.title.trim() || proof.title}</h1><p>{format.author.trim()}</p>
    </div>}
    {chapters.filter(ch => !chapter || ch.id === chapter).map(ch => <section key={ch.id}>
      <h1>{ch.title}</h1>
      {ch.scenes.map((scene,i) => <div key={scene.id}>
        {i > 0 && <div className="publication-break">{format.separator}</div>}
        {/* Same fixed tags and XML-escaped text as the EPUB. */}
        <div dangerouslySetInnerHTML={{__html:scene.blocks.map(htmlBlock).join("")}}/>
      </div>)}
    </section>)}
  </div>;
}

export function Publish({projectId}: {projectId:string}) {
  const {selectedScene,csrfToken,handleSelectScene,busy} = useManuscript();
  const {flushScene,autosaveSnapshot} = useEditorSession();
  const sceneId = selectedScene?.scene.id;
  const storage = "novel-studio:publication:" + projectId;
  const endpoint = "/api/v1/projects/" + encodeURIComponent(projectId) + "/export";
  const [format,setFormat] = useState<Format>(() => {
    try { return parseFormat(JSON.parse(localStorage.getItem(storage) || "{}")); }
    catch { return defaults; }
  });
  const [proof,setProof] = useState<Proof>();
  const [filter,setFilter] = useState("all");
  const [review,setReview] = useState(false);
  const [page,setPage] = useState("");
  const [error,setError] = useState("");
  const [refresh,setRefresh] = useState(0);
  const [saving,setSaving] = useState(false);
  const [printing,setPrinting] = useState(false);
  const [file,setFile] = useState("docx");
  const recovery = Boolean(autosaveSnapshot.recoveryDraft);

  function change(patch: Partial<Format>) {
    const next = {...format,...patch};
    setFormat(next);
    try { localStorage.setItem(storage,JSON.stringify(next)); }
    catch { setError("These formatting choices will only last while this view is open."); }
  }

  useEffect(() => {
    if (!csrfToken) return;
    const controller = new AbortController();
    async function load() {
      setProof(undefined);
      setError("");
      try {
        if (recovery || (sceneId && !(await flushScene(sceneId)).ok))
          throw new Error("Resolve the pending draft in Write before preparing your manuscript.");
        if (controller.signal.aborted) return;
        const response = await fetch(endpoint,{method:"POST",signal:controller.signal,
          headers:{"Content-Type":"application/json","X-CSRF-Token":csrfToken!},
          body:JSON.stringify({format:"preview"})});
        const data = await response.json();
        if (!response.ok) throw new Error(data.error?.message ?? "Preview failed.");
        if (!controller.signal.aborted) setProof(data);
      } catch (e) {
        if (!controller.signal.aborted) setError(e instanceof Error ? e.message : "Could not prepare manuscript.");
      }
    }
    void load();
    return () => controller.abort();
  },[endpoint,csrfToken,sceneId,refresh,flushScene,recovery]);

  useEffect(() => {
    if (!printing) return;
    const done = () => setPrinting(false);
    window.addEventListener("afterprint",done);
    const id = requestAnimationFrame(() => window.print());
    return () => { cancelAnimationFrame(id); window.removeEventListener("afterprint",done); };
  },[printing]);

  async function download() {
    if (!proof || !csrfToken || saving) return;
    setError("");
    if (file === "pdf") { setPrinting(true); return; }
    setSaving(true);
    try {
      const response = await fetch(endpoint,{method:"POST",
        headers:{"Content-Type":"application/json","X-CSRF-Token":csrfToken},
        body:JSON.stringify({format:file,options:format,version:proof.version})});
      if (!response.ok) throw new Error((await response.json()).error?.message ?? "Export failed.");
      const link = document.createElement("a");
      link.href = URL.createObjectURL(await response.blob());
      link.download = response.headers.get("content-disposition")?.match(/filename="([^"]+)"/)?.[1] ?? "manuscript."+file;
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href),30000);
    } catch (e) { setError(e instanceof Error ? e.message : "Export failed."); }
    finally { setSaving(false); }
  }

  const scenes = proof?.chapters.flatMap(ch => ch.scenes) ?? [];
  const empty = scenes.filter(s => !s.blocks.length).length;
  const flagged = scenes.filter(s => s.flags.length).length;
  const chapters = proof ? chaptersForPrint(proof,format) : [];
  const pages = [...(format.titlePage ? [{id:"cover",title:"Title page"}] : []),...chapters];
  const index = Math.max(0,pages.findIndex(p => p.id === page));
  const pending = scenes.filter(s => s.blocks.length && (s.status === "revision" || s.status === "outline")).length;
  const reminders = [
    empty && (empty === 1 ? "1 empty scene skipped" : empty+" empty scenes skipped"),
    flagged && (flagged === 1 ? "1 scene with markers" : flagged+" scenes with markers"),
    pending && (pending === 1 ? "1 scene in outline or revision" : pending+" scenes in outline or revision"),
  ].filter(Boolean).join(" · ");
  const ready = !!chapters.length && !busy && !saving && !recovery;
  return <section className="publication">
    <header className="pub-row">
      <div><h2>Publish</h2><p>{proof ? proof.title+" · "+scenes.reduce((n,s) => n+s.words,0).toLocaleString()+
        " words · "+chapters.length+(chapters.length === 1 ? " chapter with prose" : " chapters with prose") : error ? "Preview unavailable" : "Preparing your manuscript…"}</p></div>
      <button className="studio-secondary" disabled={saving || busy} onClick={() => setRefresh(i => i+1)}>Refresh preview</button>
    </header>
    {error && <p role="alert" className="studio-alert">{error}</p>}
    {proof && <>
      <div className="pub-tabs">
        <button aria-pressed={!review} onClick={() => setReview(false)}>Format & export</button>
        <button aria-pressed={review} onClick={() => setReview(true)}>Revision list · {scenes.length}</button>
      </div>
      {!review && reminders && <button className="pub-notice" onClick={() => setReview(true)}>
        {reminders} · Review scenes →</button>}
      {review ? <div className="studio-center-sheet">
        <div className="pub-row"><h3>Review scenes</h3>
          <select aria-label="Filter revisions" value={filter} onChange={e => setFilter(e.target.value)}>
            <option value="all">All scenes</option><option value="marked">With markers</option><option value="empty">Empty</option>
            {["outline","drafting","revision","locked"].map(s => <option key={s} value={s}>{s[0].toUpperCase()+s.slice(1)}</option>)}
          </select>
        </div>
        <p>Use History to compare versions or restore a previous draft. Only scenes with prose appear in the export.</p>
        <div className="pub-list">{proof.chapters.map(ch => {
          const visible = ch.scenes.filter(s => filter === "all" || s.status === filter ||
            (filter === "marked" && s.flags.length) || (filter === "empty" && !s.blocks.length));
          return visible.length ? <section key={ch.id}><h4>{ch.book} · {ch.title}</h4>
            {visible.map(s => <div className="pub-row" key={s.id}>
              <div><strong>{s.title}</strong><p>{s.status} · {s.blocks.length ? s.words + " words" : "Empty · skipped"}
                {s.flags.length ? " · "+s.flags.join(", ") : ""}</p></div>
              <button disabled={busy} onClick={() => void handleSelectScene(s.id,true)}>History</button>
              <button disabled={busy} className="studio-secondary" onClick={() => void handleSelectScene(s.id)}>Open scene</button>
            </div>)}</section> : null;
        })}</div>
      </div> : <div className="pub-layout">
        <aside className="studio-center-sheet">
          <h3>Manuscript</h3>
          <label>Book title<input maxLength={200} placeholder={proof.title} value={format.title} onChange={e => change({title:e.target.value})}/></label>
          <label>Author<input maxLength={200} placeholder="Name or pen name" value={format.author} onChange={e => change({author:e.target.value})}/></label>
          <label>Typography<select value={format.style} onChange={e => change({style:e.target.value})}>
            <option value="submission">Submission · double spaced</option><option value="reading">Reading · relaxed</option>
          </select></label>
          <label>Chapter headings<select value={format.numbered ? "numbers":"titles"} onChange={e => change({numbered:e.target.value === "numbers"})}>
            <option value="titles">Use chapter titles</option><option value="numbers">Chapter 1, 2, 3…</option>
          </select></label>
          <label>Scene break<select value={format.separator} onChange={e => change({separator:e.target.value})}>
            {["#","* * *","◆"].map(s => <option key={s}>{s}</option>)}</select></label>
          <label className="pub-check"><input type="checkbox" checked={format.titlePage} onChange={e => change({titlePage:e.target.checked})}/> Include title page</label>
          <label>File format<select value={file} onChange={e => setFile(e.target.value)}>
            <option value="docx">Word document (.docx)</option><option value="epub">Ebook (.epub)</option>
            <option value="pdf">Print / Save as PDF</option>
          </select></label>
          <button className="studio-primary" disabled={!ready} onClick={() => void download()}>
            {saving ? "Preparing…" : file === "pdf" ? "Open print dialog" : "Download "+file.toUpperCase()}</button>
          <p>{file === "pdf" ? "Choose Save as PDF and turn off browser headers and footers." :
            file === "epub" ? "Ebook readers can override fonts and spacing." : "US Letter · 1 inch margins · 12 pt body"}</p>
        </aside>
        <div>
          <div className="pub-row pub-picker"><strong>Preview</strong>
            <select aria-label="Preview section" value={pages[index]?.id ?? ""} onChange={e => setPage(e.target.value)}>
              {pages.map(p => <option key={p.id} value={p.id}>{p.title}</option>)}</select>
            <button aria-label="Previous section" disabled={!index} onClick={() => setPage(pages[index-1].id)}>←</button>
            <button aria-label="Next section" disabled={index+1 >= pages.length} onClick={() => setPage(pages[index+1].id)}>→</button>
          </div>
          {chapters.length ? <Paper proof={proof} format={format} chapter={pages[index].id}/> :
            <div className="studio-center-sheet"><h3>Your first page awaits</h3><p>Write some prose in a scene to preview and export your book.</p>
              <button className="studio-secondary" onClick={() => setReview(true)}>Find a scene</button></div>}
          <p>Includes all active books in reading order. Scene titles, planning cards, marker notes and Notebook entries stay private.</p>
        </div>
      </div>}
      {printing && createPortal(<div className="publication-print"><Paper proof={proof} format={format}/></div>,document.body)}
    </>}
  </section>;
}
