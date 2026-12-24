import { useEffect, useState } from "react";
import type { ProjectDto } from "../../services/manuscript-service.ts";
import { StudioDialog } from "../studio-dialog.tsx";
import { useEditorSession } from "./editor-session.tsx";
import { useWorkspaceLayout } from "./layout-store.tsx";
import { useManuscript } from "./manuscript-store.tsx";
import { LakeIllustration } from "./lake-illustration.tsx";

const count = new Intl.NumberFormat("en-US");
const date = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

export function NewNovelDialog({ onClose }: { onClose: () => void }) {
  const { busy, csrfToken, handleCreateProject, newProjectTitle, setNewProjectTitle, errorMessage, pendingSwitchAction } = useManuscript();
  const [genre, setGenre] = useState("");
  const [submitted, setSubmitted] = useState(false);
  return (
    <StudioDialog title="Start a new novel" onClose={onClose}>
      <form className="novel-form" onSubmit={async event => {
        event.preventDefault();
        setSubmitted(true);
        if (await handleCreateProject(newProjectTitle, genre)) onClose();
      }}>
        <p>Give your story a title. Your first book, chapter and scene will be ready to write.</p>
        <label>Novel title
          <input required maxLength={200} value={newProjectTitle} placeholder="Your working title"
            onChange={event => setNewProjectTitle(event.target.value)} />
        </label>
        <label>Genre (optional)
          <input maxLength={120} value={genre} placeholder="Fantasy, romance, mystery…"
            onChange={event => setGenre(event.target.value)} />
        </label>
        {submitted && errorMessage && <p role="alert">{errorMessage}</p>}
        {submitted && pendingSwitchAction
          ? <button type="button" className="studio-secondary" onClick={onClose}>Return to my draft</button>
          : <button className="studio-primary" disabled={!newProjectTitle.trim() || !csrfToken || busy}>Create novel</button>}
      </form>
    </StudioDialog>
  );
}

function ProjectDetails({ project, onClose }: { project: ProjectDto; onClose: () => void }) {
  const { csrfToken, setTree, setProjects, busy, setBusy, setErrorMessage } = useManuscript();
  const [error, setError] = useState("");
  const [epoch] = useState(project.contextEpoch);
  return (
    <StudioDialog title="Novel details" onClose={onClose}>
      <form className="novel-form" onSubmit={async event => {
        event.preventDefault();
        if (busy || !csrfToken) return;
        const fields = new FormData(event.currentTarget);
        setBusy(true);
        setError("");
        try {
          const res = await fetch("/api/v1/projects/" + encodeURIComponent(project.id), {
            method: "PATCH",
            headers: { "Content-Type": "application/json", "X-CSRF-Token": csrfToken },
            body: JSON.stringify({ title: fields.get("title"), genre: fields.get("genre"), expectedContextEpoch: epoch }),
          });
          const data = await res.json();
          if (!res.ok) throw new Error(data.error?.message ?? "Could not update novel details.");
          const updated: ProjectDto = data.project;
          setProjects(list => list.map(p => p.id === updated.id ? updated : p));
          setTree(prev => prev?.project.id === updated.id ? { ...prev, project: updated, contextEpoch: updated.contextEpoch } : prev);
          setErrorMessage(null);
          onClose();
        } catch (err) {
          const message = err instanceof Error ? err.message : "Could not update novel details.";
          setError(message);
          setErrorMessage(message);
        } finally { setBusy(false); }
      }}>
        <label>Novel title<input name="title" required maxLength={200} defaultValue={project.title} /></label>
        <label>Genre (optional)<input name="genre" maxLength={120} defaultValue={project.genre} /></label>
        {error && <p role="alert">{error}</p>}
        <button className="studio-primary" disabled={busy || !csrfToken}>Save details</button>
      </form>
    </StudioDialog>
  );
}

