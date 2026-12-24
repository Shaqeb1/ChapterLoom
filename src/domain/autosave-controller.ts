import { buildCrashBufferEntry, type CrashBufferEntry, type CrashBufferStore } from "./crash-buffer.ts";
import { AppServiceError, isAppServiceError } from "./errors.ts";
import { extractProseTextAndWordCount, type TiptapDocument } from "./tiptap.ts";

export type AutosaveStatus = "Saved" | "Unsaved" | "Saving" | "Offline/retrying" | "Conflict";

export interface AutosaveSaveRequest {
  projectId: string;
  sceneId: string;
  baseRevisionId: string;
  clientMutationId: string;
  document: TiptapDocument;
  reason?: "autosave" | "snapshot";
}

export interface AutosaveSaveResponse {
  sceneId: string;
  revisionId: string;
  contentHash: string;
  wordCount: number;
  contextEpoch: number;
  savedAt: string;
  reason?: "autosave" | "snapshot" | "ai_accepted";
}

export interface ConflictServerRevision {
  id: string;
  proseText: string;
  document: TiptapDocument;
  wordCount: number;
  reason?: string;
  createdAt?: string;
}

export interface ConflictState {
  baseRevisionId: string;
  localDocument: TiptapDocument;
  localProseText: string;
  serverRevision: ConflictServerRevision;
}

export interface RecoveryDraftState {
  entry: CrashBufferEntry;
  serverAdvanced: boolean;
}

export interface AutosaveSnapshot {
  projectId: string | null;
  sceneId: string | null;
  acknowledgedRevisionId: string | null;
  activeDocument: TiptapDocument | null;
  status: AutosaveStatus;
  wordCount: number;
  lastSavedAt: string | null;
  lastError: string | null;
  conflict: ConflictState | null;
  recoveryDraft: RecoveryDraftState | null;
}

interface PerSceneSaveState {
  projectId: string;
  sceneId: string;
  acknowledgedRevisionId: string;
  acknowledgedDocument: TiptapDocument;
  acknowledgedDocJson: string;
  latestDocument: TiptapDocument;
  latestDocJson: string;
  editSeq: number;
  savedEditSeq: number;
  stateGeneration: number;
  inFlight: boolean;
  inFlightPromise: Promise<void> | null;
  pendingFlushWaiters: Array<(ok: boolean) => void>;
  queuedEdit: { editSeq: number; document: TiptapDocument; docJson: string } | null;
  debounceTimer: ReturnType<typeof setTimeout> | null;
  retryTimer: ReturnType<typeof setTimeout> | null;
  retryAttempt: number;
  status: AutosaveStatus;
  lastSavedAt: string | null;
  lastError: string | null;
  conflict: ConflictState | null;
  recoveryDraft: RecoveryDraftState | null;
}

export interface AutosaveControllerOptions {
  debounceMs?: number;
  retryDelaysMs?: number[];
  crashBuffer: CrashBufferStore;
  transport: (request: AutosaveSaveRequest) => Promise<AutosaveSaveResponse>;
  createMutationId?: () => string;
  onStateChange?: (snapshot: AutosaveSnapshot) => void;
  onSaved?: (response: AutosaveSaveResponse, state: { sceneId: string; isCurrentScene: boolean }) => void;
}

