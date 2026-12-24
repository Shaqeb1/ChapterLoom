"use client";

import { useEffect, useState } from "react";
import { extractProseTextAndWordCount } from "../../domain/tiptap.ts";
import { CanonPanel } from "../canon-panel.tsx";
import { ClipboardPanel } from "../clipboard-panel.tsx";
import { ContextInspector } from "../context-inspector.tsx";
import { ContinuityPanel } from "../continuity-panel.tsx";
import { PassagesPanel } from "../passages-panel.tsx";
import { ProposalInbox } from "../proposal-inbox.tsx";
import { SceneRevisionsPanel } from "../scene-revisions-panel.tsx";
import { StoryBiblePanel } from "../story-bible-panel.tsx";
import { WorldTimePanel } from "../world-time-panel.tsx";
import { ScratchpadPanel } from "../insights/scratchpad-panel.tsx";
import { useEditorSession } from "./editor-session.tsx";
import {
  INSPECTOR_TOOLS,
  TOOLS_BY_VIEW,
  useWorkspaceLayout,
  type InspectorTool,
} from "./layout-store.tsx";
import { useManuscript } from "./manuscript-store.tsx";

const TOOL_META: Record<InspectorTool, { tabId: string; label: string }> = {
  bible: { tabId: "right-tab-bible", label: "Entries" },
  world: { tabId: "right-tab-world-time", label: "World Time" },
  canon: { tabId: "right-tab-canon", label: "Canon" },
  context: { tabId: "right-tab-context", label: "Context" },
  passages: { tabId: "right-tab-passages", label: "Passages" },
  clipboard: { tabId: "right-tab-clipboard", label: "Co-writer" },
  updates: { tabId: "right-tab-updates", label: "Updates" },
  continuity: { tabId: "right-tab-continuity", label: "Continuity" },
  revisions: { tabId: "right-tab-revisions", label: "Revisions" },
  snippets: { tabId: "right-tab-snippets", label: "Scratchpad" },
};