function NovelGoal({ projectId, words }: { projectId: string; words: number }) {
  const key = "studio-target:" + projectId;
  const [target, setTarget] = useState(0);
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState(false);
  useEffect(() => {
    try {
      const value = Number(localStorage.getItem(key));
      if (Number.isSafeInteger(value) && value > 0) setTarget(value);
    } catch { setError(true); }
  }, [key]);

  function save(value: number) {
    try {
      if (value) localStorage.setItem(key, String(value));
      else localStorage.removeItem(key);
      setTarget(value);
      setEditing(false);
      setError(false);
    } catch { setError(true); }
  }

  return (
    <div className="novel-progress">
      <div className="home-row">
        <h3>Manuscript</h3>
        <button className="home-link" onClick={() => setEditing(true)}>{target ? "Edit goal" : "Set word goal"}</button>
      </div>
      <p><strong>{count.format(words)}</strong> {target ? "of " + count.format(target) : ""} {words === 1 && !target ? "word" : "words"}</p>
      {target > 0 && (
        <>
          <progress aria-label="Novel word goal" value={Math.min(target, words)} max={target} />
          <small>{words >= target ? "Goal reached" : count.format(target - words) + " words to go"}</small>
        </>
      )}
      {editing && (
        <StudioDialog title="Novel word goal" onClose={() => setEditing(false)}>
          <form className="novel-form" onSubmit={event => {
            event.preventDefault();
            save(Number(new FormData(event.currentTarget).get("target")));
          }}>
            <label>Target words across all books
              <input type="number" name="target" required min="1" max="100000000" defaultValue={target || 80000} />
            </label>
            <p>This goal stays in this browser. Only saved words in active scenes count.</p>
            {error && <p role="alert">Allow local storage to save a goal.</p>}
            <div className="home-row">
              <button className="studio-primary">Save goal</button>
              {target > 0 && <button type="button" className="home-link" onClick={() => save(0)}>Remove goal</button>}
            </div>
          </form>
        </StudioDialog>
      )}
    </div>
  );
}