function defaultMutationId(): string {
  if (typeof globalThis.crypto?.randomUUID === "function") {
    return `mut_${globalThis.crypto.randomUUID()}`;
  }
  return `mut_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

export function createAutosaveController(options: AutosaveControllerOptions) {
  const debounceMs = options.debounceMs ?? 1500;
  const retryDelaysMs = options.retryDelaysMs ?? [1500, 3000, 6000, 10000];
  const createMutationId = options.createMutationId ?? defaultMutationId;

  const sceneStates = new Map<string, PerSceneSaveState>();
  let activeSceneId: string | null = null;
  let disposed = false;

  function buildSnapshot(state: PerSceneSaveState | null): AutosaveSnapshot {
    if (!state) {
      return {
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
      };
    }

    const { wordCount } = extractProseTextAndWordCount(state.latestDocument);
    return {
      projectId: state.projectId,
      sceneId: state.sceneId,
      acknowledgedRevisionId: state.acknowledgedRevisionId,
      activeDocument: state.latestDocument,
      status: state.status,
      wordCount,
      lastSavedAt: state.lastSavedAt,
      lastError: state.lastError,
      conflict: state.conflict,
      recoveryDraft: state.recoveryDraft,
    };
  }

  function emitIfActive(sceneId: string): void {
    if (disposed || sceneId !== activeSceneId) return;
    const state = sceneStates.get(sceneId) ?? null;
    options.onStateChange?.(buildSnapshot(state));
  }

  function clearTimers(state: PerSceneSaveState): void {
    if (state.debounceTimer !== null) {
      clearTimeout(state.debounceTimer);
      state.debounceTimer = null;
    }
    if (state.retryTimer !== null) {
      clearTimeout(state.retryTimer);
      state.retryTimer = null;
    }
  }

  function resolveWaiters(state: PerSceneSaveState, ok: boolean): void {
    if (state.pendingFlushWaiters.length === 0) return;
    const waiters = state.pendingFlushWaiters.splice(0, state.pendingFlushWaiters.length);
    for (const resolve of waiters) {
      resolve(ok);
    }
  }

  function scheduleDebounce(state: PerSceneSaveState): void {
    clearTimers(state);
    state.debounceTimer = setTimeout(() => {
      state.debounceTimer = null;
      void dispatchSave(state);
    }, debounceMs);
  }

  function scheduleRetry(state: PerSceneSaveState): void {
    if (disposed || state.conflict) return;
    if (state.retryTimer !== null) {
      clearTimeout(state.retryTimer);
    }
    const idx = Math.min(state.retryAttempt, retryDelaysMs.length - 1);
    const delay = retryDelaysMs[idx] ?? 5000;
    state.retryAttempt += 1;
    state.retryTimer = setTimeout(() => {
      state.retryTimer = null;
      void dispatchSave(state);
    }, delay);
  }

  async function dispatchSave(state: PerSceneSaveState, reason: "autosave" | "snapshot" = "autosave"): Promise<void> {
    if (disposed || state.conflict) {
      resolveWaiters(state, false);
      return;
    }
    if (state.inFlight) {
      return;
    }
    if (reason === "autosave" && state.editSeq === state.savedEditSeq && !state.queuedEdit) {
      state.status = "Saved";
      options.crashBuffer.remove(state.sceneId);
      emitIfActive(state.sceneId);
      resolveWaiters(state, true);
      return;
    }

    clearTimers(state);

    const targetEditSeq = state.editSeq;
    const targetDoc = state.latestDocument;
    const targetDocJson = state.latestDocJson;
    const baseRevisionId = state.acknowledgedRevisionId;
    const dispatchGen = state.stateGeneration;
    state.queuedEdit = null;
    state.inFlight = true;
    state.status = "Saving";
    state.lastError = null;
    emitIfActive(state.sceneId);

    const request: AutosaveSaveRequest = {
      projectId: state.projectId,
      sceneId: state.sceneId,
      baseRevisionId,
      clientMutationId: createMutationId(),
      document: targetDoc,
      ...(reason === "snapshot" ? { reason: "snapshot" } : {}),
    };

    const run = (async () => {
      try {
        const response = await options.transport(request);
        if (disposed || state.stateGeneration !== dispatchGen) {
          return;
        }

        // Advance acknowledged base revision even if a newer edit occurred or user navigated away.
        state.acknowledgedRevisionId = response.revisionId;
        state.acknowledgedDocument = targetDoc;
        state.acknowledgedDocJson = targetDocJson;
        state.savedEditSeq = Math.max(state.savedEditSeq, targetEditSeq);
        state.lastSavedAt = response.savedAt;
        state.retryAttempt = 0;
        state.lastError = null;
        state.inFlight = false;
        state.inFlightPromise = null;

        options.onSaved?.(response, {
          sceneId: state.sceneId,
          isCurrentScene: state.sceneId === activeSceneId,
        });

        const hasNewerEdits = state.editSeq > targetEditSeq || state.queuedEdit !== null;
        if (hasNewerEdits) {
          // Keep the crash buffer with updated baseRevisionId and immediately save the queued newer edits.
          const refreshedBuffer = buildCrashBufferEntry({
            sceneId: state.sceneId,
            projectId: state.projectId,
            baseRevisionId: response.revisionId,
            document: state.latestDocument,
          });
          options.crashBuffer.set(refreshedBuffer);
          state.status = "Unsaved";
          emitIfActive(state.sceneId);
          await dispatchSave(state);
          return;
        }

        options.crashBuffer.remove(state.sceneId);
        state.status = "Saved";
        emitIfActive(state.sceneId);
        resolveWaiters(state, true);
      } catch (err) {
        if (disposed || state.stateGeneration !== dispatchGen) {
          return;
        }
        state.inFlight = false;
        state.inFlightPromise = null;

        // Always keep the latest local draft in the crash buffer when a save fails.
        options.crashBuffer.set(
          buildCrashBufferEntry({
            sceneId: state.sceneId,
            projectId: state.projectId,
            baseRevisionId: state.acknowledgedRevisionId,
            document: state.latestDocument,
          }),
        );

        if (isAppServiceError(err) && err.code === "REVISION_CONFLICT") {
          const serverRevRaw = err.details?.currentRevision as Partial<ConflictServerRevision> | undefined;
          const serverRevId =
            (err.details?.currentRevisionId as string | undefined) ?? serverRevRaw?.id ?? "";
          const { proseText: localProseText } = extractProseTextAndWordCount(state.latestDocument);
          const serverDocument = serverRevRaw?.document ?? state.acknowledgedDocument;
          const serverProseText =
            typeof serverRevRaw?.proseText === "string"
              ? serverRevRaw.proseText
              : extractProseTextAndWordCount(serverDocument).proseText;
          const serverWordCount =
            typeof serverRevRaw?.wordCount === "number"
              ? serverRevRaw.wordCount
              : extractProseTextAndWordCount(serverDocument).wordCount;

          state.queuedEdit = null;
          state.status = "Conflict";
          state.lastError = err.message;
          state.conflict = {
            baseRevisionId,
            localDocument: state.latestDocument,
            localProseText,
            serverRevision: {
              id: serverRevId,
              proseText: serverProseText,
              document: serverDocument,
              wordCount: serverWordCount,
              reason: serverRevRaw?.reason,
              createdAt: serverRevRaw?.createdAt,
            },
          };
          emitIfActive(state.sceneId);
          resolveWaiters(state, false);
          return;
        }

        const message =
          err instanceof AppServiceError
            ? err.message
            : err instanceof Error
              ? err.message
              : "Network or storage error while saving.";
        state.lastError = message;

        const isNonRetryableClientError =
          isAppServiceError(err) && err.status >= 400 && err.status < 500 && err.status !== 408 && err.status !== 429;
        if (isNonRetryableClientError) {
          state.status = "Unsaved";
          emitIfActive(state.sceneId);
          resolveWaiters(state, false);
          return;
        }

        state.status = "Offline/retrying";
        emitIfActive(state.sceneId);
        resolveWaiters(state, false);
        scheduleRetry(state);
      }
    })();

    state.inFlightPromise = run;
    await run;
  }

  return {
    openScene(params: {
      projectId: string;
      sceneId: string;
      revisionId: string;
      document: TiptapDocument;
      savedAt?: string;
    }): AutosaveSnapshot {
      activeSceneId = params.sceneId;
      const docJson = JSON.stringify(params.document);
      const existing = sceneStates.get(params.sceneId);
      const buffered = options.crashBuffer.get(params.sceneId);

      // If an in-flight save is still running from before navigating away, keep its edit sequence intact.
      if (existing && (existing.inFlight || existing.editSeq > existing.savedEditSeq || existing.conflict)) {
        // Check if server moved ahead while user was viewing another scene
        if (!existing.inFlight && existing.acknowledgedRevisionId !== params.revisionId && !existing.conflict) {
          const { proseText: localProseText } = extractProseTextAndWordCount(existing.latestDocument);
          const { proseText: serverProseText, wordCount: serverWordCount } = extractProseTextAndWordCount(
            params.document,
          );
          existing.status = "Conflict";
          existing.conflict = {
            baseRevisionId: existing.acknowledgedRevisionId,
            localDocument: existing.latestDocument,
            localProseText,
            serverRevision: {
              id: params.revisionId,
              proseText: serverProseText,
              document: params.document,
              wordCount: serverWordCount,
              createdAt: params.savedAt,
            },
          };
          existing.recoveryDraft = buffered ? { entry: buffered, serverAdvanced: true } : null;
        }
        emitIfActive(params.sceneId);
        return buildSnapshot(existing);
      }

      let recoveryDraft: RecoveryDraftState | null = null;
      let conflict: ConflictState | null = null;
      let status: AutosaveStatus = "Saved";

      if (buffered) {
        const bufferedJson = JSON.stringify(buffered.document);
        if (bufferedJson === docJson) {
          options.crashBuffer.remove(params.sceneId);
        } else {
          const serverAdvanced = buffered.baseRevisionId !== params.revisionId;
          recoveryDraft = { entry: buffered, serverAdvanced };
          if (serverAdvanced) {
            const { proseText: serverProseText, wordCount: serverWordCount } = extractProseTextAndWordCount(
              params.document,
            );
            status = "Conflict";
            conflict = {
              baseRevisionId: buffered.baseRevisionId,
              localDocument: buffered.document,
              localProseText: buffered.proseText,
              serverRevision: {
                id: params.revisionId,
                proseText: serverProseText,
                document: params.document,
                wordCount: serverWordCount,
                createdAt: params.savedAt,
              },
            };
          }
        }
      }

      const state: PerSceneSaveState = {
        projectId: params.projectId,
        sceneId: params.sceneId,
        acknowledgedRevisionId: params.revisionId,
        acknowledgedDocument: params.document,
        acknowledgedDocJson: docJson,
        latestDocument: params.document,
        latestDocJson: docJson,
        editSeq: 0,
        savedEditSeq: 0,
        stateGeneration: 0,
        inFlight: false,
        inFlightPromise: null,
        pendingFlushWaiters: [],
        queuedEdit: null,
        debounceTimer: null,
        retryTimer: null,
        retryAttempt: 0,
        status,
        lastSavedAt: params.savedAt ?? null,
        lastError: null,
        conflict,
        recoveryDraft,
      };
      sceneStates.set(params.sceneId, state);
      emitIfActive(params.sceneId);
      return buildSnapshot(state);
    },

    recordEdit(sceneId: string, document: TiptapDocument): void {
      if (disposed || sceneId !== activeSceneId) return;
      const state = sceneStates.get(sceneId);
      if (!state || state.conflict) return;

      const nextDocJson = JSON.stringify(document);
      if (nextDocJson === state.latestDocJson && state.editSeq === state.savedEditSeq && !state.inFlight) {
        return;
      }

      state.editSeq += 1;
      state.latestDocument = document;
      state.latestDocJson = nextDocJson;
      state.recoveryDraft = null;
      state.lastError = null;

      options.crashBuffer.set(
        buildCrashBufferEntry({
          sceneId: state.sceneId,
          projectId: state.projectId,
          baseRevisionId: state.acknowledgedRevisionId,
          document,
        }),
      );

      if (state.inFlight) {
        state.queuedEdit = { editSeq: state.editSeq, document, docJson: nextDocJson };
        emitIfActive(sceneId);
        return;
      }

      state.status = "Unsaved";
      emitIfActive(sceneId);
      scheduleDebounce(state);
    },

    async flushScene(sceneId: string): Promise<{ ok: boolean; status: AutosaveStatus }> {
      const state = sceneStates.get(sceneId);
      if (!state) return { ok: true, status: "Saved" };
      if (state.conflict) return { ok: false, status: "Conflict" };

      clearTimers(state);

      if (state.editSeq === state.savedEditSeq && !state.inFlight && !state.queuedEdit) {
        return { ok: true, status: state.status };
      }

      const waiterPromise = new Promise<boolean>((resolve) => {
        state.pendingFlushWaiters.push(resolve);
      });

      if (state.inFlight && state.inFlightPromise) {
        await state.inFlightPromise;
      } else {
        await dispatchSave(state);
      }

      const ok = await waiterPromise;
      return { ok, status: state.status };
    },

    restoreRecoveryDraft(): TiptapDocument | null {
      if (!activeSceneId) return null;
      const state = sceneStates.get(activeSceneId);
      if (!state || !state.recoveryDraft) return null;

      const draftDoc = state.recoveryDraft.entry.document;
      state.recoveryDraft = null;
      state.conflict = null;
      state.editSeq += 1;
      state.latestDocument = draftDoc;
      state.latestDocJson = JSON.stringify(draftDoc);
      state.status = "Unsaved";
      state.lastError = null;

      options.crashBuffer.set(
        buildCrashBufferEntry({
          sceneId: state.sceneId,
          projectId: state.projectId,
          baseRevisionId: state.acknowledgedRevisionId,
          document: draftDoc,
        }),
      );
      emitIfActive(state.sceneId);
      scheduleDebounce(state);
      return draftDoc;
    },

    discardRecoveryDraft(): TiptapDocument | null {
      if (!activeSceneId) return null;
      const state = sceneStates.get(activeSceneId);
      if (!state) return null;
      state.recoveryDraft = null;
      state.conflict = null;
      state.latestDocument = state.acknowledgedDocument;
      state.latestDocJson = state.acknowledgedDocJson;
      state.savedEditSeq = state.editSeq;
      state.status = "Saved";
      state.lastError = null;
      options.crashBuffer.remove(state.sceneId);
      emitIfActive(state.sceneId);
      return state.acknowledgedDocument;
    },

    async resolveConflictKeepLocal(): Promise<TiptapDocument | null> {
      if (!activeSceneId) return null;
      const state = sceneStates.get(activeSceneId);
      if (!state || !state.conflict) return null;

      const localDoc = state.conflict.localDocument;
      state.acknowledgedRevisionId = state.conflict.serverRevision.id;
      state.conflict = null;
      state.recoveryDraft = null;
      state.editSeq += 1;
      state.latestDocument = localDoc;
      state.latestDocJson = JSON.stringify(localDoc);
      state.lastError = null;

      options.crashBuffer.set(
        buildCrashBufferEntry({
          sceneId: state.sceneId,
          projectId: state.projectId,
          baseRevisionId: state.acknowledgedRevisionId,
          document: localDoc,
        }),
      );
      await dispatchSave(state);
      return localDoc;
    },

    resolveConflictUseServer(): TiptapDocument | null {
      if (!activeSceneId) return null;
      const state = sceneStates.get(activeSceneId);
      if (!state || !state.conflict) return null;

      const serverRev = state.conflict.serverRevision;
      state.acknowledgedRevisionId = serverRev.id;
      state.acknowledgedDocument = serverRev.document;
      state.acknowledgedDocJson = JSON.stringify(serverRev.document);
      state.latestDocument = serverRev.document;
      state.latestDocJson = state.acknowledgedDocJson;
      state.savedEditSeq = state.editSeq;
      state.queuedEdit = null;
      state.conflict = null;
      state.recoveryDraft = null;
      state.status = "Saved";
      state.lastError = null;
      options.crashBuffer.remove(state.sceneId);
      emitIfActive(state.sceneId);
      return serverRev.document;
    },

    async retryNow(): Promise<void> {
      if (!activeSceneId) return;
      const state = sceneStates.get(activeSceneId);
      if (!state || state.conflict) return;
      clearTimers(state);
      await dispatchSave(state);
    },

    async saveSnapshot(sceneId: string): Promise<{ ok: boolean; status: AutosaveStatus }> {
      const state = sceneStates.get(sceneId);
      if (!state) return { ok: false, status: "Saved" };
      if (state.conflict) return { ok: false, status: "Conflict" };

      clearTimers(state);
      while (state.inFlight && state.inFlightPromise) {
        await state.inFlightPromise;
      }
      if (disposed) return { ok: false, status: state.status };
      if (state.conflict) return { ok: false, status: "Conflict" };

      const waiterPromise = new Promise<boolean>((resolve) => {
        state.pendingFlushWaiters.push(resolve);
      });
      await dispatchSave(state, "snapshot");
      const ok = await waiterPromise;
      return { ok, status: state.status };
    },

    applyRestoredRevision(params: {
      sceneId: string;
      revisionId: string;
      document: TiptapDocument;
      savedAt: string;
    }): AutosaveSnapshot {
      const state = sceneStates.get(params.sceneId);
      if (!state) {
        return buildSnapshot(null);
      }
      clearTimers(state);
      state.stateGeneration += 1;
      state.inFlight = false;
      state.inFlightPromise = null;
      resolveWaiters(state, false);
      const docJson = JSON.stringify(params.document);
      state.acknowledgedRevisionId = params.revisionId;
      state.acknowledgedDocument = params.document;
      state.acknowledgedDocJson = docJson;
      state.latestDocument = params.document;
      state.latestDocJson = docJson;
      state.savedEditSeq = state.editSeq;
      state.queuedEdit = null;
      state.conflict = null;
      state.recoveryDraft = null;
      state.status = "Saved";
      state.lastSavedAt = params.savedAt;
      state.lastError = null;
      options.crashBuffer.remove(state.sceneId);
      emitIfActive(state.sceneId);
      return buildSnapshot(state);
    },

    notifyOnline(): void {
      if (!activeSceneId) return;
      const state = sceneStates.get(activeSceneId);
      if (!state || state.status !== "Offline/retrying" || state.inFlight || state.conflict) return;
      clearTimers(state);
      void dispatchSave(state);
    },

    getSnapshot(): AutosaveSnapshot {
      return buildSnapshot(activeSceneId ? sceneStates.get(activeSceneId) ?? null : null);
    },

    dispose(): void {
      disposed = true;
      for (const state of sceneStates.values()) {
        clearTimers(state);
        resolveWaiters(state, false);
      }
      sceneStates.clear();
    },
  };
}
