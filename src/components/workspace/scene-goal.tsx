import { useEffect, useState } from "react";
import { StudioDialog } from "../studio-dialog.tsx";

export function SceneGoal({ projectId, sceneId, words }: { projectId: string; sceneId: string; words: number }) {
  const key = "novel-studio:scene-goal:" + projectId + ":" + sceneId;
  const [target, setTarget] = useState(0);
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState(false);

  useEffect(() => {
    try {
      const value = Number(localStorage.getItem(key));
      if (Number.isSafeInteger(value) && value > 0) setTarget(value);
    } catch {
      setError(true);
    }
  }, [key]);

  function save(value: number) {
    try {
      if (value) localStorage.setItem(key, String(value));
      else localStorage.removeItem(key);
      setTarget(value);
      setError(false);
      setEditing(false);
    } catch {
      setError(true);
    }
  }

  return (
    <>
      <button type="button" className="scene-goal" onClick={() => setEditing(true)}>
        <svg width="18" height="18" viewBox="0 0 20 20" aria-hidden="true" fill="none" stroke="currentColor">
          <circle cx="10" cy="10" r="8" opacity={target ? 0.25 : 1} strokeWidth="2"/>
          {target ? (
            <circle cx="10" cy="10" r="8" strokeWidth="2" transform="rotate(-90 10 10)"
              pathLength="100" strokeDasharray={Math.min(100, words * 100 / target) + " 100"} />
          ) : <><circle cx="10" cy="10" r="4.5"/><circle cx="10" cy="10" r="1"/></>}
        </svg>
        {target ? (words >= target ? "Goal met · " : "") + words + " / " + target + " words" : "Set scene goal"}
      </button>
      {editing && (
        <StudioDialog title="Scene word goal" onClose={() => setEditing(false)}>
          <form className="space-y-4" onSubmit={event => {
            event.preventDefault();
            save(Number(new FormData(event.currentTarget).get("words")));
          }}>
            <p>Choose a length for this scene. You can keep writing past your goal.</p>
            <label>Target words
              <input name="words" className="studio-field ml-3" type="number" required min="1" max="1000000" defaultValue={target || 500} />
            </label>
            <p className="text-sm">This goal stays in this browser. Manuscript backups exclude it.</p>
            {error && <p role="alert">Browser storage is unavailable. Allow local storage to save a goal.</p>}
            <button className="studio-primary" type="submit">Save goal</button>
            {target > 0 && <button className="studio-secondary ml-2" type="button" onClick={() => save(0)}>Remove goal</button>}
          </form>
        </StudioDialog>
      )}
    </>
  );
}
