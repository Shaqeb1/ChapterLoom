"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { flushSync } from "react-dom";
import {
  createAutosaveController,
  type AutosaveSaveResponse,
  type AutosaveSnapshot,
} from "../../domain/autosave-controller.ts";
import { createLocalStorageCrashBufferStore } from "../../domain/crash-buffer.ts";
import { AppServiceError, type AppErrorCode } from "../../domain/errors.ts";
import {
  INITIAL_TIPTAP_DOCUMENT,
  extractProseTextAndWordCount,
  type TiptapDocument,
} from "../../domain/tiptap.ts";
import type {
  RestoreSceneRevisionResult,
  SceneDetailDto,
} from "../../services/manuscript-service.ts";
import { SceneEditor, type EditorSelection, type UndoableApplyParams } from "../scene-editor.tsx";
import { SceneRevisionsPanel } from "../scene-revisions-panel.tsx";
import { useWorkspaceLayout } from "./layout-store.tsx";
import { useManuscript } from "./manuscript-store.tsx";

export interface BeatDraftHandoff {
  sceneId: string;
  summary: string;
  worldTimePointId: string | null;
  version: number;
}

export interface EditorSessionContextValue {
  editorDocument: TiptapDocument;
  editorContentVersion: number;
  autosaveSnapshot: AutosaveSnapshot;
  editorSelection: EditorSelection | null;
  selectionHandoff: { sceneId: string; version: number } | null;
  beatHandoff: BeatDraftHandoff | null;
  historyRefreshTick: number;
  flushScene: (sceneId: string) => Promise<{ ok: boolean; status: AutosaveSnapshot["status"] }>;
  saveSnapshot: (sceneId: string) => Promise<{ ok: boolean; status: AutosaveSnapshot["status"] }>;
  getSnapshot: () => AutosaveSnapshot;
  handleApplySuggestion: (
    id: string,
    action: "insert" | "replace",
    from: number,
    to: number,
    automated: boolean,
    acceptedHunkIds?: string[],
  ) => Promise<void>;
  handleDraftBeat: (summary: string, worldTimePointId: string | null) => void;
  registerUndoableApply: (handler: ((params: UndoableApplyParams) => boolean) | null) => void;
  handleRevisionRestored: (
    result: RestoreSceneRevisionResult,
    acceptedAi?: boolean,
    skipReloadContent?: boolean,
  ) => void;
  handleDocumentChange: (sceneId: string, doc: TiptapDocument) => void;
  handleSelectionChange: (selection: EditorSelection) => void;
  handleReviseSelection: (selection: EditorSelection) => void;
  handleRetrySave: () => void;
  handleRestoreRecoveryDraft: () => void;
  handleDiscardRecoveryDraft: () => void;
  handleResolveConflictKeepLocal: () => void;
  handleResolveConflictUseServer: () => void;
}

const EditorSessionContext = createContext<EditorSessionContextValue | null>(null);

