"use client";

import { useEffect, useState } from "react";
import type {
  EntityDto,
  ProjectDto,
  ProjectTreeDto,
  SceneDetailDto,
  WorldTimePointDto,
} from "../services/manuscript-service.ts";
import { ManuscriptSearchDialog } from "./manuscript-search-dialog.tsx";
import { McpGrantsPanel } from "./mcp-grants-panel.tsx";
import { RecoveryPanel } from "./recovery-panel.tsx";
import { SceneActionDialog } from "./scene-action-dialog.tsx";
import { StudioActionMenu } from "./studio-action-menu.tsx";
import { StudioDialog } from "./studio-dialog.tsx";
import { Publish } from "./publish.tsx";
import { Notebook, NoteDialog } from "./insights/notebook.tsx";
import { InsightsDashboard } from "./insights/insights-dashboard.tsx";
import { PlanCanvas } from "./plan/plan-canvas.tsx";
import { DualAxisTimeline } from "./timeline/dual-axis-timeline.tsx";
import { WorkspaceShell } from "./workspace-shell.tsx";
import { CommandPalette } from "./workspace/command-palette.tsx";
import { EditorSessionProvider, EditorSurface, useEditorSession } from "./workspace/editor-session.tsx";
import { InspectorDock } from "./workspace/inspector-dock.tsx";
import { WorkspaceLayoutProvider, useWorkspaceLayout } from "./workspace/layout-store.tsx";
import { ManuscriptBinder } from "./workspace/manuscript-binder.tsx";
import { ManuscriptProvider, useManuscript } from "./workspace/manuscript-store.tsx";
import { NovelHome, NewNovelDialog } from "./workspace/novel-home.tsx";
import { NavRail } from "./workspace/nav-rail.tsx";
import { SceneContextBar } from "./workspace/scene-context-bar.tsx";
import { SettingsDialog } from "./workspace/settings-dialog.tsx";

export interface ManuscriptWorkspaceProps {
  initialProjects: ProjectDto[];
  initialTree: ProjectTreeDto | null;
  initialEntities?: EntityDto[];
  initialWorldTimePoints?: WorldTimePointDto[];
  initialScene: SceneDetailDto | null;
  initialRecoveryNotice?: string | null;
  initialLaunchToken: string;
}

