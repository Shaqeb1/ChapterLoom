"use client";

import { useState } from "react";
import type { SceneTreeNodeDto } from "../../services/manuscript-service.ts";
import { useEditorSession } from "../workspace/editor-session.tsx";
import { ManuscriptBinder } from "../workspace/manuscript-binder.tsx";
import { useManuscript } from "../workspace/manuscript-store.tsx";
import { CorkboardView } from "./corkboard-view.tsx";
import { PlanDialog } from "./plan-dialog.tsx";
import { StoryMatrixView } from "./story-matrix-view.tsx";

const modes = {outline:"Outline", corkboard:"Scene cards", matrix:"Story matrix", binder:"Organize"};

export function PlanCanvas() {
  const { tree, handleSelectScene, busy, csrfToken } = useManuscript();
  const { autosaveSnapshot } = useEditorSession();
  const [mode, setMode] = useState<keyof typeof modes>("outline");
  const [dialog, setDialog] = useState<{scene?:SceneTreeNodeDto; chapterId?:string} | null>(null);
  if (!tree) return <p>Select a novel to start planning.</p>;
  const chapters = tree.books.flatMap(book => book.chapters);
  const scenes = chapters.flatMap(chapter => chapter.scenes);
  const disabled = !csrfToken || busy || autosaveSnapshot.status !== "Saved" || !!autosaveSnapshot.recoveryDraft;

  return <div className="plan-canvas">
    <header className="home-row">
      <div>
        <h2>Story plan</h2>
        <p>{tree.project.title} · {chapters.length} {chapters.length === 1 ? "chapter" : "chapters"} · {scenes.length} {scenes.length === 1 ? "scene" : "scenes"} · {scenes.reduce((n,s)=>n+s.wordCount,0).toLocaleString("en-US")} words</p>
      </div>
      <button className="studio-primary" disabled={disabled || !tree.books.length} onClick={() => setDialog({})}>Story templates</button>
    </header>
    <div className="story-switch" role="group" aria-label="Planning views">
      {(Object.keys(modes) as Array<keyof typeof modes>).map(id => (
        <button key={id} aria-pressed={mode === id} data-testid={"plan-mode-" + id} onClick={() => setMode(id)}>{modes[id]}</button>
      ))}
    </div>
    {mode === "binder" ? <ManuscriptBinder/> : mode === "matrix" ?
      <StoryMatrixView onOpenInWrite={sceneId => void handleSelectScene(sceneId)}/> :
      <CorkboardView cards={mode === "corkboard"} onAdd={chapterId => setDialog({chapterId})} onEdit={scene => setDialog({scene})}/>}
    {dialog && <PlanDialog tree={tree} {...dialog} onClose={() => setDialog(null)}/>}
  </div>;
}