export function NovelHome({ onCreate }: { onCreate: () => void }) {
  const layout = useWorkspaceLayout();
  const { tree, projects, selectedScene, entities, busy, csrfToken, handleSelectProject,
    handleSelectScene, setStorySection, setInspectedArchivedScene } = useManuscript();
  const { autosaveSnapshot } = useEditorSession();
  const [editing, setEditing] = useState(false);
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState("recent");
  const chapters = tree?.books.flatMap(book => book.chapters) ?? [];
  const scenes = chapters.flatMap(chapter => chapter.scenes.map(scene => ({ scene, chapter })));
  const words = scenes.reduce((total, item) => total + item.scene.wordCount, 0);
  const current = scenes.find(item => item.scene.id === selectedScene?.scene.id);
  const recent = scenes.sort((a,b) => b.scene.updatedAt.localeCompare(a.scene.updatedAt)).slice(0, 5);
  const characters = entities.filter(entity => entity.kind === "character").length;
  const novels = projects.map(p => p.id === tree?.project.id ? tree.project : p)
    .filter(p => (p.title + " " + p.genre).toLowerCase().includes(query.trim().toLowerCase()))
    .sort((a,b) => sort === "title" ? a.title.localeCompare(b.title, "en") : b.updatedAt.localeCompare(a.updatedAt));
  const disabled = busy || !csrfToken;
  const recovery = Boolean(autosaveSnapshot.recoveryDraft || autosaveSnapshot.conflict);
  const starting = !words && scenes.length === 1 && !recovery && autosaveSnapshot.status === "Saved";
  function resume() {
    setInspectedArchivedScene(null);
    if (current) layout.returnToWriting();
    else layout.selectView("plan");
  }

  return (
    <div className="novel-home">
      {editing && tree && <ProjectDetails project={tree.project} onClose={() => setEditing(false)} />}
      <header className="home-row">
        <h2>{starting ? "Welcome to Novel Studio" : "Your writing desk"}</h2>
        <button className="studio-primary" onClick={onCreate} disabled={disabled} aria-label="New novel">＋ New novel</button>
      </header>
      {tree && (
        <div className="home-feature">
          <section className="home-hero">
            <LakeIllustration />
            <div>
              <div className="hero-label">
                <span className="home-kicker">{starting ? "Your first page" : "Current novel"}</span>
                <button className="home-link" onClick={() => setEditing(true)} disabled={disabled || autosaveSnapshot.status !== "Saved"}>
                  {tree.project.title === "Untitled Novel" ? "Name this novel" : "Edit details"}
                </button>
              </div>
              <h3>{tree.project.title}</h3>
              {tree.project.genre && <p>{tree.project.genre}</p>}
              <p>{current ? current.chapter.title + "  ·  " + current.scene.title : "Open Plan to add a scene or restore one from the archive."}</p>
              {recovery && <p role="status">A draft needs your attention before you continue.</p>}
              <button className="studio-primary" disabled={disabled} onClick={resume}>
                {recovery ? "Review draft" : !current ? "Open Plan" : starting ? "Start writing" : "Continue writing"} <span aria-hidden="true">→</span>
              </button>
            </div>
          </section>
          <section className="home-card home-stats">
            <NovelGoal key={tree.project.id} projectId={tree.project.id} words={words} />
            <dl>{[[chapters.length,"Chapters"],[scenes.length,"Scenes"],[characters,"Characters"]].map(([value, label]) => (
              <div key={label}><dt>{label}</dt><dd>{value}</dd></div>
            ))}</dl>
          </section>
        </div>
      )}
      {tree && <div className="home-story-links">
        <span>Explore your novel</span>
        {(["character", "world"] as const).map(section => (
          <button key={section} className="home-link" onClick={() => {
            setStorySection(section);
            layout.selectView("codex");
            layout.setSlotA("bible");
          }}>{section === "character" ? "Characters" : "Story world"} →</button>
        ))}
      </div>}
      <div className="home-columns">
        <section className="home-card">
          <div className="home-row">
            <h3>Project library</h3>
            <select aria-label="Sort novels" value={sort} onChange={event => setSort(event.target.value)}>
              <option value="recent">Last updated</option><option value="title">Title A–Z</option>
            </select>
          </div>
          <input type="search" aria-label="Search novels" placeholder="Search by title or genre" value={query}
            onChange={event => setQuery(event.target.value)} />
          {!novels.length && <p>{query ? "No novels match your search." : "Create a novel to begin."}</p>}
          <ul>{novels.map(project => {
            const active = project.id === tree?.project.id;
            return (
              <li key={project.id}>
                <button className="home-item" aria-current={active || undefined} disabled={disabled}
                  onClick={async () => {
                    if (active) return resume();
                    await handleSelectProject(project.id);
                    document.getElementById("workspace-home")?.scrollIntoView({ block: "start" });
                  }}>
                  <span className="book-spine" aria-hidden="true" data-tone={project.title.length % 4}>✧</span>
                  <span><strong>{project.title}</strong><small>{project.genre && project.genre + " · "}{date.format(new Date(project.updatedAt))}</small></span>
                  <span className="home-link">{active ? "Current" : "Select"}</span>
                </button>
              </li>
            );
          })}</ul>
        </section>
        {tree && <section className="home-card">
          {starting ? (
            <>
              <h3>Where to begin</h3>
              <p>Pick any starting point. You can come back here anytime.</p>
              {[
                ["Write your opening", "What changes for your main character today?", "write"],
                ["Sketch an outline", "Arrange chapters and scenes in Plan.", "plan"],
                ["Create a character", "Keep names and private notes in Codex.", "codex"],
              ].map(([name, hint, view], index) => (
                <button className="home-item" key={view} disabled={disabled} onClick={() => {
                  if (view === "write") resume();
                  else if (view === "plan") layout.selectView("plan");
                  else { setStorySection("character"); layout.selectView("codex"); layout.setSlotA("bible"); }
                }}>
                  <span className="home-number">{index + 1}</span>
                  <span><strong>{name}</strong><small>{hint}</small></span><span aria-hidden="true">→</span>
                </button>
              ))}
            </>
          ) : (
            <>
              <div className="home-row"><h3>Recent scenes</h3><button className="home-link" onClick={() => layout.selectView("plan")}>View outline</button></div>
              <ul>{recent.map(({scene, chapter}) => (
                <li key={scene.id}>
                  <button className="home-item" disabled={disabled} onClick={() => scene.id === current?.scene.id ? resume() : void handleSelectScene(scene.id)}>
                    <span className="home-number">{scene.seriesOrder}</span>
                    <span><strong>{scene.title}</strong><small>{chapter.title} · {count.format(scene.wordCount)} words</small></span>
                    <span aria-hidden="true">→</span>
                  </button>
                </li>
              ))}</ul>
            </>
          )}
        </section>}
      </div>
    </div>
  );
}
