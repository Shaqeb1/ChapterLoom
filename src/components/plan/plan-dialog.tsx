import { useState } from "react";
import type { ProjectTreeDto, SceneTreeNodeDto } from "../../services/manuscript-service.ts";
import { StudioDialog } from "../studio-dialog.tsx";
import { useManuscript } from "../workspace/manuscript-store.tsx";
import { templates } from "./story-templates.ts";

type Card = { title: string; synopsis: string; include: boolean };
const blank = (): Card => ({ title: "", synopsis: "", include: true });
const prompts = "Goal — What does the viewpoint character want?\nConflict — What stands in the way?\nOutcome — What changes by the end?";

export const palette: Record<string, string> = {
  amber: "#c99036", sage: "#47836c", cobalt: "#5677ad", plum: "#8b66a2", rose: "#bd6371", slate: "#6b7280",
};

export function PlanDialog({ tree, scene, chapterId, onClose }: {
  tree: ProjectTreeDto;
  scene?: SceneTreeNodeDto;
  chapterId?: string;
  onClose: () => void;
}) {
  const { entities, busy, setBusy, csrfToken, applyOrder, selectedScene, setSelectedScene, setStatusMessage, setErrorMessage } = useManuscript();
  const [epoch] = useState(tree.contextEpoch);
  const [error, setError] = useState("");
  const [template, setTemplate] = useState<number | null>(null);
  const [drafts, setDrafts] = useState<Record<number, Card[]>>({});
  const [single, setSingle] = useState<Card>({ ...blank(), title: scene?.title ?? "", synopsis: scene?.synopsis ?? "" });
  const [destination, setDestination] = useState(chapterId ?? selectedScene?.scene.chapterId ?? tree.books[0]?.id);
  const isTemplate = !scene && !chapterId;
  const book = tree.books.find(b => b.id === destination || b.chapters.some(c => c.id === destination));
  const separate = book?.id === destination;
  const cards = template === null ? [single] : drafts[template];
  const included = cards.filter(card => card.include);

  function choose(index: number) {
    if (!drafts[index]) setDrafts({ ...drafts, [index]: templates[index].steps.map(([title, synopsis]) => ({title, synopsis, include:true})) });
    setTemplate(index);
  }
  function patch(index: number, changes: Partial<Card>) {
    if (template === null) setSingle({ ...single, ...changes });
    else setDrafts({ ...drafts, [template]: cards.map((card, i) => i === index ? { ...card, ...changes } : card) });
  }

  async function save(fields: FormData) {
    if (!csrfToken || busy || (!scene && !book)) return;
    setBusy(true);
    setError("");
    setErrorMessage(null);
    try {
      const projectId = tree.project.id;
      const path = scene ? "/api/v1/scenes/" + encodeURIComponent(scene.id) + "/metadata"
        : "/api/v1/projects/" + encodeURIComponent(projectId) + "/outline";
      const data = scene ? {
        projectId, title: single.title, synopsis: single.synopsis,
        status: fields.get("status") === scene.status ? undefined : fields.get("status"),
        colorTag: fields.get("color") === (scene.colorTag ?? "") ? undefined : fields.get("color") || null,
        povEntityId: fields.get("pov") === (scene.povEntityId ?? "") ? undefined : fields.get("pov") || null,
      } : {
        bookId: book?.id, chapterId: separate ? undefined : destination,
        cards: included.map(({ title, synopsis }) => ({ title, synopsis })),
      };
      const response = await fetch(path, {
        method: scene ? "PATCH" : "POST",
        headers: { "Content-Type":"application/json", "X-CSRF-Token":csrfToken },
        body: JSON.stringify({ ...data, expectedContextEpoch:epoch }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error?.message ?? "Could not save your outline.");
      applyOrder(scene ? result.tree : result);
      if (scene && selectedScene?.scene.id === scene.id) setSelectedScene(result.sceneDetail);
      setStatusMessage(scene ? "Scene card saved" : included.length + (included.length === 1 ? " scene added" : " scenes added"));
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save your outline.");
    } finally { setBusy(false); }
  }

  return <StudioDialog title={isTemplate ? "Story templates" : scene ? "Edit scene card" : "Add scene card"}
    wide={isTemplate} onClose={() => { if (!busy) onClose(); }}>
    <form className="plan-form" onSubmit={event => { event.preventDefault(); void save(new FormData(event.currentTarget)); }}>
      {isTemplate && <>
        <p>Choose a structure to preview. Keep the steps you want, then make them your own.</p>
        <div className="template-choices">
          {templates.map((item, i) => <button type="button" key={item.name} aria-pressed={template === i}
            disabled={busy} onClick={() => choose(i)}>
            <strong>{item.name}</strong><span>{item.description}</span>
          </button>)}
        </div>
        {template !== null && <label>Add to
          <select value={destination} disabled={busy} onChange={e => setDestination(e.target.value)}>
            {tree.books.map(b => <optgroup key={b.id} label={b.title}>
              <option value={b.id}>{b.title} · New chapter for each step</option>
              {b.chapters.map(c => <option key={c.id} value={c.id}>{b.title} · {c.title}</option>)}
            </optgroup>)}
          </select>
        </label>}
      </>}
      {(!isTemplate || template !== null) && <>
        {cards.map((card, index) => <fieldset key={index} disabled={busy} className="card-fields">
          {isTemplate && <label className="step-select"><input type="checkbox" checked={card.include}
            onChange={e => patch(index, {include:e.target.checked})} />
            {index + 1}. {templates[template!].steps[index][0]}</label>}
          {card.include && <>
            <label>Scene title<input required maxLength={200} autoComplete="off" value={card.title}
              onChange={e => patch(index, {title:e.target.value})} /></label>
            <label>Synopsis<textarea maxLength={4000} rows={isTemplate ? 2 : 5} value={card.synopsis}
              placeholder="What happens here, and why does it matter?"
              onChange={e => patch(index, {synopsis:e.target.value})}/></label>
            {!isTemplate && <button className="home-link" type="button"
              disabled={card.synopsis.includes(prompts) || card.synopsis.length + prompts.length + 2 > 4000}
              onClick={() => patch(index, {synopsis:(card.synopsis ? card.synopsis + "\n\n" : "") + prompts})}>
              ＋ Insert goal, conflict and outcome prompts
            </button>}
          </>}
        </fieldset>)}
        {scene && <div className="plan-metadata">
          <label>Viewpoint<select name="pov" defaultValue={scene.povEntityId ?? ""}>
            <option value="">Unassigned</option>
            {scene.povEntityId && !entities.some(e => e.kind === "character" && e.id === scene.povEntityId) &&
              <option value={scene.povEntityId}>Current viewpoint (unavailable)</option>}
            {entities.filter(e => e.kind === "character").map(e => <option key={e.id} value={e.id}>{e.authorLabel}</option>)}
          </select></label>
          <label>Status<select name="status" defaultValue={scene.status}>
            <option value="outline">Outline</option><option value="drafting">Drafting</option>
            <option value="revision">Revision</option><option value="locked">Locked</option>
          </select></label>
          <label>Color<select name="color" defaultValue={scene.colorTag ?? ""}>
            <option value="">Automatic</option>
            {Array.from(new Set([...Object.keys(palette), ...(scene.colorTag ? [scene.colorTag] : [])])).map(color =>
              <option key={color} value={color}>{color[0].toUpperCase() + color.slice(1)}</option>)}
          </select></label>
        </div>}
        <p>{scene ? "The synopsis stays separate from your prose." :
          "Adds " + included.length + (separate ? (included.length === 1 ? " new chapter with one scene." : " new chapters with one scene each.") :
            (included.length === 1 ? " blank scene at the end of this chapter." : " blank scenes at the end of this chapter.")) +
          " Existing scenes stay in place. Prompts are saved only in the synopses."}</p>
        {error && <p role="alert" className="studio-alert">{error}</p>}
        <div className="home-row">
          <button type="button" className="studio-secondary" disabled={busy} onClick={onClose}>Cancel</button>
          <button className="studio-primary" disabled={busy || !csrfToken || !included.length || included.some(c => !c.title.trim())}>
            {busy ? "Saving…" : scene ? "Save card" : isTemplate ? "Add selected scenes" : "Add scene"}
          </button>
        </div>
      </>}
    </form>
  </StudioDialog>;
}