export function EditorSessionProvider({
  initialScene,
  children,
}: {
  initialScene: SceneDetailDto | null;
  children: ReactNode;
}) {
  const layout = useWorkspaceLayout();
  const manuscript = useManuscript();

  const {
    csrfToken,
    csrfTokenRef,
    latestContextEpochRef,
    selectedScene,
    setSelectedScene,
    setTree,
    setErrorMessage,
    setStatusMessage,
    setBusy,
    setPendingSwitchAction,
    registerEditorBridge,
  } = manuscript;

  const [editorSelection, setEditorSelection] = useState<EditorSelection | null>(null);
  const [selectionHandoff, setSelectionHandoff] = useState<{ sceneId: string; version: number } | null>(null);
  const [beatHandoff, setBeatHandoff] = useState<BeatDraftHandoff | null>(null);
  const [historyRefreshTick, setHistoryRefreshTick] = useState<number>(0);
  const applyUndoableHandlerRef = useRef<((params: UndoableApplyParams) => boolean) | null>(null);

  const registerUndoableApply = useCallback((handler: ((params: UndoableApplyParams) => boolean) | null) => {
    applyUndoableHandlerRef.current = handler;
  }, []);

  const [editorDocument, setEditorDocument] = useState<TiptapDocument>(
    initialScene?.currentRevision.document ?? INITIAL_TIPTAP_DOCUMENT,
  );
  const [editorContentVersion, setEditorContentVersion] = useState<number>(0);
  const [autosaveSnapshot, setAutosaveSnapshot] = useState<AutosaveSnapshot>({
    projectId: initialScene?.scene.projectId ?? null,
    sceneId: initialScene?.scene.id ?? null,
    acknowledgedRevisionId: initialScene?.currentRevision.id ?? null,
    activeDocument: initialScene?.currentRevision.document ?? null,
    status: "Saved",
    wordCount: initialScene?.currentRevision.wordCount ?? 0,
    lastSavedAt: initialScene?.currentRevision.createdAt ?? null,
    lastError: null,
    conflict: null,
    recoveryDraft: null,
  });

  const controllerRef = useRef<ReturnType<typeof createAutosaveController> | null>(null);
  // Strict Mode may run setup again after cleanup. Each mount needs a live controller.
  useEffect(() => {
    const controller = createAutosaveController({
      debounceMs: 1500,
      crashBuffer: createLocalStorageCrashBufferStore(),
      transport: async (req) => {
        const token = csrfTokenRef.current;
        if (!token) {
          throw new Error("Local session handshake has not completed yet.");
        }
        const res = await fetch(`/api/v1/scenes/${encodeURIComponent(req.sceneId)}/document`, {
          method: "PUT",
          headers: {
            "Content-Type": "application/json",
            "X-CSRF-Token": token,
          },
          body: JSON.stringify({
            projectId: req.projectId,
            baseRevisionId: req.baseRevisionId,
            clientMutationId: req.clientMutationId,
            document: req.document,
            ...(req.reason ? { reason: req.reason } : {}),
          }),
        });
        if (!res.ok) {
          type SaveErrorBody = {
            error?: {
              code?: string;
              message?: string;
              details?: Record<string, unknown>;
              retryable?: boolean;
            };
          };
          let payload: SaveErrorBody | null = null;
          try {
            payload = (await res.json()) as SaveErrorBody;
          } catch {
            payload = null;
          }
          throw new AppServiceError({
            code: (payload?.error?.code as AppErrorCode | undefined) ?? "INTERNAL_ERROR",
            status: res.status,
            message: payload?.error?.message ?? `Save failed (${res.status}).`,
            details: payload?.error?.details,
            retryable: payload?.error?.retryable ?? res.status >= 500,
          });
        }
        return (await res.json()) as AutosaveSaveResponse;
      },
      onStateChange: (snapshot) => {
        setAutosaveSnapshot(snapshot);
      },
      onSaved: (response, meta) => {
        latestContextEpochRef.current = response.contextEpoch;
        setHistoryRefreshTick((n) => n + 1);
        setTree((prev) => {
          if (!prev) return prev;
          return {
            ...prev,
            contextEpoch: response.contextEpoch,
            project: {
              ...prev.project,
              contextEpoch: response.contextEpoch,
              updatedAt: response.savedAt,
            },
            books: prev.books.map((book) => ({
              ...book,
              chapters: book.chapters.map((chapter) => ({
                ...chapter,
                scenes: chapter.scenes.map((sc) =>
                  sc.id === meta.sceneId
                    ? { ...sc, wordCount: response.wordCount, currentRevisionId: response.revisionId, updatedAt: response.savedAt }
                    : sc,
                ),
              })),
            })),
          };
        });

        if (meta.isCurrentScene) {
          setSelectedScene((prev) => {
            if (!prev || prev.scene.id !== meta.sceneId) return prev;
            return {
              ...prev,
              contextEpoch: response.contextEpoch,
              scene: {
                ...prev.scene,
                currentRevisionId: response.revisionId,
                updatedAt: response.savedAt,
              },
              currentRevision: {
                ...prev.currentRevision,
                id: response.revisionId,
                contentHash: response.contentHash,
                wordCount: response.wordCount,
                reason: response.reason ?? "autosave",
                createdAt: response.savedAt,
              },
            };
          });
        }
      },
    });
    controllerRef.current = controller;
    return () => {
      controllerRef.current = null;
      controller.dispose();
    };
  }, []);

  const syncSceneIntoAutosave = useCallback((sceneDetail: SceneDetailDto | null) => {
    setSelectionHandoff((previous) => (previous?.sceneId === sceneDetail?.scene.id ? previous : null));
    setBeatHandoff((previous) => (previous?.sceneId === sceneDetail?.scene.id ? previous : null));
    const controller = controllerRef.current;
    if (!controller || !sceneDetail) return;
    const snap = controller.openScene({
      projectId: sceneDetail.scene.projectId,
      sceneId: sceneDetail.scene.id,
      revisionId: sceneDetail.currentRevision.id,
      document: sceneDetail.currentRevision.document,
      savedAt: sceneDetail.currentRevision.createdAt,
    });
    setAutosaveSnapshot(snap);
    setEditorDocument(snap.activeDocument ?? sceneDetail.currentRevision.document);
    setEditorContentVersion((v) => v + 1);
  }, []);

  const handleRevisionRestored = useCallback(
    (result: RestoreSceneRevisionResult, acceptedAi = false, skipReloadContent = false) => {
      if (!selectedScene) return;
      latestContextEpochRef.current = result.contextEpoch;
      setHistoryRefreshTick((n) => n + 1);
      const snap = controllerRef.current?.applyRestoredRevision({
        sceneId: result.sceneId,
        revisionId: result.revisionId,
        document: result.document,
        savedAt: result.savedAt,
      });
      if (snap) setAutosaveSnapshot(snap);
      setEditorDocument(result.document);
      if (!skipReloadContent) {
        setEditorContentVersion((v) => v + 1);
      }

      setTree((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          contextEpoch: result.contextEpoch,
          project: { ...prev.project, contextEpoch: result.contextEpoch, updatedAt: result.savedAt },
          books: prev.books.map((b) => ({
            ...b,
            chapters: b.chapters.map((c) => ({
              ...c,
              scenes: c.scenes.map((s) =>
                s.id === result.sceneId
                  ? { ...s, wordCount: result.wordCount, currentRevisionId: result.revisionId, updatedAt: result.savedAt }
                  : s,
              ),
            })),
          })),
        };
      });

      setSelectedScene((prev) =>
        prev && prev.scene.id === result.sceneId
          ? {
              ...prev,
              contextEpoch: result.contextEpoch,
              scene: { ...prev.scene, currentRevisionId: result.revisionId, updatedAt: result.savedAt },
              currentRevision: {
                ...prev.currentRevision,
                id: result.revisionId,
                parentRevisionId: prev.currentRevision.id,
                document: result.document,
                proseText: result.proseText,
                contentHash: result.contentHash,
                wordCount: result.wordCount,
                reason: acceptedAi ? "ai_accepted" : "restore",
                createdAt: result.savedAt,
              },
            }
          : prev,
      );
      setStatusMessage(
        `${acceptedAi ? "Applied suggestion" : "Restored revision"} as new revision (${result.wordCount} words)`,
      );
    },
    [selectedScene, latestContextEpochRef, setTree, setSelectedScene, setStatusMessage],
  );

  const flushScene = useCallback(async (sceneId: string) => {
    if (!controllerRef.current) return { ok: true, status: "Saved" as const };
    return controllerRef.current.flushScene(sceneId);
  }, []);

  const saveSnapshot = useCallback(async (sceneId: string) => {
    if (!controllerRef.current) return { ok: false, status: "Saved" as const };
    return controllerRef.current.saveSnapshot(sceneId);
  }, []);

  const getSnapshot = useCallback(() => {
    return (
      controllerRef.current?.getSnapshot() ?? {
        projectId: null,
        sceneId: null,
        acknowledgedRevisionId: null,
        activeDocument: null,
        status: "Saved",
        wordCount: 0,
        lastSavedAt: null,
        lastError: null,
        conflict: null,
        recoveryDraft: null,
      }
    );
  }, []);

  useEffect(() => {
    registerEditorBridge({
      flushScene,
      saveSnapshot,
      openScene: syncSceneIntoAutosave,
      getSnapshot,
      clearSelectionHandoffForOtherScene: (sceneId) =>
        setSelectionHandoff((previous) => (previous?.sceneId === sceneId ? previous : null)),
      applyRestoredRevision: handleRevisionRestored,
    });
    return () => registerEditorBridge(null);
  }, [registerEditorBridge, flushScene, saveSnapshot, syncSceneIntoAutosave, getSnapshot, handleRevisionRestored]);

  useEffect(() => {
    if (initialScene) {
      syncSceneIntoAutosave(initialScene);
    }
    const handleOnline = () => {
      controllerRef.current?.notifyOnline();
    };
    window.addEventListener("online", handleOnline);
    return () => {
      window.removeEventListener("online", handleOnline);
    };
  }, [initialScene, syncSceneIntoAutosave]);

  useEffect(() => {
    if (csrfToken) {
      controllerRef.current?.notifyOnline();
    }
  }, [csrfToken]);

  const handleApplySuggestion = useCallback(
    async (
      id: string,
      action: "insert" | "replace",
      from: number,
      to: number,
      automated: boolean,
      acceptedHunkIds?: string[],
    ) => {
      if (!selectedScene) return;
      const snap = controllerRef.current?.getSnapshot();
      if (!csrfToken || !snap || snap.sceneId !== selectedScene.scene.id || snap.status !== "Saved" || snap.recoveryDraft) {
        throw new Error("Save or resolve the current draft before applying.");
      }
      flushSync(() => setBusy(true));
      try {
        const path = automated
          ? "/api/v1/generation"
          : `/api/v1/clipboard/requests/${encodeURIComponent(id)}/apply`;
        const input = automated
          ? { action: "apply", requestId: id, edit: action, from, to, ...(acceptedHunkIds ? { acceptedHunkIds } : {}) }
          : { action, from, to, ...(acceptedHunkIds ? { acceptedHunkIds } : {}) };
        const res = await fetch(path, {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-CSRF-Token": csrfToken },
          body: JSON.stringify(input),
        });
        const payload = (await res.json()) as RestoreSceneRevisionResult & {
          mergedText?: string;
          error?: { message?: string; code?: string };
        };
        if (!res.ok) {
          throw Object.assign(new Error(payload.error?.message ?? "Could not apply suggestion."), {
            code: payload.error?.code,
          });
        }
        const appliedUndoably =
          typeof payload.mergedText === "string" &&
          Boolean(
            applyUndoableHandlerRef.current?.({
              sceneId: payload.sceneId,
              action,
              from,
              to,
              mergedText: payload.mergedText,
            }),
          );
        handleRevisionRestored(payload, true, appliedUndoably);
      } finally {
        setBusy(false);
      }
    },
    [selectedScene, csrfToken, setBusy, handleRevisionRestored],
  );

  const handleDraftBeat = useCallback(
    (summary: string, worldTimePointId: string | null) => {
      if (!selectedScene) return;
      setBeatHandoff((previous) => ({
        sceneId: selectedScene.scene.id,
        summary,
        worldTimePointId,
        version: (previous?.version ?? 0) + 1,
      }));
      layout.showReference("clipboard");
    },
    [selectedScene, layout],
  );

  const handleDocumentChange = useCallback(
    (scId: string, doc: TiptapDocument) => {
      setErrorMessage(null);
      setPendingSwitchAction(null);
      controllerRef.current?.recordEdit(scId, doc);
    },
    [setErrorMessage, setPendingSwitchAction],
  );

  const handleReviseSelection = useCallback(
    (selection: EditorSelection) => {
      if (!selection.text.trim()) return;
      setEditorSelection(selection);
      setSelectionHandoff((previous) => ({ sceneId: selection.sceneId, version: (previous?.version ?? 0) + 1 }));
      layout.showReference("clipboard");
    },
    [layout],
  );

  const handleRetrySave = useCallback(() => {
    void controllerRef.current?.retryNow();
  }, []);

  const handleRestoreRecoveryDraft = useCallback(() => {
    const restored = controllerRef.current?.restoreRecoveryDraft();
    if (restored) {
      setEditorDocument(restored);
      setEditorContentVersion((v) => v + 1);
    }
  }, []);

  const handleDiscardRecoveryDraft = useCallback(() => {
    const serverDoc = controllerRef.current?.discardRecoveryDraft();
    if (serverDoc) {
      setEditorDocument(serverDoc);
      setEditorContentVersion((v) => v + 1);
    }
  }, []);

  const handleResolveConflictKeepLocal = useCallback(() => {
    void (async () => {
      const localDoc = await controllerRef.current?.resolveConflictKeepLocal();
      if (localDoc) {
        setEditorDocument(localDoc);
        setEditorContentVersion((v) => v + 1);
      }
    })();
  }, []);

  const handleResolveConflictUseServer = useCallback(() => {
    const serverDoc = controllerRef.current?.resolveConflictUseServer();
    if (serverDoc) {
      setEditorDocument(serverDoc);
      setEditorContentVersion((v) => v + 1);
    }
  }, []);

  const value = useMemo<EditorSessionContextValue>(
    () => ({
      editorDocument,
      editorContentVersion,
      autosaveSnapshot,
      editorSelection,
      selectionHandoff,
      beatHandoff,
      historyRefreshTick,
      flushScene,
      saveSnapshot,
      getSnapshot,
      handleApplySuggestion,
      handleDraftBeat,
      registerUndoableApply,
      handleRevisionRestored,
      handleDocumentChange,
      handleSelectionChange: setEditorSelection,
      handleReviseSelection,
      handleRetrySave,
      handleRestoreRecoveryDraft,
      handleDiscardRecoveryDraft,
      handleResolveConflictKeepLocal,
      handleResolveConflictUseServer,
    }),
    [
      editorDocument,
      editorContentVersion,
      autosaveSnapshot,
      editorSelection,
      selectionHandoff,
      beatHandoff,
      historyRefreshTick,
      flushScene,
      saveSnapshot,
      getSnapshot,
      handleApplySuggestion,
      handleDraftBeat,
      registerUndoableApply,
      handleRevisionRestored,
      handleDocumentChange,
      handleReviseSelection,
      handleRetrySave,
      handleRestoreRecoveryDraft,
      handleDiscardRecoveryDraft,
      handleResolveConflictKeepLocal,
      handleResolveConflictUseServer,
    ],
  );

  return <EditorSessionContext.Provider value={value}>{children}</EditorSessionContext.Provider>;
}

