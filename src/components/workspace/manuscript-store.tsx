"use client";

import type { createManuscriptService } from "../../services/manuscript-service.ts";
import { CodexHostContext, type CodexHostValue } from "../codex/codex-host-context.tsx";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type MutableRefObject,
  type ReactNode,
  type SetStateAction,
} from "react";
import type { AutosaveSnapshot } from "../../domain/autosave-controller.ts";
import type { EntityKind, SceneStatus } from "../../domain/ids.ts";
import type {
  ArchiveSceneResult,
  EntityDto,
  ProjectDto,
  ProjectTreeDto,
  RestoreSceneRevisionResult,
  SceneAttachmentDto,
  SceneDetailDto,
  SceneTreeNodeDto,
  UnarchiveSceneResult,
  WorldTimePointDto,
} from "../../services/manuscript-service.ts";
import type { CommitRestoreResult } from "../../services/recovery-service.ts";
import { useWorkspaceLayout } from "./layout-store.tsx";
import type { StudioAction } from "../studio-action-menu.tsx";

interface ApiErrorPayload {
  error?: {
    code?: string;
    message?: string;
    details?: Record<string, unknown>;
  };
  requestId?: string;
}

export interface EditorSessionBridge {
  flushScene: (sceneId: string) => Promise<{ ok: boolean; status: AutosaveSnapshot["status"] }>;
  saveSnapshot: (sceneId: string) => Promise<{ ok: boolean; status: AutosaveSnapshot["status"] }>;
  openScene: (detail: SceneDetailDto) => void;
  getSnapshot: () => AutosaveSnapshot;
  clearSelectionHandoffForOtherScene: (sceneId: string | undefined) => void;
  applyRestoredRevision: (result: RestoreSceneRevisionResult, acceptedAi?: boolean) => void;
}

export interface ContinuitySummary {
  staleCount: number;
  diagnosticCount: number;
  contextEpoch: number;
}

const sessionHandshakeCache = new Map<string, Promise<string>>();

function runSessionHandshake(launchToken: string): Promise<string> {
  const existing = sessionHandshakeCache.get(launchToken);
  if (existing) {
    return existing;
  }

  const promise = (async () => {
    const res = await fetch("/api/v1/session", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ launchToken }),
    });
    const payload = (await res.json()) as { csrfToken?: string } & ApiErrorPayload;
    if (!res.ok || !payload.csrfToken) {
      throw new Error(payload.error?.message ?? "Failed to establish local session.");
    }
    return payload.csrfToken;
  })();

  sessionHandshakeCache.set(launchToken, promise);
  return promise;
}

export async function parseApiError(res: Response): Promise<string> {
  try {
    const payload = (await res.json()) as ApiErrorPayload;
    if (payload.error?.code && payload.error?.message) {
      const rawConflicts = payload.error.details?.conflicts;
      if (Array.isArray(rawConflicts) && rawConflicts.length > 0) {
        const detailLines = rawConflicts
          .map((item) =>
            item && typeof item === "object" && "message" in item && typeof item.message === "string"
              ? item.message
              : null,
          )
          .filter((v): v is string => Boolean(v));
        if (detailLines.length > 0) {
          return `${payload.error.code}: ${payload.error.message} (${detailLines.join("; ")})`;
        }
      }
      return `${payload.error.code}: ${payload.error.message}`;
    }
    return payload.error?.message ?? `Request failed (${res.status}).`;
  } catch {
    return `Request failed (${res.status}).`;
  }
}

export interface ManuscriptStoreProviderProps {
  initialProjects: ProjectDto[];
  initialTree: ProjectTreeDto | null;
  initialEntities?: EntityDto[];
  initialWorldTimePoints?: WorldTimePointDto[];
  initialScene: SceneDetailDto | null;
  initialRecoveryNotice?: string | null;
  initialLaunchToken: string;
  children: ReactNode;
}

export interface ManuscriptContextValue {
  projects: ProjectDto[];
  setProjects: Dispatch<SetStateAction<ProjectDto[]>>;
  tree: ProjectTreeDto | null;
  setTree: Dispatch<SetStateAction<ProjectTreeDto | null>>;
  entities: EntityDto[];
  worldTimePoints: WorldTimePointDto[];
  selectedScene: SceneDetailDto | null;
  setSelectedScene: Dispatch<SetStateAction<SceneDetailDto | null>>;
  inspectedArchivedScene: SceneDetailDto | null;
  setInspectedArchivedScene: Dispatch<SetStateAction<SceneDetailDto | null>>;
  csrfToken: string | null;
  csrfTokenRef: MutableRefObject<string | null>;
  sessionError: string | null;
  recoveryNotice: string | null;
  setRecoveryNotice: Dispatch<SetStateAction<string | null>>;
  statusMessage: string;
  setStatusMessage: Dispatch<SetStateAction<string>>;
  errorMessage: string | null;
  setErrorMessage: Dispatch<SetStateAction<string | null>>;
  busy: boolean;
  setBusy: Dispatch<SetStateAction<boolean>>;
  showArchiveDrawer: boolean;
  setShowArchiveDrawer: Dispatch<SetStateAction<boolean>>;
  unarchiveChapterTargets: Record<string, string>;
  setUnarchiveChapterTargets: Dispatch<SetStateAction<Record<string, string>>>;
  pendingSwitchAction: { label: string; run: () => Promise<void> } | null;
  setPendingSwitchAction: Dispatch<SetStateAction<{ label: string; run: () => Promise<void> } | null>>;
  newProjectTitle: string;
  setNewProjectTitle: Dispatch<SetStateAction<string>>;
  newBookTitle: string;
  setNewBookTitle: Dispatch<SetStateAction<string>>;
  chapterTitles: Record<string, string>;
  setChapterTitles: Dispatch<SetStateAction<Record<string, string>>>;
  sceneTitles: Record<string, string>;
  setSceneTitles: Dispatch<SetStateAction<Record<string, string>>>;
  sceneAction: { kind: "move" | "archive"; scene: SceneTreeNodeDto; epoch: number } | null;
  setSceneAction: Dispatch<SetStateAction<{ kind: "move" | "archive"; scene: SceneTreeNodeDto; epoch: number } | null>>;
  continuitySummary: ContinuitySummary | null;
  latestContextEpochRef: MutableRefObject<number>;
  allChapters: Array<{ id: string; label: string }>;
  attachedEntityIds: ReadonlySet<string>;
  unattachedEntities: EntityDto[];
  activeSiblings: SceneTreeNodeDto[];
  activeIndex: number;
  activeTreeScene: SceneTreeNodeDto | undefined;
  selectedBreadcrumbs: string | null;
  registerEditorBridge: (bridge: EditorSessionBridge | null) => void;
  requireCsrf: () => string;
  syncBibleContextEpoch: (contextEpoch: number) => void;
  syncCanonCommit: (projectId: string, contextEpoch: number, canonRevision: number) => void;
  refreshTreeAndScene: (projectId: string, preferredSceneId?: string | null) => Promise<void>;
  handleCreateEntity: (input: { kind: EntityKind; authorLabel: string; authorNotes: string }) => Promise<EntityDto | null>;
  handleUpdateEntity: (
    entityId: string,
    input: { kind: EntityKind; authorLabel: string; authorNotes: string },
  ) => Promise<boolean>;
  handleRemoveEntity: (entityId: string) => Promise<boolean>;
  handleAttachEntityToScene: (entityId: string) => Promise<boolean>;
  handleDetachEntityFromScene: (entityId: string) => Promise<boolean>;
  handleCreateWorldPoint: (input: { ordinal: number; label: string }) => Promise<WorldTimePointDto | null>;
  handleUpdateWorldPoint: (
    pointId: string,
    input: { ordinal?: number; label?: string; confirmCanonImpact?: boolean },
  ) => Promise<{ ok: boolean; requiresConfirmation?: boolean; message?: string }>;
  handleDeleteWorldPoint: (pointId: string) => Promise<boolean>;
  handleUpdateSceneMetadata: (patch: {
    title?: string;
    authorBeats?: string;
    povEntityId?: string | null;
    status?: SceneStatus;
    colorTag?: string | null;
    synopsis?: string;
    worldEntryId?: string | null;
    worldExitId?: string | null;
  }) => Promise<{ ok: boolean; error?: string }>;
  handleSelectProject: (projectId: string) => Promise<void>;
  handleSelectScene: (sceneId: string, openHistory?: boolean) => Promise<void>;
  handleArchiveScene: (sceneId: string) => Promise<void>;
  handleInspectArchivedScene: (sceneId: string) => Promise<void>;
  handleUnarchiveScene: (sceneId: string, fallbackChapterId: string) => Promise<void>;
  handleCreateProject: (titleOverride?: string, genre?: string) => Promise<boolean>;
  handleCreateBook: (titleOverride?: string) => Promise<boolean>;
  handleCreateChapter: (bookId: string) => Promise<void>;
  handleCreateScene: (chapterId: string, titleOverride?: string) => Promise<void>;
  applyOrder: (tree: ProjectTreeDto) => void;
  submitReorder: (
    moves: Array<{ id: string; parentId: string; position: number }>,
    description: string,
    expectedEpoch?: number,
  ) => Promise<void>;
  orderActions: (id: string, parentId: string, title: string, position: number, count: number) => StudioAction[];
  sceneActions: (
    scene: SceneTreeNodeDto,
    position: number,
    count: number,
    autosaveSnapshot: AutosaveSnapshot,
    inEditor?: boolean,
  ) => StudioAction[];
  openSceneHistory: () => void;
  handleRestoreCommitted: (committed: CommitRestoreResult) => Promise<void>;
  flushBeforeRestore: () => Promise<void>;
  selectedCodexEntityId: string | null;
  storySection: "all" | "character" | "world";
  setStorySection: (section: "all" | "character" | "world") => void;
  setSelectedCodexEntityId: (entityId: string | null) => void;
  openEntityInCodex: (entityId: string) => void;
  handleAddAlias: (entityId: string, alias: string) => Promise<boolean>;
  handleRemoveAlias: (entityId: string, aliasId: string) => Promise<boolean>;
  handleUpsertAttribute: (entityId: string, attrKey: string, attrValue: string) => Promise<boolean>;
  handleRemoveAttribute: (entityId: string, attributeId: string) => Promise<boolean>;
}