function ManuscriptWorkspaceInner() {
  const layout = useWorkspaceLayout();
  const manuscript = useManuscript();
  const editorSession = useEditorSession();
  const [capture, setCapture] = useState(false);
  const [creating, setCreating] = useState(false);

  const {
    projects,
    tree,
    worldTimePoints,
    selectedScene,
    csrfToken,
    sessionError,
    recoveryNotice,
    setRecoveryNotice,
    statusMessage,
    setStatusMessage,
    errorMessage,
    setErrorMessage,
    busy,
    setBusy,
    pendingSwitchAction,
    sceneAction,
    setSceneAction,
    allChapters,
    handleSelectProject,
    handleSelectScene,
    handleArchiveScene,
    submitReorder,
    handleCreateWorldPoint,
    handleUpdateWorldPoint,
    handleDeleteWorldPoint,
    flushBeforeRestore,
    handleRestoreCommitted,
  } = manuscript;

  const { autosaveSnapshot } = editorSession;

  useEffect(() => {
    function handleGlobalShortcuts(event: KeyboardEvent) {
      const mod = event.ctrlKey || event.metaKey;
      if (document.querySelector("dialog[open]")) return;
      if (mod && !event.shiftKey && event.key === "Enter" && tree && event.altKey) {
        event.preventDefault();
        event.stopPropagation();
        setCapture(true);
        return;
      }
      if (!mod) return;
      if (event.key.toLowerCase() === "k" && !event.shiftKey && !event.altKey) {
        event.preventDefault();
        layout.setCommandPaletteOpen(!layout.state.commandPaletteOpen);
        return;
      }
      if (event.key.toLowerCase() === "f" && event.shiftKey && !event.altKey) {
        event.preventDefault();
        layout.toggleFocus();
      }
    }
    window.addEventListener("keydown", handleGlobalShortcuts, true);
    return () => window.removeEventListener("keydown", handleGlobalShortcuts, true);
  }, [layout, tree]);

  return (
    <>
      {capture && tree && <NoteDialog key={tree.project.id} quick onClose={() => setCapture(false)} />}
      <WorkspaceShell
        publish={tree ? <Publish key={tree.project.id} projectId={tree.project.id}/> : <p>Open a novel to prepare a manuscript.</p>}
        notebook={tree ? <Notebook key={tree.project.id} /> : <p>Open a novel to use your notebook.</p>}
        home={<NovelHome onCreate={() => setCreating(true)} />}
        rail={<NavRail />}
        header={
          <>
            <div className="studio-brand-group">
              <h1 className="studio-brand">
                <svg width="32" height="32" viewBox="0 0 32 32" fill="none" aria-hidden="true"><path d="M4 29 22 10M8 25C5 9 19 5 29 3L26 13l-7 2 5 1Q20 24 8 25Z" stroke="currentColor" strokeWidth="2" strokeLinejoin="round"/></svg>
                Novel Studio
              </h1>
              {projects.length > 0 && tree && (
                <label className="flex items-center gap-2 text-sm">
                  <span className="sr-only">Active project</span>
                  <select
                    aria-label="Active project"
                    className="studio-project-select"
                    value={tree.project.id}
                    disabled={busy}
                    onChange={(e) => void handleSelectProject(e.target.value)}
                  >
                    {projects.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.title}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {tree && (
                <span data-testid="context-epoch" className="sr-only">
                  Epoch {tree.contextEpoch}
                </span>
              )}
            </div>

            <div className="studio-header-actions">
              {tree && <button type="button" className="studio-header-btn idea-trigger" title="Quick idea (Ctrl or Cmd + Alt + Enter)"
                onClick={() => setCapture(true)}>＋ Quick idea</button>}
              {creating && <NewNovelDialog onClose={() => setCreating(false)} />}

              {tree && (
                <ManuscriptSearchDialog
                  key={tree.project.id}
                  projectId={tree.project.id}
                  csrfToken={csrfToken}
                  disabled={busy}
                  onSceneSelect={(sceneId) => void handleSelectScene(sceneId)}
                />
              )}

              <button
                type="button"
                data-testid="header-command-palette-btn"
                onClick={() => layout.setCommandPaletteOpen(true)}
                className="studio-header-btn"
                title="Command Palette (Ctrl/Cmd+K)"
              >
                <span>Commands</span>
                <kbd className="studio-kbd">Ctrl K</kbd>
              </button>

              <div hidden={layout.activeView === "home"} className="studio-dock-toggles">
                {!layout.manuscriptMain && (
                  <button
                    id="workspace-toggle-manuscript" className="studio-header-btn"
                    type="button"
                    aria-controls="workspace-manuscript"
                    aria-expanded={layout.manuscriptPinned || layout.sheet === "manuscript"}
                    onClick={() => layout.toggleDock("manuscript")}
                  >
                    Manuscript
                  </button>
                )}
                {!layout.referenceMain && !layout.timelineMain && !layout.recoveryMain && (
                  <button
                    id="workspace-toggle-reference" className="studio-header-btn"
                    type="button"
                    aria-controls="workspace-tools"
                    aria-expanded={layout.referencePinned || layout.sheet === "reference"}
                    onClick={() => layout.toggleDock("reference")}
                  >
                    Inspector
                  </button>
                )}
              </div>

              <StudioActionMenu
                label="Project actions"
                caption="Project ▾"
                actions={[
                  { label: "New project", run: () => setCreating(true) },
                  { label: "Recovery", run: () => layout.selectView("recovery") },
                  {
                    label: "Integrations",
                    disabled: !tree || busy,
                    run: () => layout.setIntegrationsOpen(true),
                  },
                  { label: "Settings", run: () => layout.setSettingsOpen(true) },
                ]}
              />
            </div>
          </>
        }
        feedback={
          <>
            <p className="studio-status" role="status" data-testid="session-status" hidden={layout.focusMode || ((layout.activeView === "write" || layout.activeView === "home") && statusMessage === "Local service is ready")}>
              <span
                aria-hidden="true"
                className={`size-2 rounded-full ${
                  sessionError
                    ? "bg-[var(--status-danger-dot)]"
                    : csrfToken
                      ? "bg-[var(--status-ok-dot)]"
                      : "bg-[var(--status-warn-dot)]"
                }`}
              />
              <span>{statusMessage}</span>
              {layout.activeView !== "write" && layout.activeView !== "home" && selectedScene && (
                <span className="studio-status-save">
                  {autosaveSnapshot.status} · {autosaveSnapshot.wordCount} words
                </span>
              )}
            </p>

            {layout.activeView !== "write" && (autosaveSnapshot.conflict || autosaveSnapshot.lastError) && (
              <div role="alert" className="studio-save-notice">
                <span>
                  {autosaveSnapshot.conflict ? "This scene has a revision conflict." : autosaveSnapshot.lastError}
                </span>
                <button type="button" onClick={layout.returnToWriting}>
                  Return to draft
                </button>
              </div>
            )}

            {recoveryNotice && (
              <div
                role="status"
                data-testid="startup-recovery-banner"
                className="studio-banner studio-banner--ok mx-auto my-2 flex max-w-6xl flex-wrap items-center justify-between gap-2"
              >
                <span>{recoveryNotice}</span>
                <button
                  type="button"
                  onClick={() => setRecoveryNotice(null)}
                  className="studio-secondary min-h-7 px-2 py-0.5 text-xs"
                >
                  Dismiss
                </button>
              </div>
            )}

            {(sessionError || errorMessage) && (
              <div
                role="alert"
                className="studio-banner studio-banner--danger mx-auto my-2 flex max-w-6xl flex-wrap items-center justify-between gap-2"
              >
                <span>{errorMessage ?? sessionError}</span>
                {pendingSwitchAction && (
                  <button
                    type="button"
                    onClick={() => void pendingSwitchAction.run()}
                    className="studio-secondary min-h-7 px-2.5 py-1 text-xs"
                  >
                    {pendingSwitchAction.label}
                  </button>
                )}
              </div>
            )}
          </>
        }
        manuscript={layout.manuscriptMain ? <PlanCanvas key={tree?.project.id} /> : <ManuscriptBinder />}
        writing={<EditorSurface headerContext={<SceneContextBar />} />}
        reference={<InspectorDock />}
        timeline={
          <section aria-label="Dual-Axis Timeline" className="studio-library studio-center-sheet">
            <DualAxisTimeline />
          </section>
        }
        insights={
          <section aria-label="Manuscript Insights" className="studio-library studio-center-sheet">
            <InsightsDashboard />
          </section>
        }
        recovery={
          <div className="space-y-4">
            <RecoveryPanel
              projectId={tree?.project.id ?? null}
              projectTitle={tree?.project.title ?? null}
              csrfToken={csrfToken}
              disabled={busy}
              onStatus={setStatusMessage}
              onError={setErrorMessage}
              onClose={layout.returnToWriting}
              onBeforeRestore={flushBeforeRestore}
              onRestoreFinished={() => setBusy(false)}
              onRestoreCommitted={handleRestoreCommitted}
              onImportCommitted={async (imported) => {
                try {
                  await flushBeforeRestore();
                } finally {
                  setBusy(false);
                }
                await manuscript.refreshTreeAndScene(
                  imported.projectId,
                  imported.firstSceneId ?? selectedScene?.scene.id ?? null,
                );
              }}
            />
            {tree && (
              <section className="studio-library mx-auto max-w-7xl">
                <header className="studio-panel-head">
                  <div>
                    <h2>Project Integrations</h2>
                    <p>Manage temporary local MCP credentials scoped to this project.</p>
                  </div>
                </header>
                <McpGrantsPanel key={tree.project.id} projectId={tree.project.id} csrfToken={csrfToken} />
              </section>
            )}
          </div>
        }
      />

      <CommandPalette />
      <SettingsDialog />

      {layout.state.integrationsOpen && tree && (
        <StudioDialog title="Project integrations" onClose={() => layout.setIntegrationsOpen(false)}>
          <McpGrantsPanel key={tree.project.id} projectId={tree.project.id} csrfToken={csrfToken} />
        </StudioDialog>
      )}

      {sceneAction && (
        <SceneActionDialog
          action={sceneAction.kind}
          title={sceneAction.scene.title}
          destinations={allChapters.filter((chapter) => chapter.id !== sceneAction.scene.chapterId)}
          onClose={() => setSceneAction(null)}
          onConfirm={(chapterId) => {
            setSceneAction(null);
            if (sceneAction.kind === "archive") {
              void handleArchiveScene(sceneAction.scene.id);
            } else {
              void submitReorder(
                [{ id: sceneAction.scene.id, parentId: chapterId, position: 0 }],
                `Moved "${sceneAction.scene.title}" to destination chapter`,
                sceneAction.epoch,
              );
            }
          }}
        />
      )}
    </>
  );
}

export function ManuscriptWorkspace(props: ManuscriptWorkspaceProps) {
  return (
    <WorkspaceLayoutProvider>
      <ManuscriptProvider
        initialProjects={props.initialProjects}
        initialTree={props.initialTree}
        initialEntities={props.initialEntities}
        initialWorldTimePoints={props.initialWorldTimePoints}
        initialScene={props.initialScene}
        initialRecoveryNotice={props.initialRecoveryNotice}
        initialLaunchToken={props.initialLaunchToken}
      >
        <EditorSessionProvider initialScene={props.initialScene}>
          <ManuscriptWorkspaceInner />
        </EditorSessionProvider>
      </ManuscriptProvider>
    </WorkspaceLayoutProvider>
  );
}