export function InspectorDock() {
  const layout = useWorkspaceLayout();
  const manuscript = useManuscript();
  const editorSession = useEditorSession();

  const {
    tree,
    entities,
    worldTimePoints,
    selectedScene,
    attachedEntityIds,
    csrfToken,
    busy,
    setErrorMessage,
    syncCanonCommit,
    handleCreateEntity,
    handleUpdateEntity,
    handleRemoveEntity,
    handleAttachEntityToScene,
    handleDetachEntityFromScene,
    handleCreateWorldPoint,
    handleUpdateWorldPoint,
    handleDeleteWorldPoint,
  } = manuscript;

  const { autosaveSnapshot, editorSelection, selectionHandoff, historyRefreshTick, handleApplySuggestion, handleRevisionRestored } =
    editorSession;

  const slotA = layout.activeSlotA;
  const slotB = layout.activeSlotB;
  const isDockVisible = layout.referenceMain || layout.referencePinned || layout.sheet === "reference";

  const [visitedTools, setVisitedTools] = useState<InspectorTool[]>([slotA]);

  useEffect(() => {
    if (!isDockVisible) return;
    setVisitedTools((previous) => {
      const additions: InspectorTool[] = [];
      if (!previous.includes(slotA)) additions.push(slotA);
      if (slotB && !previous.includes(slotB)) additions.push(slotB);
      return additions.length > 0 ? [...previous, ...additions] : previous;
    });
  }, [isDockVisible, slotA, slotB]);

  const shouldMount = (tool: InspectorTool) =>
    visitedTools.includes(tool) || (isDockVisible && (slotA === tool || slotB === tool));

  const viewTabs = TOOLS_BY_VIEW[layout.activeView];
  const primaryTabs = viewTabs.includes(slotA) ? viewTabs : ([...viewTabs, slotA] as readonly InspectorTool[]);

  const renderToolContent = (tool: InspectorTool) => {
    switch (tool) {
      case "bible":
        return (
          <StoryBiblePanel
            key={tree?.project.id}
            projectId={tree?.project.id ?? null}
            entities={entities}
            selectedSceneId={selectedScene?.scene.id ?? null}
            selectedSceneTitle={selectedScene?.scene.title ?? null}
            attachedEntityIds={attachedEntityIds}
            disabled={busy || !csrfToken}
            onCreateEntity={handleCreateEntity}
            onUpdateEntity={handleUpdateEntity}
            onRemoveEntity={handleRemoveEntity}
            onAttachEntity={handleAttachEntityToScene}
            onDetachEntity={handleDetachEntityFromScene}
          />
        );
      case "world":
        return (
          <aside
            aria-label="World Chronology"
            className="studio-library flex flex-col gap-4"
          >
            <WorldTimePanel
              projectId={tree?.project.id ?? null}
              worldTimePoints={worldTimePoints}
              disabled={busy || !csrfToken}
              onCreatePoint={async (input) => Boolean(await handleCreateWorldPoint(input))}
              onUpdatePoint={handleUpdateWorldPoint}
              onDeletePoint={handleDeleteWorldPoint}
            />
          </aside>
        );
      case "canon":
        return tree ? (
          <CanonPanel
            key={tree.project.id}
            tree={tree}
            currentScene={selectedScene?.scene ?? null}
            entities={entities}
            worldPoints={worldTimePoints}
            csrfToken={csrfToken}
            disabled={busy}
            onCommitted={syncCanonCommit}
          />
        ) : (
          <p className="studio-empty">No active project loaded.</p>
        );
      case "context":
        return tree && selectedScene ? (
          <ContextInspector
            key={selectedScene.scene.id}
            projectId={tree.project.id}
            scene={selectedScene.scene}
            revisionId={selectedScene.currentRevision.id}
            entities={entities}
            epoch={tree.contextEpoch}
            csrfToken={csrfToken}
          />
        ) : (
          <p className="studio-empty">Select a scene to inspect its context.</p>
        );
      case "passages":
        return tree ? (
          <PassagesPanel
            key={tree.project.id}
            tree={tree}
            currentScene={selectedScene?.scene ?? null}
            entities={entities}
            csrfToken={csrfToken}
            disabled={busy}
            onCommitted={syncCanonCommit}
          />
        ) : (
          <p className="studio-empty">No active project loaded.</p>
        );
      case "clipboard":
        return tree && selectedScene ? (
          <ClipboardPanel
            key={selectedScene.scene.id}
            projectId={tree.project.id}
            sceneId={selectedScene.scene.id}
            sceneTitle={selectedScene.scene.title}
            worldEntry={selectedScene.scene.worldEntryLabel}
            worldExit={selectedScene.scene.worldExitLabel}
            revisionId={autosaveSnapshot.acknowledgedRevisionId ?? selectedScene.currentRevision.id}
            epoch={tree.contextEpoch}
            csrfToken={csrfToken}
            entities={entities}
            selectedPov={selectedScene.scene.povEntityId}
            currentText={
              extractProseTextAndWordCount(
                autosaveSnapshot.activeDocument ?? selectedScene.currentRevision.document,
              ).proseText
            }
            saved={autosaveSnapshot.status === "Saved" && !autosaveSnapshot.recoveryDraft}
            busy={busy}
            selection={editorSelection}
            selectionHandoff={selectionHandoff?.sceneId === selectedScene.scene.id ? selectionHandoff.version : undefined}
            onIntegrations={() => layout.setIntegrationsOpen(true)}
            onApply={handleApplySuggestion}
          />
        ) : (
          <p className="studio-empty">Select a scene to use Co-writer.</p>
        );
      case "updates":
        return tree ? (
          <ProposalInbox
            key={tree.project.id}
            tree={tree}
            scene={selectedScene}
            entities={entities}
            worldPoints={worldTimePoints}
            csrfToken={csrfToken}
            onBeforeScan={async () => {
              try {
                await manuscript.flushBeforeRestore();
              } finally {
                manuscript.setBusy(false);
              }
            }}
            onCommitted={syncCanonCommit}
          />
        ) : (
          <p className="studio-empty">No active project loaded.</p>
        );
      case "continuity":
        return tree ? (
          <ContinuityPanel
            key={tree.project.id}
            tree={tree}
            csrfToken={csrfToken}
            disabled={busy}
            onCommitted={syncCanonCommit}
          />
        ) : (
          <p className="studio-empty">No active project loaded.</p>
        );
      case "revisions":
        return selectedScene ? (
          <SceneRevisionsPanel
            key={selectedScene.scene.id}
            sceneId={selectedScene.scene.id}
            projectId={selectedScene.scene.projectId}
            currentRevisionId={selectedScene.currentRevision.id}
            currentProseText={
              extractProseTextAndWordCount(
                autosaveSnapshot.activeDocument ?? selectedScene.currentRevision.document,
              ).proseText
            }
            readOnly={false}
            hasUnsavedChanges={autosaveSnapshot.status !== "Saved"}
            refreshVersion={historyRefreshTick}
            csrfToken={csrfToken}
            onRestored={handleRevisionRestored}
            onError={setErrorMessage}
            onClose={layout.returnToWriting}
          />
        ) : (
          <p className="studio-empty">Select a scene to inspect its revision history.</p>
        );
      case "snippets":
        return <ScratchpadPanel key={tree?.project.id} />;
    }
  };

  return (
    <div className="studio-reference">
      <div className="studio-reference-bar">
        <div role="tablist" aria-label="Reference panels" className="studio-reference-tabs">
          {primaryTabs.map((tool, index, tabs) => {
            const meta = TOOL_META[tool];
            return (
              <button
                key={tool}
                id={meta.tabId}
                type="button"
                role="tab"
                data-testid={meta.tabId}
                aria-selected={slotA === tool}
                aria-controls="workspace-reference-panel"
                tabIndex={slotA === tool ? 0 : -1}
                onClick={() => layout.setSlotA(tool)}
                onKeyDown={(event) => {
                  const offset =
                    event.key === "ArrowRight" || event.key === "ArrowDown"
                      ? 1
                      : event.key === "ArrowLeft" || event.key === "ArrowUp"
                        ? -1
                        : 0;
                  if (!offset && event.key !== "Home" && event.key !== "End") return;
                  event.preventDefault();
                  const nextIndex =
                    event.key === "Home"
                      ? 0
                      : event.key === "End"
                        ? tabs.length - 1
                        : (index + offset + tabs.length) % tabs.length;
                  const nextTool = tabs[nextIndex];
                  layout.setSlotA(nextTool);
                  document.getElementById(TOOL_META[nextTool].tabId)?.focus();
                }}
              >
                {meta.label}
              </button>
            );
          })}
        </div>

        <div className="studio-reference-controls">
          <label className="sr-only" htmlFor="inspector-slot-a-select">
            Primary inspector tool
          </label>
          <select
            id="inspector-slot-a-select"
            aria-label="Primary inspector tool"
            value={slotA}
            onChange={(e) => layout.setSlotA(e.target.value as InspectorTool)}
            className="studio-tool-select"
          >
            {INSPECTOR_TOOLS.map((tool) => (
              <option key={tool} value={tool}>
                {TOOL_META[tool].label}
              </option>
            ))}
          </select>

          <button
            type="button"
            data-testid="toggle-split-inspector"
            aria-pressed={layout.state.splitInspector}
            onClick={layout.toggleSplitInspector}
            className="studio-split-toggle"
            title="Toggle secondary split slot"
          >
            {layout.state.splitInspector ? "Unsplit" : "Split"}
          </button>
        </div>
      </div>

      <div
        id="workspace-reference-panel"
        role="tabpanel"
        aria-labelledby={TOOL_META[slotA].tabId}
        className="studio-inspector-slots"
        data-split={layout.state.splitInspector && Boolean(slotB) ? "true" : "false"}
      >
        {INSPECTOR_TOOLS.map((tool) => {
          if (!shouldMount(tool)) return null;
          const isA = slotA === tool;
          const isB = layout.state.splitInspector && slotB === tool;
          const visible = isA || isB;
          const order = isA ? 0 : isB ? 2 : 9;
          return (
            <div
              key={tool}
              hidden={!visible}
              style={{ order }}
              data-inspector-slot={isA ? "A" : isB ? "B" : undefined}
              className="studio-inspector-pane"
            >
              {renderToolContent(tool)}
            </div>
          );
        })}

        {layout.state.splitInspector && slotB && (
          <div style={{ order: 1 }} className="studio-slot-divider">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
              Slot B
            </span>
            <select
              aria-label="Secondary inspector tool"
              data-testid="inspector-slot-b-select"
              value={slotB}
              onChange={(e) => layout.setSlotB(e.target.value as InspectorTool)}
              className="studio-tool-select"
            >
              {INSPECTOR_TOOLS.filter((tool) => tool !== slotA).map((tool) => (
                <option key={tool} value={tool}>
                  {TOOL_META[tool].label}
                </option>
              ))}
            </select>
          </div>
        )}
      </div>
    </div>
  );
}