const ManuscriptContext = createContext<ManuscriptContextValue | null>(null);

export function ManuscriptProvider({
  initialProjects,
  initialTree,
  initialEntities = [],
  initialWorldTimePoints = [],
  initialScene,
  initialRecoveryNotice = null,
  initialLaunchToken,
  children,
}: ManuscriptStoreProviderProps) {
  const layout = useWorkspaceLayout();

  const [projects, setProjects] = useState<ProjectDto[]>(initialProjects);
  const [tree, setTree] = useState<ProjectTreeDto | null>(initialTree);
  const [entities, setEntities] = useState<EntityDto[]>(initialEntities);
  const [worldTimePoints, setWorldTimePoints] = useState<WorldTimePointDto[]>(initialWorldTimePoints);
  const [selectedScene, setSelectedScene] = useState<SceneDetailDto | null>(initialScene);
  const [inspectedArchivedScene, setInspectedArchivedScene] = useState<SceneDetailDto | null>(null);

  const [csrfToken, setCsrfToken] = useState<string | null>(null);
  const [sessionError, setSessionError] = useState<string | null>(null);
  const [recoveryNotice, setRecoveryNotice] = useState<string | null>(initialRecoveryNotice);
  const [statusMessage, setStatusMessage] = useState<string>("Connecting local session...");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState<boolean>(false);

  const [showArchiveDrawer, setShowArchiveDrawer] = useState<boolean>(false);
  const [unarchiveChapterTargets, setUnarchiveChapterTargets] = useState<Record<string, string>>({});
  const [pendingSwitchAction, setPendingSwitchAction] = useState<{
    label: string;
    run: () => Promise<void>;
  } | null>(null);

  const [newProjectTitle, setNewProjectTitle] = useState<string>("");
  const [newBookTitle, setNewBookTitle] = useState<string>("");
  const [chapterTitles, setChapterTitles] = useState<Record<string, string>>({});
  const [sceneTitles, setSceneTitles] = useState<Record<string, string>>({});
  const [sceneAction, setSceneAction] = useState<{ kind: "move" | "archive"; scene: SceneTreeNodeDto; epoch: number } | null>(null);
  const [continuitySummary, setContinuitySummary] = useState<ContinuitySummary | null>(null);
  const [storySection, setStorySection] = useState<"all" | "character" | "world">("all");
  const [selectedCodexEntityId, setSelectedCodexEntityId] = useState<string | null>(null);

  const csrfTokenRef = useRef<string | null>(null);
  csrfTokenRef.current = csrfToken;

  const latestContextEpochRef = useRef<number>(initialTree?.contextEpoch ?? 0);
  if (tree) {
    latestContextEpochRef.current = tree.contextEpoch;
  }

  const loadedEntitiesProjectIdRef = useRef<string | null>(initialTree?.project.id ?? null);
  const activeProjectId = tree?.project.id ?? null;
  const activeProjectIdRef = useRef(activeProjectId);
  useEffect(() => {
    activeProjectIdRef.current = activeProjectId;
  }, [activeProjectId]);

  const editorBridgeRef = useRef<EditorSessionBridge | null>(null);
  const registerEditorBridge = useCallback((bridge: EditorSessionBridge | null) => {
    editorBridgeRef.current = bridge;
  }, []);

  useEffect(() => {
    let active = true;
    async function handshake() {
      try {
        const token = await runSessionHandshake(initialLaunchToken);
        if (active) {
          csrfTokenRef.current = token;
          setCsrfToken(token);
          setSessionError(null);
          setStatusMessage("Local service is ready");
        }
      } catch (err) {
        if (active) {
          setSessionError(err instanceof Error ? err.message : "Local session failed.");
          setStatusMessage("Session unavailable");
        }
      }
    }
    void handshake();
    return () => {
      active = false;
    };
  }, [initialLaunchToken]);

  const requireCsrf = useCallback((): string => {
    if (!csrfTokenRef.current) {
      throw new Error(sessionError ?? "Local session is not ready yet.");
    }
    return csrfTokenRef.current;
  }, [sessionError]);

  const sortEntitiesForDisplay = useCallback((items: EntityDto[]): EntityDto[] => {
    return [...items].sort(
      (a, b) =>
        a.authorLabel.localeCompare(b.authorLabel, undefined, { sensitivity: "base" }) ||
        a.id.localeCompare(b.id),
    );
  }, []);

  const refreshWorldTimePoints = useCallback(async (projectId: string) => {
    const res = await fetch(`/api/v1/world-time-points?projectId=${encodeURIComponent(projectId)}`, {
      method: "GET",
      cache: "no-store",
    });
    if (!res.ok) throw new Error(await parseApiError(res));
    const payload = (await res.json()) as { worldTimePoints: WorldTimePointDto[] };
    setWorldTimePoints(payload.worldTimePoints);
  }, []);

  const refreshEntities = useCallback(async (projectId: string) => {
    const [entRes, wtpRes] = await Promise.all([
      fetch(`/api/v1/entities?projectId=${encodeURIComponent(projectId)}`, { method: "GET", cache: "no-store" }),
      fetch(`/api/v1/world-time-points?projectId=${encodeURIComponent(projectId)}`, { method: "GET", cache: "no-store" }),
    ]);
    if (!entRes.ok) throw new Error(await parseApiError(entRes));
    if (!wtpRes.ok) throw new Error(await parseApiError(wtpRes));
    const entPayload = (await entRes.json()) as { entities: EntityDto[] };
    const wtpPayload = (await wtpRes.json()) as { worldTimePoints: WorldTimePointDto[] };
    loadedEntitiesProjectIdRef.current = projectId;
    setEntities(entPayload.entities);
    setWorldTimePoints(wtpPayload.worldTimePoints);
  }, []);

  useEffect(() => {
    const activeId = tree?.project.id ?? null;
    if (!activeId) {
      loadedEntitiesProjectIdRef.current = null;
      setEntities([]);
      setWorldTimePoints([]);
      return;
    }
    if (loadedEntitiesProjectIdRef.current !== activeId) {
      void refreshEntities(activeId).catch((err) => {
        setErrorMessage(err instanceof Error ? err.message : "Failed to load Story Bible entries.");
      });
    }
  }, [tree?.project.id, refreshEntities]);

  // Keep Scene Context Bar Continuity Health synchronized behind continuity-service.ts.
  const activeCanonRevision = tree?.project.canonRevision ?? 0;
  const activeEpoch = tree?.contextEpoch ?? 0;
  useEffect(() => {
    if (!csrfToken || !activeProjectId) {
      setContinuitySummary(null);
      return;
    }
    const controller = new AbortController();
    fetch(`/api/v1/continuity?projectId=${encodeURIComponent(activeProjectId)}&offset=0&diagnosticOffset=0`, {
      cache: "no-store",
      headers: { "X-CSRF-Token": csrfToken },
      signal: controller.signal,
    })
      .then(async (res) => {
        if (!res.ok) return null;
        return (await res.json()) as { total: number; diagnosticTotal: number; contextEpoch: number };
      })
      .then((data) => {
        if (!controller.signal.aborted && data) {
          setContinuitySummary({
            staleCount: data.total,
            diagnosticCount: data.diagnosticTotal,
            contextEpoch: data.contextEpoch,
          });
        }
      })
      .catch(() => {
        // Continuity summary is non-blocking; ContinuityPanel surfaces detailed errors when opened.
      });
    return () => controller.abort();
  }, [csrfToken, activeProjectId, activeEpoch, activeCanonRevision]);

  const syncBibleContextEpoch = useCallback((contextEpoch: number) => {
    latestContextEpochRef.current = contextEpoch;
    setTree((prev) =>
      prev
        ? {
            ...prev,
            contextEpoch,
            project: {
              ...prev.project,
              contextEpoch,
            },
          }
        : prev,
    );
  }, []);

  const syncCanonCommit = useCallback((projectId: string, contextEpoch: number, canonRevision: number) => {
    if (projectId !== activeProjectIdRef.current) return;
    latestContextEpochRef.current = Math.max(latestContextEpochRef.current, contextEpoch);
    setTree((previous) => {
      if (previous?.project.id !== projectId) return previous;
      const epoch = Math.max(previous.contextEpoch, contextEpoch);
      return {
        ...previous,
        contextEpoch: epoch,
        project: {
          ...previous.project,
          contextEpoch: epoch,
          canonRevision: Math.max(previous.project.canonRevision, canonRevision),
        },
      };
    });
  }, []);

  const refreshTreeOnly = useCallback(async (projectId: string) => {
    const treeRes = await fetch(`/api/v1/projects/${encodeURIComponent(projectId)}/tree`, {
      method: "GET",
      cache: "no-store",
    });
    if (!treeRes.ok) throw new Error(await parseApiError(treeRes));
    setTree((await treeRes.json()) as ProjectTreeDto);
  }, []);

  const refreshTreeAndScene = useCallback(
    async (projectId: string, preferredSceneId?: string | null) => {
      const treeRes = await fetch(`/api/v1/projects/${encodeURIComponent(projectId)}/tree`, {
        method: "GET",
        cache: "no-store",
      });
      if (!treeRes.ok) throw new Error(await parseApiError(treeRes));
      const nextTree = (await treeRes.json()) as ProjectTreeDto;
      const firstSceneId =
        nextTree.books.flatMap((b) => b.chapters.flatMap((c) => c.scenes))[0]?.id ?? null;
      const targetSceneId =
        preferredSceneId &&
        nextTree.books.some((b) =>
          b.chapters.some((c) => c.scenes.some((s) => s.id === preferredSceneId)),
        )
          ? preferredSceneId
          : firstSceneId;

      let detail: SceneDetailDto | null = null;
      if (targetSceneId) {
        const sceneRes = await fetch(
          `/api/v1/scenes/${encodeURIComponent(targetSceneId)}?projectId=${encodeURIComponent(projectId)}`,
          { method: "GET", cache: "no-store" },
        );
        if (!sceneRes.ok) throw new Error(await parseApiError(sceneRes));
        detail = (await sceneRes.json()) as SceneDetailDto;
      }
      // Publish the switch only after the target and its supporting data load.
      await refreshEntities(projectId);
      setInspectedArchivedScene(null);
      setTree(nextTree);
      setSelectedScene(detail);
      if (detail) editorBridgeRef.current?.openScene(detail);
    },
    [refreshEntities],
  );

  const flushBeforeSwitching = useCallback(
    async (
      currentSceneId: string | undefined,
      actionLabel: string,
      switchAction: () => Promise<void>,
    ): Promise<boolean> => {
      if (!currentSceneId || !editorBridgeRef.current) {
        setPendingSwitchAction(null);
        return true;
      }
      const result = await editorBridgeRef.current.flushScene(currentSceneId);
      if (!result.ok) {
        setPendingSwitchAction({ label: actionLabel, run: switchAction });
        setErrorMessage(
          "Could not save pending scene edits before switching. Your edits remain in this editor. Browser draft recovery may be unavailable.",
        );
        return false;
      }
      setPendingSwitchAction(null);
      return true;
    },
    [],
  );

  const openSceneHistory = useCallback(() => {
    layout.selectView("review");
    layout.setSlotA("revisions");
  }, [layout]);

  useEffect(() => {
    if (tree) setProjects(list => list.map(p => p.id === tree.project.id ? tree.project : p));
  }, [tree?.project]);

  const projectId = tree?.project.id;
  const sceneId = selectedScene?.scene.id;
  useEffect(() => {
    if (!projectId || (sceneId && selectedScene?.scene.projectId !== projectId)) return;
    try {
      document.cookie = "studio-resume=" + projectId + "." + (sceneId ?? "") + "; Path=/; SameSite=Strict; Max-Age=31536000";
      if (sceneId) localStorage.setItem("studio-scene:" + projectId, sceneId);
    } catch {
      // Browser privacy settings may prevent resuming. Writing stays available.
    }
  }, [projectId, sceneId, selectedScene?.scene.projectId]);

  const handleSelectProject = useCallback(
    async (projectId: string) => {
      setErrorMessage(null);
      const executeSwitch = async () => {
        setPendingSwitchAction(null);
        setBusy(true);
        try {
          let preferred: string | null = null;
          try {
            preferred = localStorage.getItem("studio-scene:" + projectId);
          } catch {
            // Fall back to the first active scene.
          }
          await refreshTreeAndScene(projectId, preferred);
          setStatusMessage("Project loaded");
        } catch (err) {
          setErrorMessage(err instanceof Error ? err.message : "Could not load project.");
        } finally {
          setBusy(false);
        }
      };
      const canSwitch = await flushBeforeSwitching(
        selectedScene?.scene.id,
        "Switch project anyway (keep local draft)",
        executeSwitch,
      );
      if (!canSwitch) return;
      await executeSwitch();
    },
    [flushBeforeSwitching, refreshTreeAndScene, selectedScene?.scene.id],
  );

  const handleSelectScene = useCallback(
    async (sceneId: string, openHistory = false) => {
      if (!tree) return;
      if ((layout.activeView === "plan" || layout.activeView === "publish" || openHistory) && !inspectedArchivedScene && selectedScene?.scene.id === sceneId) {
        if (openHistory) openSceneHistory();
        else layout.returnToWriting();
        return;
      }
      setErrorMessage(null);
      const projectId = tree.project.id;
      const executeSwitch = async () => {
        setPendingSwitchAction(null);
        setInspectedArchivedScene(null);
        setBusy(true);
        try {
          const res = await fetch(
            `/api/v1/scenes/${encodeURIComponent(sceneId)}?projectId=${encodeURIComponent(projectId)}`,
            { method: "GET", cache: "no-store" },
          );
          if (!res.ok) throw new Error(await parseApiError(res));
          const detail = (await res.json()) as SceneDetailDto;
          setSelectedScene(detail);
          editorBridgeRef.current?.openScene(detail);
          if (openHistory) openSceneHistory();
          else layout.returnToWriting();
        } catch (err) {
          setErrorMessage(err instanceof Error ? err.message : "Could not load scene.");
        } finally {
          setBusy(false);
        }
      };

      if (selectedScene && selectedScene.scene.id !== sceneId) {
        const canSwitch = await flushBeforeSwitching(
          selectedScene.scene.id,
          "Switch scene anyway (keep local draft)",
          executeSwitch,
        );
        if (!canSwitch) return;
      }
      await executeSwitch();
    },
    [tree, layout, inspectedArchivedScene, selectedScene, openSceneHistory, flushBeforeSwitching],
  );

  const handleCreateEntity = useCallback(
    async (input: { kind: EntityKind; authorLabel: string; authorNotes: string }): Promise<EntityDto | null> => {
      if (!tree) return null;
      setErrorMessage(null);
      setBusy(true);
      try {
        const token = requireCsrf();
        const res = await fetch("/api/v1/entities", {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-CSRF-Token": token },
          body: JSON.stringify({
            projectId: tree.project.id,
            kind: input.kind,
            authorLabel: input.authorLabel,
            authorNotes: input.authorNotes,
          }),
        });
        if (!res.ok) throw new Error(await parseApiError(res));
        const payload = (await res.json()) as { entity: EntityDto; contextEpoch: number };
        setEntities((prev) => sortEntitiesForDisplay([...prev, payload.entity]));
        syncBibleContextEpoch(payload.contextEpoch);
        setStatusMessage(`Added "${payload.entity.authorLabel}" to Story Bible`);
        return payload.entity;
      } catch (err) {
        setErrorMessage(err instanceof Error ? err.message : "Failed to create Story Bible entry.");
        return null;
      } finally {
        setBusy(false);
      }
    },
    [tree, requireCsrf, sortEntitiesForDisplay, syncBibleContextEpoch],
  );

  const handleUpdateEntity = useCallback(
    async (
      entityId: string,
      input: { kind: EntityKind; authorLabel: string; authorNotes: string },
    ): Promise<boolean> => {
      if (!tree) return false;
      setErrorMessage(null);
      setBusy(true);
      try {
        const token = requireCsrf();
        const res = await fetch(`/api/v1/entities/${encodeURIComponent(entityId)}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json", "X-CSRF-Token": token },
          body: JSON.stringify({
            projectId: tree.project.id,
            kind: input.kind,
            authorLabel: input.authorLabel,
            authorNotes: input.authorNotes,
          }),
        });
        if (!res.ok) throw new Error(await parseApiError(res));
        const payload = (await res.json()) as { entity: EntityDto; contextEpoch: number };
        setEntities((prev) =>
          sortEntitiesForDisplay(prev.map((item) => (item.id === entityId ? payload.entity : item))),
        );
        setSelectedScene((prev) =>
          prev
            ? {
                ...prev,
                contextEpoch: payload.contextEpoch,
                attachments: prev.attachments.map((attachment) =>
                  attachment.entityId === entityId
                    ? {
                        ...attachment,
                        kind: payload.entity.kind,
                        authorLabel: payload.entity.authorLabel,
                        authorNotes: payload.entity.authorNotes,
                      }
                    : attachment,
                ),
              }
            : prev,
        );
        syncBibleContextEpoch(payload.contextEpoch);
        setStatusMessage(`Updated Story Bible entry "${payload.entity.authorLabel}"`);
        return true;
      } catch (err) {
        setErrorMessage(err instanceof Error ? err.message : "Failed to update Story Bible entry.");
        return false;
      } finally {
        setBusy(false);
      }
    },
    [tree, requireCsrf, sortEntitiesForDisplay, syncBibleContextEpoch],
  );

  const openEntityInCodex = useCallback(
    (entityId: string) => {
      setSelectedCodexEntityId(entityId);
      layout.selectView("codex");
      layout.showReference("bible");
    },
    [layout],
  );

  type ManuscriptService = ReturnType<typeof createManuscriptService>;
  type AliasMutatePayload = ReturnType<ManuscriptService["addEntityAlias"]>;
  type AttrMutatePayload = ReturnType<ManuscriptService["upsertEntityAttribute"]>;

  const handleAddAlias = useCallback(
    async (entityId: string, alias: string): Promise<boolean> => {
      if (!tree) return false;
      setErrorMessage(null);
      setBusy(true);
      try {
        const token = requireCsrf();
        const res = await fetch(`/api/v1/entities/${encodeURIComponent(entityId)}/aliases`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-CSRF-Token": token },
          body: JSON.stringify({ projectId: tree.project.id, alias }),
        });
        if (!res.ok) throw new Error(await parseApiError(res));
        const payload = (await res.json()) as AliasMutatePayload;
        syncBibleContextEpoch(payload.contextEpoch);
        await refreshEntities(tree.project.id);
        setStatusMessage("Added entity alias");
        return true;
      } catch (err) {
        setErrorMessage(err instanceof Error ? err.message : "Failed to add entity alias.");
        return false;
      } finally {
        setBusy(false);
      }
    },
    [tree, requireCsrf, syncBibleContextEpoch, refreshEntities],
  );

  const handleRemoveAlias = useCallback(
    async (entityId: string, aliasId: string): Promise<boolean> => {
      if (!tree) return false;
      setErrorMessage(null);
      setBusy(true);
      try {
        const token = requireCsrf();
        const res = await fetch(
          `/api/v1/entities/${encodeURIComponent(entityId)}/aliases?aliasId=${encodeURIComponent(aliasId)}&projectId=${encodeURIComponent(tree.project.id)}`,
          { method: "DELETE", headers: { "X-CSRF-Token": token } },
        );
        if (!res.ok) throw new Error(await parseApiError(res));
        const payload = (await res.json()) as { contextEpoch: number };
        syncBibleContextEpoch(payload.contextEpoch);
        await refreshEntities(tree.project.id);
        setStatusMessage("Removed entity alias");
        return true;
      } catch (err) {
        setErrorMessage(err instanceof Error ? err.message : "Failed to remove entity alias.");
        return false;
      } finally {
        setBusy(false);
      }
    },
    [tree, requireCsrf, syncBibleContextEpoch, refreshEntities],
  );

  const handleUpsertAttribute = useCallback(
    async (entityId: string, attrKey: string, attrValue: string): Promise<boolean> => {
      if (!tree) return false;
      setErrorMessage(null);
      setBusy(true);
      try {
        const token = requireCsrf();
        const res = await fetch(`/api/v1/entities/${encodeURIComponent(entityId)}/attributes`, {
          method: "PUT",
          headers: { "Content-Type": "application/json", "X-CSRF-Token": token },
          body: JSON.stringify({ projectId: tree.project.id, attrKey, attrValue }),
        });
        if (!res.ok) throw new Error(await parseApiError(res));
        const payload = (await res.json()) as AttrMutatePayload;
        syncBibleContextEpoch(payload.contextEpoch);
        await refreshEntities(tree.project.id);
        setStatusMessage("Saved entity attribute");
        return true;
      } catch (err) {
        setErrorMessage(err instanceof Error ? err.message : "Failed to save entity attribute.");
        return false;
      } finally {
        setBusy(false);
      }
    },
    [tree, requireCsrf, syncBibleContextEpoch, refreshEntities],
  );

  const handleRemoveAttribute = useCallback(
    async (entityId: string, attributeId: string): Promise<boolean> => {
      if (!tree) return false;
      setErrorMessage(null);
      setBusy(true);
      try {
        const token = requireCsrf();
        const res = await fetch(
          `/api/v1/entities/${encodeURIComponent(entityId)}/attributes?attributeId=${encodeURIComponent(attributeId)}&projectId=${encodeURIComponent(tree.project.id)}`,
          { method: "DELETE", headers: { "X-CSRF-Token": token } },
        );
        if (!res.ok) throw new Error(await parseApiError(res));
        const payload = (await res.json()) as { contextEpoch: number };
        syncBibleContextEpoch(payload.contextEpoch);
        await refreshEntities(tree.project.id);
        setStatusMessage("Removed entity attribute");
        return true;
      } catch (err) {
        setErrorMessage(err instanceof Error ? err.message : "Failed to remove entity attribute.");
        return false;
      } finally {
        setBusy(false);
      }
    },
    [tree, requireCsrf, syncBibleContextEpoch, refreshEntities],
  );

  const handleRemoveEntity = useCallback(
    async (entityId: string): Promise<boolean> => {
      if (!tree) return false;
      setErrorMessage(null);
      setBusy(true);
      try {
        const token = requireCsrf();
        const res = await fetch(
          `/api/v1/entities/${encodeURIComponent(entityId)}?projectId=${encodeURIComponent(tree.project.id)}`,
          { method: "DELETE", headers: { "X-CSRF-Token": token } },
        );
        if (!res.ok) throw new Error(await parseApiError(res));
        const payload = (await res.json()) as { entityId: string; removed: boolean; contextEpoch: number };
        setEntities((prev) => prev.filter((item) => item.id !== entityId));
        setSelectedScene((prev) =>
          prev
            ? {
                ...prev,
                contextEpoch: payload.contextEpoch,
                attachments: prev.attachments.filter((attachment) => attachment.entityId !== entityId),
              }
            : prev,
        );
        setInspectedArchivedScene((prev) =>
          prev
            ? {
                ...prev,
                attachments: prev.attachments.filter((attachment) => attachment.entityId !== entityId),
              }
            : prev,
        );
        syncBibleContextEpoch(payload.contextEpoch);
        setStatusMessage("Removed entry from active Story Bible");
        return true;
      } catch (err) {
        setErrorMessage(err instanceof Error ? err.message : "Failed to remove Story Bible entry.");
        return false;
      } finally {
        setBusy(false);
      }
    },
    [tree, requireCsrf, syncBibleContextEpoch],
  );

  const handleAttachEntityToScene = useCallback(
    async (entityId: string): Promise<boolean> => {
      if (!tree || !selectedScene) return false;
      const targetSceneId = selectedScene.scene.id;
      setErrorMessage(null);
      setBusy(true);
      try {
        const token = requireCsrf();
        const res = await fetch(`/api/v1/scenes/${encodeURIComponent(targetSceneId)}/entities`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-CSRF-Token": token },
          body: JSON.stringify({ projectId: tree.project.id, entityId }),
        });
        if (!res.ok) throw new Error(await parseApiError(res));
        const payload = (await res.json()) as {
          sceneId: string;
          entityId: string;
          attachments: SceneAttachmentDto[];
          contextEpoch: number;
        };
        setSelectedScene((prev) =>
          prev && prev.scene.id === targetSceneId
            ? { ...prev, contextEpoch: payload.contextEpoch, attachments: payload.attachments }
            : prev,
        );
        syncBibleContextEpoch(payload.contextEpoch);
        setStatusMessage("Attached Story Bible entry to scene");
        return true;
      } catch (err) {
        setErrorMessage(err instanceof Error ? err.message : "Failed to attach Story Bible entry.");
        return false;
      } finally {
        setBusy(false);
      }
    },
    [tree, selectedScene, requireCsrf, syncBibleContextEpoch],
  );

  const handleDetachEntityFromScene = useCallback(
    async (entityId: string): Promise<boolean> => {
      if (!tree || !selectedScene) return false;
      const targetSceneId = selectedScene.scene.id;
      setErrorMessage(null);
      setBusy(true);
      try {
        const token = requireCsrf();
        const res = await fetch(
          `/api/v1/scenes/${encodeURIComponent(targetSceneId)}/entities/${encodeURIComponent(entityId)}?projectId=${encodeURIComponent(tree.project.id)}`,
          { method: "DELETE", headers: { "X-CSRF-Token": token } },
        );
        if (!res.ok) throw new Error(await parseApiError(res));
        const payload = (await res.json()) as {
          sceneId: string;
          entityId: string;
          attachments: SceneAttachmentDto[];
          contextEpoch: number;
        };
        setSelectedScene((prev) =>
          prev && prev.scene.id === targetSceneId
            ? { ...prev, contextEpoch: payload.contextEpoch, attachments: payload.attachments }
            : prev,
        );
        syncBibleContextEpoch(payload.contextEpoch);
        setStatusMessage("Detached Story Bible entry from scene");
        return true;
      } catch (err) {
        setErrorMessage(err instanceof Error ? err.message : "Failed to detach Story Bible entry.");
        return false;
      } finally {
        setBusy(false);
      }
    },
    [tree, selectedScene, requireCsrf, syncBibleContextEpoch],
  );

  const handleCreateWorldPoint = useCallback(
    async (input: { ordinal: number; label: string }): Promise<WorldTimePointDto | null> => {
      if (!tree) return null;
      setErrorMessage(null);
      setBusy(true);
      try {
        const token = requireCsrf();
        const res = await fetch("/api/v1/world-time-points", {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-CSRF-Token": token },
          body: JSON.stringify({
            projectId: tree.project.id,
            ordinal: input.ordinal,
            label: input.label,
          }),
        });
        if (!res.ok) throw new Error(await parseApiError(res));
        const payload = (await res.json()) as {
          worldTimePoint: WorldTimePointDto;
          worldTimePoints: WorldTimePointDto[];
          contextEpoch: number;
        };
        setWorldTimePoints(payload.worldTimePoints);
        syncBibleContextEpoch(payload.contextEpoch);
        setStatusMessage(`Added world point #${payload.worldTimePoint.ordinal}: ${payload.worldTimePoint.label}`);
        return payload.worldTimePoint;
      } catch (err) {
        setErrorMessage(err instanceof Error ? err.message : "Failed to create world-time point.");
        return null;
      } finally {
        setBusy(false);
      }
    },
    [tree, requireCsrf, syncBibleContextEpoch],
  );

  const handleUpdateWorldPoint = useCallback(
    async (
      pointId: string,
      input: { ordinal?: number; label?: string; confirmCanonImpact?: boolean },
    ): Promise<{ ok: boolean; requiresConfirmation?: boolean; message?: string }> => {
      if (!tree) return { ok: false };
      setErrorMessage(null);
      setBusy(true);
      try {
        const token = requireCsrf();
        const res = await fetch(`/api/v1/world-time-points/${encodeURIComponent(pointId)}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json", "X-CSRF-Token": token },
          body: JSON.stringify({
            projectId: tree.project.id,
            expectedContextEpoch: latestContextEpochRef.current,
            ...input,
          }),
        });
        if (!res.ok) {
          const errBody = (await res.json().catch(() => null)) as ApiErrorPayload | null;
          const msg = errBody?.error?.message ?? `Request failed (${res.status}).`;
          if (errBody?.error?.details?.requiresConfirmation === true) {
            return { ok: false, requiresConfirmation: true, message: msg };
          }
          const conflicts = errBody?.error?.details?.conflicts;
          const detail =
            Array.isArray(conflicts) && conflicts.length > 0
              ? conflicts
                  .map((c) => (c && typeof c === "object" && "message" in c ? String(c.message) : ""))
                  .filter(Boolean)
                  .join("; ")
              : "";
          throw new Error(detail ? `${errBody?.error?.code ?? "ERROR"}: ${msg} (${detail})` : msg);
        }
        const payload = (await res.json()) as {
          worldTimePoint: WorldTimePointDto;
          worldTimePoints: WorldTimePointDto[];
          contextEpoch: number;
        };
        setWorldTimePoints(payload.worldTimePoints);
        syncBibleContextEpoch(payload.contextEpoch);
        await refreshTreeOnly(tree.project.id);
        setSelectedScene((prev) => {
          if (!prev) return prev;
          const pt = payload.worldTimePoint;
          return {
            ...prev,
            contextEpoch: payload.contextEpoch,
            scene: {
              ...prev.scene,
              ...(prev.scene.worldEntryId === pt.id
                ? { worldEntryOrdinal: pt.ordinal, worldEntryLabel: pt.label }
                : {}),
              ...(prev.scene.worldExitId === pt.id
                ? { worldExitOrdinal: pt.ordinal, worldExitLabel: pt.label }
                : {}),
            },
          };
        });
        setStatusMessage(`Updated world point #${payload.worldTimePoint.ordinal}: ${payload.worldTimePoint.label}`);
        return { ok: true };
      } catch (err) {
        setErrorMessage(err instanceof Error ? err.message : "Failed to update world-time point.");
        return { ok: false };
      } finally {
        setBusy(false);
      }
    },
    [tree, requireCsrf, syncBibleContextEpoch, refreshTreeOnly],
  );

  const handleDeleteWorldPoint = useCallback(
    async (pointId: string): Promise<boolean> => {
      if (!tree) return false;
      setErrorMessage(null);
      setBusy(true);
      try {
        const token = requireCsrf();
        const res = await fetch(
          `/api/v1/world-time-points/${encodeURIComponent(pointId)}?projectId=${encodeURIComponent(tree.project.id)}&expectedContextEpoch=${encodeURIComponent(String(latestContextEpochRef.current))}`,
          { method: "DELETE", headers: { "X-CSRF-Token": token } },
        );
        if (!res.ok) throw new Error(await parseApiError(res));
        const payload = (await res.json()) as {
          worldTimePoints: WorldTimePointDto[];
          contextEpoch: number;
        };
        setWorldTimePoints(payload.worldTimePoints);
        syncBibleContextEpoch(payload.contextEpoch);
        setStatusMessage("Deleted unused world-time point");
        return true;
      } catch (err) {
        setErrorMessage(err instanceof Error ? err.message : "Failed to delete world-time point.");
        return false;
      } finally {
        setBusy(false);
      }
    },
    [tree, requireCsrf, syncBibleContextEpoch],
  );

  const handleUpdateSceneMetadata = useCallback(
    async (patch: {
      title?: string;
      authorBeats?: string;
      povEntityId?: string | null;
      status?: SceneStatus;
      colorTag?: string | null;
      synopsis?: string;
      worldEntryId?: string | null;
      worldExitId?: string | null;
    }): Promise<{ ok: boolean; error?: string }> => {
      if (!tree || !selectedScene) return { ok: false, error: "No scene selected." };
      setErrorMessage(null);
      setBusy(true);
      try {
        const token = requireCsrf();
        const res = await fetch(`/api/v1/scenes/${encodeURIComponent(selectedScene.scene.id)}/metadata`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json", "X-CSRF-Token": token },
          body: JSON.stringify({
            projectId: tree.project.id,
            expectedContextEpoch: latestContextEpochRef.current,
            ...patch,
          }),
        });
        if (!res.ok) {
          const msg = await parseApiError(res);
          setErrorMessage(msg);
          return { ok: false, error: msg };
        }
        const payload = (await res.json()) as {
          sceneDetail: SceneDetailDto;
          tree: ProjectTreeDto;
          contextEpoch: number;
        };
        latestContextEpochRef.current = payload.contextEpoch;
        setTree(payload.tree);
        setSelectedScene(payload.sceneDetail);
        if (patch.worldEntryId !== undefined || patch.worldExitId !== undefined) {
          await refreshWorldTimePoints(tree.project.id);
        }
        if (patch.status !== undefined) {
          setStatusMessage(`Scene status set to ${patch.status}`);
        } else if (patch.povEntityId !== undefined) {
          const povLabel = entities.find((e) => e.id === patch.povEntityId)?.authorLabel;
          setStatusMessage(povLabel ? `Scene POV set to ${povLabel}` : "Cleared scene POV");
        } else if (patch.worldEntryId !== undefined || patch.worldExitId !== undefined) {
          setStatusMessage(
            payload.sceneDetail.scene.worldEntryOrdinal !== null &&
              payload.sceneDetail.scene.worldExitOrdinal !== null
              ? `Saved world chronology (#${payload.sceneDetail.scene.worldEntryOrdinal} → #${payload.sceneDetail.scene.worldExitOrdinal})`
              : "Cleared scene world chronology to unknown",
          );
        } else if (patch.title !== undefined) {
          setStatusMessage(`Renamed scene to "${payload.sceneDetail.scene.title}"`);
        }
        return { ok: true };
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Failed to update scene metadata.";
        setErrorMessage(msg);
        return { ok: false, error: msg };
      } finally {
        setBusy(false);
      }
    },
    [tree, selectedScene, requireCsrf, refreshWorldTimePoints, entities],
  );

  const handleArchiveScene = useCallback(
    async (sceneId: string) => {
      if (!tree) return;
      setErrorMessage(null);
      const snap = editorBridgeRef.current?.getSnapshot();

      if (selectedScene?.scene.id === sceneId) {
        if (snap?.status === "Conflict") {
          setErrorMessage("Resolve the active revision conflict before archiving so neither draft is lost.");
          return;
        }
        if (snap && snap.status !== "Saved" && editorBridgeRef.current) {
          const flushed = await editorBridgeRef.current.flushScene(sceneId);
          if (!flushed.ok) {
            setErrorMessage(
              "Cannot archive scene while unsaved changes failed to save. Your local draft remains preserved in the crash buffer.",
            );
            return;
          }
        }
      }

      setBusy(true);
      try {
        const token = requireCsrf();
        const res = await fetch(`/api/v1/scenes/${encodeURIComponent(sceneId)}/archive`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-CSRF-Token": token },
          body: JSON.stringify({
            projectId: tree.project.id,
            expectedContextEpoch: latestContextEpochRef.current,
          }),
        });
        if (!res.ok) throw new Error(await parseApiError(res));
        const payload = (await res.json()) as ArchiveSceneResult;
        latestContextEpochRef.current = payload.contextEpoch;
        setTree(payload.tree);
        setShowArchiveDrawer(true);
        setPendingSwitchAction(null);

        if (selectedScene?.scene.id === sceneId) {
          const nextActiveScene = payload.tree.books.flatMap((b) => b.chapters.flatMap((c) => c.scenes))[0];
          if (nextActiveScene) {
            const nextRes = await fetch(
              `/api/v1/scenes/${encodeURIComponent(nextActiveScene.id)}?projectId=${encodeURIComponent(tree.project.id)}`,
              { method: "GET", cache: "no-store" },
            );
            if (nextRes.ok) {
              const detail = (await nextRes.json()) as SceneDetailDto;
              setSelectedScene(detail);
              editorBridgeRef.current?.openScene(detail);
            } else {
              setSelectedScene(null);
            }
          } else {
            setSelectedScene(null);
          }
        }
        setStatusMessage("Scene archived (anchors and revision history preserved)");
      } catch (err) {
        setErrorMessage(err instanceof Error ? err.message : "Failed to archive scene.");
      } finally {
        setBusy(false);
      }
    },
    [tree, selectedScene, requireCsrf],
  );

  const handleInspectArchivedScene = useCallback(
    async (sceneId: string) => {
      if (!tree) return;
      setErrorMessage(null);
      const projectId = tree.project.id;
      const executeInspect = async () => {
        setPendingSwitchAction(null);
        setBusy(true);
        try {
          const res = await fetch(
            `/api/v1/scenes/${encodeURIComponent(sceneId)}?projectId=${encodeURIComponent(projectId)}&includeArchived=1`,
            { method: "GET", cache: "no-store" },
          );
          if (!res.ok) throw new Error(await parseApiError(res));
          setInspectedArchivedScene((await res.json()) as SceneDetailDto);
        } catch (err) {
          setErrorMessage(err instanceof Error ? err.message : "Failed to load archived scene.");
        } finally {
          setBusy(false);
        }
      };

      const snap = editorBridgeRef.current?.getSnapshot();
      if (selectedScene && snap && snap.status !== "Saved") {
        const canSwitch = await flushBeforeSwitching(
          selectedScene.scene.id,
          "Inspect archived scene anyway (keep local draft)",
          executeInspect,
        );
        if (!canSwitch) return;
      }
      await executeInspect();
    },
    [tree, selectedScene, flushBeforeSwitching],
  );

  const allChapters = useMemo(() => {
    if (!tree) return [];
    return tree.books.flatMap((book) =>
      book.chapters.map((chapter) => ({
        id: chapter.id,
        label: `${book.title} / ${chapter.title}`,
      })),
    );
  }, [tree]);

  const handleUnarchiveScene = useCallback(
    async (sceneId: string, fallbackChapterId: string) => {
      if (!tree) return;
      setErrorMessage(null);
      const targetChapterId = unarchiveChapterTargets[sceneId] || fallbackChapterId;
      if (!targetChapterId) {
        setErrorMessage("Select an active destination chapter to restore this scene.");
        return;
      }
      const executeUnarchive = async () => {
        setPendingSwitchAction(null);
        setBusy(true);
        try {
          const token = requireCsrf();
          const res = await fetch(`/api/v1/scenes/${encodeURIComponent(sceneId)}/unarchive`, {
            method: "POST",
            headers: { "Content-Type": "application/json", "X-CSRF-Token": token },
            body: JSON.stringify({ projectId: tree.project.id, chapterId: targetChapterId }),
          });
          if (!res.ok) throw new Error(await parseApiError(res));
          const payload = (await res.json()) as UnarchiveSceneResult;
          latestContextEpochRef.current = payload.contextEpoch;
          setTree(payload.tree);
          setInspectedArchivedScene(null);

          const sceneRes = await fetch(
            `/api/v1/scenes/${encodeURIComponent(payload.scene.id)}?projectId=${encodeURIComponent(tree.project.id)}`,
            { method: "GET", cache: "no-store" },
          );
          if (sceneRes.ok) {
            const detail = (await sceneRes.json()) as SceneDetailDto;
            setSelectedScene(detail);
            editorBridgeRef.current?.openScene(detail);
          }
          setStatusMessage(`Restored "${payload.scene.title}" from archive`);
        } catch (err) {
          setErrorMessage(err instanceof Error ? err.message : "Failed to unarchive scene.");
        } finally {
          setBusy(false);
        }
      };

      const snap = editorBridgeRef.current?.getSnapshot();
      if (selectedScene && snap && snap.status !== "Saved") {
        const canSwitch = await flushBeforeSwitching(
          selectedScene.scene.id,
          "Restore archived scene anyway (keep local draft)",
          executeUnarchive,
        );
        if (!canSwitch) return;
      }
      await executeUnarchive();
    },
    [tree, unarchiveChapterTargets, requireCsrf, selectedScene, flushBeforeSwitching],
  );

  const handleCreateProject = useCallback(
    async (titleOverride?: string, genre = ""): Promise<boolean> => {
      const title = (titleOverride ?? newProjectTitle).trim();
      if (!title) return false;
      setErrorMessage(null);
      let createdOk = false;
      const executeCreate = async () => {
        setPendingSwitchAction(null);
        setBusy(true);
        try {
          const token = requireCsrf();
          const res = await fetch("/api/v1/projects", {
            method: "POST",
            headers: { "Content-Type": "application/json", "X-CSRF-Token": token },
            body: JSON.stringify({ title, genre }),
          });
          if (!res.ok) throw new Error(await parseApiError(res));
          const created = (await res.json()) as { project: ProjectDto; scene: { id: string } };
          setNewProjectTitle("");

          const projectsRes = await fetch("/api/v1/projects", { method: "GET", cache: "no-store" });
          if (projectsRes.ok) {
            const list = (await projectsRes.json()) as { projects: ProjectDto[] };
            setProjects(list.projects);
          }
          await refreshTreeAndScene(created.project.id, created.scene.id);
          layout.returnToWriting();
          setStatusMessage(`Created project "${created.project.title}"`);
          createdOk = true;
        } catch (err) {
          setErrorMessage(err instanceof Error ? err.message : "Failed to create project.");
        } finally {
          setBusy(false);
        }
      };
      const canSwitch = await flushBeforeSwitching(
        selectedScene?.scene.id,
        "Create and switch project anyway (keep local draft)",
        executeCreate,
      );
      if (!canSwitch) return false;
      await executeCreate();
      return createdOk;
    },
    [newProjectTitle, requireCsrf, refreshTreeAndScene, layout, flushBeforeSwitching, selectedScene?.scene.id],
  );

  const handleCreateBook = useCallback(
    async (titleOverride?: string): Promise<boolean> => {
      if (!tree) return false;
      const title = (titleOverride ?? newBookTitle).trim();
      if (!title) return false;
      setErrorMessage(null);
      setBusy(true);
      try {
        const token = requireCsrf();
        const res = await fetch("/api/v1/books", {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-CSRF-Token": token },
          body: JSON.stringify({ projectId: tree.project.id, title }),
        });
        if (!res.ok) throw new Error(await parseApiError(res));
        setNewBookTitle("");
        await refreshTreeOnly(tree.project.id);
        setStatusMessage(`Added book "${title}"`);
        return true;
      } catch (err) {
        setErrorMessage(err instanceof Error ? err.message : "Failed to add book.");
        return false;
      } finally {
        setBusy(false);
      }
    },
    [tree, newBookTitle, requireCsrf, refreshTreeOnly],
  );

  const handleCreateChapter = useCallback(
    async (bookId: string) => {
      if (!tree) return;
      const title = (chapterTitles[bookId] ?? "").trim();
      if (!title) return;
      setErrorMessage(null);
      setBusy(true);
      try {
        const token = requireCsrf();
        const res = await fetch("/api/v1/chapters", {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-CSRF-Token": token },
          body: JSON.stringify({ projectId: tree.project.id, bookId, title }),
        });
        if (!res.ok) throw new Error(await parseApiError(res));
        setChapterTitles((prev) => ({ ...prev, [bookId]: "" }));
        await refreshTreeOnly(tree.project.id);
        setStatusMessage(`Added chapter "${title}"`);
      } catch (err) {
        setErrorMessage(err instanceof Error ? err.message : "Failed to add chapter.");
      } finally {
        setBusy(false);
      }
    },
    [tree, chapterTitles, requireCsrf, refreshTreeOnly],
  );

  const handleCreateScene = useCallback(
    async (chapterId: string, titleOverride?: string) => {
      if (!tree) return;
      const title = (titleOverride ?? sceneTitles[chapterId] ?? "").trim();
      if (!title) return;
      setErrorMessage(null);
      const projectId = tree.project.id;
      const executeCreate = async () => {
        setPendingSwitchAction(null);
        setBusy(true);
        try {
          const token = requireCsrf();
          const res = await fetch("/api/v1/scenes", {
            method: "POST",
            headers: { "Content-Type": "application/json", "X-CSRF-Token": token },
            body: JSON.stringify({ projectId, chapterId, title }),
          });
          if (!res.ok) throw new Error(await parseApiError(res));
          const created = (await res.json()) as { scene: { id: string } };
          setSceneTitles((prev) => ({ ...prev, [chapterId]: "" }));
          await refreshTreeAndScene(projectId, created.scene.id);
          layout.returnToWriting();
          setStatusMessage(`Added scene "${title}"`);
        } catch (err) {
          setErrorMessage(err instanceof Error ? err.message : "Failed to add scene.");
        } finally {
          setBusy(false);
        }
      };
      const canSwitch = await flushBeforeSwitching(
        selectedScene?.scene.id,
        "Create and open new scene anyway (keep local draft)",
        executeCreate,
      );
      if (!canSwitch) return;
      await executeCreate();
    },
    [tree, sceneTitles, requireCsrf, refreshTreeAndScene, layout, flushBeforeSwitching, selectedScene?.scene.id],
  );

  const applyOrder = useCallback((nextTree: ProjectTreeDto) => {
    latestContextEpochRef.current = nextTree.contextEpoch;
    setTree(nextTree);
    setSelectedScene((prev) => {
      if (!prev) return prev;
      const updatedNode = nextTree.books
        .flatMap((b) => b.chapters.flatMap((c) => c.scenes))
        .find((s) => s.id === prev.scene.id);
      if (!updatedNode) return prev;
      return {
        ...prev,
        contextEpoch: nextTree.contextEpoch,
        scene: {
          ...prev.scene,
          bookId: updatedNode.bookId,
          chapterId: updatedNode.chapterId,
          orderIndex: updatedNode.orderIndex,
          seriesOrder: updatedNode.seriesOrder,
          povEntityId: updatedNode.povEntityId,
          status: updatedNode.status,
          colorTag: updatedNode.colorTag,
          worldEntryId: updatedNode.worldEntryId,
          worldExitId: updatedNode.worldExitId,
          worldEntryOrdinal: updatedNode.worldEntryOrdinal,
          worldEntryLabel: updatedNode.worldEntryLabel,
          worldExitOrdinal: updatedNode.worldExitOrdinal,
          worldExitLabel: updatedNode.worldExitLabel,
        },
      };
    });
  }, []);

  const submitReorder = useCallback(
    async (
      moves: Array<{ id: string; parentId: string; position: number }>,
      description: string,
      expectedEpoch = tree?.contextEpoch,
    ) => {
      if (!tree) return;
      setErrorMessage(null);
      setBusy(true);
      try {
        if (selectedScene && editorBridgeRef.current && !(await editorBridgeRef.current.flushScene(selectedScene.scene.id)).ok) {
          throw new Error("Resolve your draft save before reordering scenes.");
        }
        const token = requireCsrf();
        const res = await fetch(`/api/v1/projects/${encodeURIComponent(tree.project.id)}/reorder`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-CSRF-Token": token },
          body: JSON.stringify({ expectedContextEpoch: expectedEpoch, moves }),
        });
        if (!res.ok) {
          const error = await res.clone().json().catch(() => null);
          if (error?.error?.code === "CONTEXT_STALE") {
            const refreshed = await fetch(`/api/v1/projects/${encodeURIComponent(tree.project.id)}/tree`, {
              cache: "no-store",
            });
            if (refreshed.ok) {
              applyOrder((await refreshed.json()) as ProjectTreeDto);
              throw new Error("The manuscript changed. Review the updated order and try again.");
            }
            throw new Error("The manuscript changed. Reload the manuscript before trying again.");
          }
          throw new Error(await parseApiError(res));
        }
        const nextTree = (await res.json()) as ProjectTreeDto;
        applyOrder(nextTree);
        setStatusMessage(description);
      } catch (err) {
        setErrorMessage(err instanceof Error ? err.message : "Reorder failed.");
      } finally {
        setBusy(false);
      }
    },
    [tree, selectedScene, requireCsrf, applyOrder],
  );

  const orderActions = useCallback(
    (id: string, parentId: string, title: string, position: number, count: number): StudioAction[] => {
      const locked = busy || !csrfToken;
      return [
        {
          label: "Move up",
          disabled: locked || position === 0,
          run: () => void submitReorder([{ id, parentId, position: position - 1 }], `Moved "${title}" up`),
        },
        {
          label: "Move down",
          disabled: locked || position === count - 1,
          run: () => void submitReorder([{ id, parentId, position: position + 1 }], `Moved "${title}" down`),
        },
      ];
    },
    [busy, csrfToken, submitReorder],
  );

  const sceneActions = useCallback(
    (
      scene: SceneTreeNodeDto,
      position: number,
      count: number,
      autosaveSnapshot: AutosaveSnapshot,
      inEditor = false,
    ): StudioAction[] => {
      const active = selectedScene?.scene.id === scene.id;
      const locked = busy || !csrfToken;
      const saving = autosaveSnapshot.status === "Saving";
      const draftLocked =
        locked || saving || autosaveSnapshot.status === "Conflict" || Boolean(autosaveSnapshot.recoveryDraft);
      const actions: StudioAction[] = inEditor
        ? []
        : [{ label: "Open in Write", disabled: busy, run: () => void handleSelectScene(scene.id) }];
      if (active) {
        actions.push(
          {
            label: "Save now",
            disabled: draftLocked || autosaveSnapshot.status === "Saved",
            run: () => void editorBridgeRef.current?.flushScene(scene.id),
          },
          {
            label: "Create snapshot",
            disabled: draftLocked,
            run: () => void editorBridgeRef.current?.saveSnapshot(scene.id),
          },
        );
      }
      actions.push(
        {
          label: "Revision history",
          disabled: busy,
          run: () => {
            if (inEditor) openSceneHistory();
            else void handleSelectScene(scene.id, true);
          },
        },
        ...orderActions(scene.id, scene.chapterId, scene.title, position, count),
        {
          label: "Move to chapter…",
          disabled: locked || allChapters.length < 2,
          run: () => tree && setSceneAction({ kind: "move", scene, epoch: tree.contextEpoch }),
        },
        {
          label: "Archive scene…",
          disabled:
            locked || (active && Boolean(autosaveSnapshot.conflict || autosaveSnapshot.recoveryDraft)),
          danger: true,
          run: () => tree && setSceneAction({ kind: "archive", scene, epoch: tree.contextEpoch }),
        },
      );
      return actions;
    },
    [selectedScene?.scene.id, busy, csrfToken, handleSelectScene, openSceneHistory, orderActions, allChapters.length, tree],
  );

  const flushBeforeRestore = useCallback(async () => {
    setBusy(true);
    if (!selectedScene || !editorBridgeRef.current) return;
    const result = await editorBridgeRef.current.flushScene(selectedScene.scene.id);
    if (!result.ok) {
      throw new Error("Resolve the pending scene save before restoring. The local draft is still in the browser.");
    }
  }, [selectedScene]);

  const handleRestoreCommitted = useCallback(
    async (committed: CommitRestoreResult) => {
      setErrorMessage(null);
      setPendingSwitchAction(null);
      setShowArchiveDrawer(false);
      setInspectedArchivedScene(null);
      const projectsRes = await fetch("/api/v1/projects", { method: "GET", cache: "no-store" });
      if (projectsRes.ok) {
        const list = (await projectsRes.json()) as { projects: ProjectDto[] };
        setProjects(list.projects);
        const nextProjectId = list.projects[0]?.id ?? null;
        if (nextProjectId) {
          await refreshTreeAndScene(nextProjectId, null);
        } else {
          setTree(null);
          setSelectedScene(null);
          setEntities([]);
        }
      }
      setStatusMessage(`Database restored (pre-restore backup: ${committed.preRestoreBackup.backupId})`);
    },
    [refreshTreeAndScene],
  );

  const attachedEntityIds = useMemo(
    () => new Set((selectedScene?.attachments ?? []).map((attachment) => attachment.entityId)),
    [selectedScene?.attachments],
  );

  const unattachedEntities = useMemo(
    () => entities.filter((entity) => !attachedEntityIds.has(entity.id)),
    [entities, attachedEntityIds],
  );

  const activeSiblings = useMemo(
    () =>
      tree?.books
        .find((book) => book.id === selectedScene?.scene.bookId)
        ?.chapters.find((chapter) => chapter.id === selectedScene?.scene.chapterId)?.scenes ?? [],
    [tree, selectedScene?.scene.bookId, selectedScene?.scene.chapterId],
  );

  const activeIndex = activeSiblings.findIndex((scene) => scene.id === selectedScene?.scene.id);
  const activeTreeScene = activeSiblings[activeIndex];

  const selectedBreadcrumbs = useMemo(() => {
    if (!tree || !selectedScene) return null;
    const book = tree.books.find((b) => b.id === selectedScene.scene.bookId);
    const chapter = book?.chapters.find((c) => c.id === selectedScene.scene.chapterId);
    return book && chapter ? `${book.title} / ${chapter.title}` : null;
  }, [tree, selectedScene]);

  const value = useMemo<ManuscriptContextValue>(
    () => ({
      projects,
      setProjects,
      tree,
      setTree,
      entities,
      worldTimePoints,
      selectedScene,
      setSelectedScene,
      inspectedArchivedScene,
      setInspectedArchivedScene,
      csrfToken,
      csrfTokenRef,
      sessionError,
      recoveryNotice,
      setRecoveryNotice,
      statusMessage,
      setStatusMessage,
      errorMessage,
      setErrorMessage,
      busy,
      setBusy,
      showArchiveDrawer,
      setShowArchiveDrawer,
      unarchiveChapterTargets,
      setUnarchiveChapterTargets,
      pendingSwitchAction,
      setPendingSwitchAction,
      newProjectTitle,
      setNewProjectTitle,
      newBookTitle,
      setNewBookTitle,
      chapterTitles,
      setChapterTitles,
      sceneTitles,
      setSceneTitles,
      sceneAction,
      setSceneAction,
      continuitySummary,
      latestContextEpochRef,
      allChapters,
      attachedEntityIds,
      unattachedEntities,
      activeSiblings,
      activeIndex,
      activeTreeScene,
      selectedBreadcrumbs,
      registerEditorBridge,
      requireCsrf,
      syncBibleContextEpoch,
      syncCanonCommit,
      refreshTreeAndScene,
      handleCreateEntity,
      handleUpdateEntity,
      handleRemoveEntity,
      handleAttachEntityToScene,
      handleDetachEntityFromScene,
      handleCreateWorldPoint,
      handleUpdateWorldPoint,
      handleDeleteWorldPoint,
      handleUpdateSceneMetadata,
      handleSelectProject,
      handleSelectScene,
      handleArchiveScene,
      handleInspectArchivedScene,
      handleUnarchiveScene,
      handleCreateProject,
      handleCreateBook,
      handleCreateChapter,
      handleCreateScene,
      applyOrder,
      submitReorder,
      orderActions,
      sceneActions,
      openSceneHistory,
      handleRestoreCommitted,
      flushBeforeRestore,
      selectedCodexEntityId,
      storySection,
      setStorySection,
      setSelectedCodexEntityId,
      openEntityInCodex,
      handleAddAlias,
      handleRemoveAlias,
      handleUpsertAttribute,
      handleRemoveAttribute,
    }),
    [
      storySection,
      projects,
      tree,
      entities,
      worldTimePoints,
      selectedScene,
      inspectedArchivedScene,
      csrfToken,
      sessionError,
      recoveryNotice,
      statusMessage,
      errorMessage,
      busy,
      showArchiveDrawer,
      unarchiveChapterTargets,
      pendingSwitchAction,
      newProjectTitle,
      newBookTitle,
      chapterTitles,
      sceneTitles,
      sceneAction,
      continuitySummary,
      allChapters,
      attachedEntityIds,
      unattachedEntities,
      activeSiblings,
      activeIndex,
      activeTreeScene,
      selectedBreadcrumbs,
      registerEditorBridge,
      requireCsrf,
      syncBibleContextEpoch,
      syncCanonCommit,
      refreshTreeAndScene,
      handleCreateEntity,
      handleUpdateEntity,
      handleRemoveEntity,
      handleAttachEntityToScene,
      handleDetachEntityFromScene,
      handleCreateWorldPoint,
      handleUpdateWorldPoint,
      handleDeleteWorldPoint,
      handleUpdateSceneMetadata,
      handleSelectProject,
      handleSelectScene,
      handleArchiveScene,
      handleInspectArchivedScene,
      handleUnarchiveScene,
      handleCreateProject,
      handleCreateBook,
      handleCreateChapter,
      handleCreateScene,
      applyOrder,
      submitReorder,
      orderActions,
      sceneActions,
      openSceneHistory,
      handleRestoreCommitted,
      flushBeforeRestore,
      selectedCodexEntityId,
      openEntityInCodex,
      handleAddAlias,
      handleRemoveAlias,
      handleUpsertAttribute,
      handleRemoveAttribute,
    ],
  );

  const codexHostValue = useMemo<CodexHostValue>(
    () => ({
      tree,
      entities,
      worldTimePoints,
      selectedSceneWorldPointId: selectedScene?.scene.worldEntryId ?? null,
      csrfToken,
      selectedCodexEntityId,
      onSelectCodexEntity: setSelectedCodexEntityId,
      onAddAlias: handleAddAlias,
      onRemoveAlias: handleRemoveAlias,
      onUpsertAttribute: handleUpsertAttribute,
      onRemoveAttribute: handleRemoveAttribute,
      onJumpToScene: (scId) => void handleSelectScene(scId),
      onCanonChanged: (nextEpoch) => syncBibleContextEpoch(nextEpoch),
    }),
    [
      tree,
      entities,
      worldTimePoints,
      selectedScene?.scene.worldEntryId,
      csrfToken,
      selectedCodexEntityId,
      handleAddAlias,
      handleRemoveAlias,
      handleUpsertAttribute,
      handleRemoveAttribute,
      handleSelectScene,
      syncBibleContextEpoch,
    ],
  );

  return (
    <ManuscriptContext.Provider value={value}>
      <CodexHostContext.Provider value={codexHostValue}>{children}</CodexHostContext.Provider>
    </ManuscriptContext.Provider>
  );
}

export function useManuscript(): ManuscriptContextValue {
  const ctx = useContext(ManuscriptContext);
  if (!ctx) {
    throw new Error("useManuscript must be used inside ManuscriptProvider.");
  }
  return ctx;
}