export function useEditorSession(): EditorSessionContextValue {
  const ctx = useContext(EditorSessionContext);
  if (!ctx) {
    throw new Error("useEditorSession must be used inside EditorSessionProvider.");
  }
  return ctx;
}

export function EditorSurface({ headerContext }: { headerContext?: ReactNode }) {
  const layout = useWorkspaceLayout();
  const manuscript = useManuscript();
  const editorSession = useEditorSession();

  const {
    selectedScene,
    inspectedArchivedScene,
    setInspectedArchivedScene,
    csrfToken,
    busy,
    setErrorMessage,
    handleUpdateSceneMetadata,
  } = manuscript;

  const isLockedByStatus = selectedScene?.scene.status === "locked";

  return (
    <section aria-label="Scene workspace" className="studio-page">
      {inspectedArchivedScene && (
        <div data-testid="archived-scene-inspector" className="space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-4">
            <div>
              <span className="rounded bg-[var(--surface-subtle)] px-2 py-0.5 text-xs font-medium text-[var(--ink-secondary)]">
                Archived Scene (Read-Only)
              </span>
              <h2 className="mt-1 font-serif text-2xl font-semibold text-[var(--ink-primary)]">
                {inspectedArchivedScene.scene.title}
              </h2>
            </div>
            <button
              type="button"
              onClick={() => setInspectedArchivedScene(null)}
              className="studio-secondary text-xs"
            >
              Back to Editor
            </button>
          </div>
          <dl className="grid grid-cols-1 gap-3 rounded border border-[var(--border-subtle)] bg-[var(--surface-elevated)] p-3.5 text-xs sm:grid-cols-2">
            <div>
              <dt className="text-[var(--ink-muted)]">Scene ID (preserved):</dt>
              <dd className="font-mono text-[var(--ink-primary)]">{inspectedArchivedScene.scene.id}</dd>
            </div>
            <div>
              <dt className="text-[var(--ink-muted)]">World Coordinates:</dt>
              <dd className="font-medium text-[var(--ink-primary)]">
                {inspectedArchivedScene.scene.worldEntryId && inspectedArchivedScene.scene.worldExitId
                  ? `${inspectedArchivedScene.scene.worldEntryLabel ?? inspectedArchivedScene.scene.worldEntryId} (#${inspectedArchivedScene.scene.worldEntryOrdinal ?? "?"}) → ${inspectedArchivedScene.scene.worldExitLabel ?? inspectedArchivedScene.scene.worldExitId} (#${inspectedArchivedScene.scene.worldExitOrdinal ?? "?"})`
                  : "Not established (unknown)"}
              </dd>
            </div>
            <div>
              <dt className="text-[var(--ink-muted)]">Entry Anchor (preserved):</dt>
              <dd className="font-mono text-[var(--ink-secondary)]">{inspectedArchivedScene.boundaries.entry.id}</dd>
            </div>
            <div>
              <dt className="text-[var(--ink-muted)]">Exit Anchor (preserved):</dt>
              <dd className="font-mono text-[var(--ink-secondary)]">{inspectedArchivedScene.boundaries.exit.id}</dd>
            </div>
          </dl>
          <SceneRevisionsPanel
            sceneId={inspectedArchivedScene.scene.id}
            projectId={inspectedArchivedScene.scene.projectId}
            currentRevisionId={inspectedArchivedScene.currentRevision.id}
            currentProseText={inspectedArchivedScene.currentRevision.proseText}
            readOnly={true}
            hasUnsavedChanges={false}
            refreshVersion={editorSession.historyRefreshTick}
            csrfToken={csrfToken}
            onRestored={() => {}}
            onError={(msg) => setErrorMessage(msg)}
            onClose={() => setInspectedArchivedScene(null)}
          />
        </div>
      )}

      {/* Keep SceneEditor mounted even while viewing an archived scene or switching views. */}
      <div hidden={Boolean(inspectedArchivedScene)}>
        {selectedScene ? (
          <div className="studio-scene space-y-4">
            {headerContext}
            {isLockedByStatus && (
              <div
                role="status"
                data-testid="scene-locked-banner"
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--border-strong)] bg-[var(--surface-subtle)] px-3.5 py-2 text-xs text-[var(--ink-secondary)]"
              >
                <span>This scene is marked Locked and is read-only to protect final prose.</span>
                <button
                  type="button"
                  disabled={busy || !csrfToken}
                  onClick={() => void handleUpdateSceneMetadata({ status: "drafting" })}
                  className="studio-secondary min-h-7 px-2.5 py-1 text-xs"
                >
                  Unlock to Drafting
                </button>
              </div>
            )}
            <SceneEditor
              sceneId={selectedScene.scene.id}
              scene={selectedScene}
              entities={manuscript.entities}
              worldPoints={manuscript.worldTimePoints}
              csrfToken={csrfToken}
              highlightMentions={layout.highlightMentions}
              onToggleHighlightMentions={layout.toggleHighlightMentions}
              onSelectEntityInCodex={(entityId) => manuscript.openEntityInCodex(entityId)}
              onDraftBeat={editorSession.handleDraftBeat}
              onRegisterApplyEditor={editorSession.registerUndoableApply}
              initialDocument={editorSession.editorDocument}
              autosave={editorSession.autosaveSnapshot}
              externalContentVersion={editorSession.editorContentVersion}
              disabled={busy || isLockedByStatus}
              focusMode={layout.focusMode}
              onToggleFocusMode={layout.toggleFocus}
              onDocumentChange={editorSession.handleDocumentChange}
              onSelectionChange={editorSession.handleSelectionChange}
              onReviseSelection={editorSession.handleReviseSelection}
              onRetrySave={editorSession.handleRetrySave}
              onRestoreRecoveryDraft={editorSession.handleRestoreRecoveryDraft}
              onDiscardRecoveryDraft={editorSession.handleDiscardRecoveryDraft}
              onResolveConflictKeepLocal={editorSession.handleResolveConflictKeepLocal}
              onResolveConflictUseServer={editorSession.handleResolveConflictUseServer}
            />
          </div>
        ) : (
          <p className="text-sm text-[var(--ink-muted)]">Select or create a scene from the manuscript binder.</p>
        )}
      </div>
    </section>
  );
}

export function useCurrentProseText(): string {
  const { selectedScene } = useManuscript();
  const { autosaveSnapshot } = useEditorSession();
  return useMemo(() => {
    if (!selectedScene) return "";
    return extractProseTextAndWordCount(
      autosaveSnapshot.activeDocument ?? selectedScene.currentRevision.document,
    ).proseText;
  }, [selectedScene, autosaveSnapshot.activeDocument]);
}
