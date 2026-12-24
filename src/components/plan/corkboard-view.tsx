"use client";

import { useState } from "react";
import type { SceneTreeNodeDto } from "../../services/manuscript-service.ts";
import { StudioActionMenu } from "../studio-action-menu.tsx";
import { useEditorSession } from "../workspace/editor-session.tsx";
import { useManuscript } from "../workspace/manuscript-store.tsx";
import { palette } from "./plan-dialog.tsx";

const colors = { outline: "slate", drafting: "sage", revision: "amber", locked: "plum" };

export function CorkboardView({ cards, onEdit, onAdd }: {
  cards: boolean;
  onEdit: (scene: SceneTreeNodeDto) => void;
  onAdd: (chapterId: string) => void;
}) {
  const { tree, entities, busy, csrfToken, selectedScene, handleSelectScene, sceneActions, submitReorder, chapterTitles, setChapterTitles, handleCreateChapter } = useManuscript();
  const { autosaveSnapshot } = useEditorSession();
  const [drag, setDrag] = useState<{scene: SceneTreeNodeDto; index:number; epoch:number} | null>(null);
  const [drop, setDrop] = useState("");
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("");
  const [pov, setPov] = useState("");
  const [closed, setClosed] = useState<Set<string>>(new Set());
  if (!tree) return null;

  const characters = entities.filter(e => e.kind === "character");
  const names = new Map(characters.map(e => [e.id, e.authorLabel]));
  const term = search.trim().toLowerCase();
  const filtering = !!(term || status || pov);
  const disabled = busy || !csrfToken || autosaveSnapshot.status !== "Saved" || !!autosaveSnapshot.recoveryDraft;
  const canDrag = !disabled && !filtering;
  const match = (s: SceneTreeNodeDto) => (!term || (s.title + " " + s.synopsis).toLowerCase().includes(term))
    && (!status || s.status === status) && (!pov || (s.povEntityId ?? "none") === pov);
  const results = tree.books.flatMap(b => b.chapters.flatMap(c => c.scenes)).filter(match);

  function resetDrag() { setDrag(null); setDrop(""); }

  function place(chapterId:string, gap:number) {
    resetDrag();
    if (!drag || !canDrag) return;
    const same = chapterId === drag.scene.chapterId;
    // The reorder service uses positions after removing the source scene.
    const position = same && drag.index < gap ? gap - 1 : gap;
    if (same && position === drag.index) return;
    void submitReorder([{id:drag.scene.id, parentId:chapterId, position}], "Moved scene in reading order", drag.epoch);
  }

  return <section aria-label={cards ? "Scene cards" : "Visual outline"} data-testid={cards ? "plan-corkboard-view" : "plan-outline"}>
    <div className="plan-filters">
      <input type="search" aria-label="Find scenes" placeholder="Search titles and synopses" value={search} onChange={e => setSearch(e.target.value)}/>
      <select aria-label="Filter by status" value={status} onChange={e => setStatus(e.target.value)}>
        <option value="">All stages</option><option value="outline">Outline</option>
        <option value="drafting">Drafting</option><option value="revision">Revision</option><option value="locked">Locked</option>
      </select>
      <select aria-label="Filter by viewpoint" value={pov} onChange={e => setPov(e.target.value)}>
        <option value="">All viewpoints</option><option value="none">Unassigned</option>
        {characters.map(e => <option key={e.id} value={e.id}>{e.authorLabel}</option>)}
      </select>
      {filtering && <button className="home-link" onClick={() => {setStatus("");setPov("");setSearch("");}}>Clear filters</button>}
    </div>
    <p className="plan-caption">{filtering ? results.length + " matching scenes. Clear filters to drag scenes." :
      disabled ? "Finish saving or resolve your draft in Write before planning changes." :
      "Drag scenes to rearrange reading order, or use the scene menu. World time stays unchanged."}</p>
    {tree.books.map(book => <section className="plan-book" key={book.id}>
      <h3>{book.title}</h3>
      {!book.chapters.length && <p>Add a chapter in Organize or choose a template.</p>}
      {book.chapters.map(chapter => {
        const visible = chapter.scenes.filter(match);
        if (filtering && !visible.length) return null;
        const expanded = filtering || !closed.has(chapter.id);
        const overview = chapter.scenes.map(s => s.synopsis.trim() || s.title).join(" · ");
        const end = chapter.id + "-" + chapter.scenes.length;
        return <section className="plan-chapter" key={chapter.id}>
          <header className="home-row">
            <button className="chapter-toggle" aria-expanded={expanded} disabled={filtering} onClick={() => {
              const next = new Set(closed);
              if (expanded) next.add(chapter.id); else next.delete(chapter.id);
              setClosed(next);
            }}>
              <span aria-hidden="true">{expanded ? "⌄" : "›"}</span> {chapter.title}
            </button>
            <small>{chapter.scenes.length} {chapter.scenes.length === 1 ? "scene" : "scenes"} · {chapter.scenes.reduce((sum, s) => sum + s.wordCount, 0).toLocaleString("en-US")} words</small>
            <button disabled={disabled} className="home-link" onClick={() => {
              setClosed(prev => { const next = new Set(prev); next.delete(chapter.id); return next; });
              setStatus(""); setPov(""); setSearch("");
              onAdd(chapter.id);
            }}>＋ Add scene</button>
          </header>
          {!expanded && overview && <p className="chapter-overview">{overview}</p>}
          {expanded && <div className={cards ? "plan-deck" : "plan-lines"}>
            {chapter.scenes.map((scene,index) => {
              if (!match(scene)) return null;
              const color = scene.colorTag || colors[scene.status];
              const id = chapter.id + "-" + index;
              const side = (event: React.DragEvent<HTMLElement>) => {
                const box = event.currentTarget.getBoundingClientRect();
                return cards ? event.clientX > box.left + box.width / 2 : event.clientY > box.top + box.height / 2;
              };
              return <article key={scene.id} data-testid={"scene-node-" + scene.id}
                className="plan-scene" data-active={selectedScene?.scene.id === scene.id}
                data-drop={drop === id ? "before" : drop === chapter.id + "-" + (index+1) ? "after" : ""}
                style={{borderLeftColor: palette[color] ?? (color.startsWith("#") ? color : "var(--border-strong)")}}
                draggable={canDrag} onDragStart={e => {
                  e.dataTransfer.setData("text/plain",scene.id);
                  e.dataTransfer.effectAllowed = "move";
                  setDrag({scene,index,epoch:tree.contextEpoch});
                }} onDragEnd={resetDrag}
                onDragOver={e => {if (drag) { e.preventDefault(); setDrop(chapter.id + "-" + (index + Number(side(e)))); }}}
                onDrop={e => { e.preventDefault(); place(chapter.id,index + Number(side(e))); }}>
                <div className="plan-scene-head">
                  <span className="plan-order">{scene.seriesOrder}</span>
                  <button className="plan-title" onClick={() => void handleSelectScene(scene.id)} disabled={busy}>{scene.title}</button>
                  <StudioActionMenu label={"Scene actions for " + scene.title} actions={sceneActions(scene,index,chapter.scenes.length,autosaveSnapshot)} disabled={disabled}/>
                </div>
                <button className="plan-synopsis" aria-label={"Edit card for " + scene.title} disabled={disabled}
                  onClick={() => onEdit(scene)}>{scene.synopsis || "＋ Add a synopsis"}</button>
                <footer>
                  <span data-stage={scene.status}>{scene.status}</span>
                  {scene.povEntityId && <span>{names.get(scene.povEntityId) ?? "Unknown POV"}</span>}
                  <span>{scene.wordCount} words</span>
                  <button className="home-link" disabled={disabled} onClick={() => onEdit(scene)}>Edit card</button>
                </footer>
              </article>;
            })}
            {(!chapter.scenes.length || drag) && <div className="plan-drop" data-over={drop === end}
              onDragOver={e => { if (drag) {e.preventDefault();setDrop(end);} }}
              onDrop={e => {e.preventDefault();place(chapter.id,chapter.scenes.length);}}>
              {drag ? "Drop at end of chapter" : "Add your first scene here."}
            </div>}
          </div>}
        </section>;
      })}
      {!filtering && <details className="plan-add-chapter">
        <summary>＋ Add chapter</summary>
        <form className="plan-filters" onSubmit={event => {
          event.preventDefault();
          void handleCreateChapter(book.id);
        }}>
          <input aria-label={"New chapter in " + book.title} placeholder="Chapter title" maxLength={200}
            value={chapterTitles[book.id] ?? ""} disabled={disabled}
            onChange={e => setChapterTitles(prev => ({...prev, [book.id]:e.target.value}))} />
          <button className="studio-primary" disabled={disabled || !chapterTitles[book.id]?.trim()}>Add chapter</button>
        </form>
      </details>}
    </section>)}
  </section>;
}
