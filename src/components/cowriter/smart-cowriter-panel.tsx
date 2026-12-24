"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AutomatedProvider, ProviderCapabilities } from "../../ai/provider.ts";
import type { createClipboardService } from "../../services/clipboard-service.ts";
import type { PromptTemplateDto } from "../../services/prompt-template-service.ts";
import { resolveFallbackInsertRange } from "../editor/prose-diff-applier.ts";
import { useEditorSession } from "../workspace/editor-session.tsx";
import { useWorkspaceLayout } from "../workspace/layout-store.tsx";
import { useManuscript } from "../workspace/manuscript-store.tsx";
import {
  ContextShieldPanel,
  type CompiledContextBundle,
  type CowriterMode,
} from "./context-shield-panel.tsx";
import { DiffReviewDialog } from "./diff-review-dialog.tsx";

type ClipboardService = ReturnType<typeof createClipboardService>;
type SuggestionRequestRow = ReturnType<ClipboardService["list"]>[number];
type PrepareClipboardResult = ReturnType<ClipboardService["prepare"]>;
type ImportClipboardResult = ReturnType<ClipboardService["importResponse"]>;

type CowriterProvider = "clipboard" | AutomatedProvider;
type CowriterTask = "draft" | "revise" | "brainstorm";

interface ActiveComparison {
  requestId: string;
  automated: boolean;
  currentText: string;
  suggestedText: string;
  from: number;
  to: number;
  canApply: boolean;
  canReplaceSelection: boolean;
  staleWarning: string | null;
}

interface ActiveCritiqueOutput {
  requestId: string;
  automated: boolean;
  title: string;
  text: string;
  targetOutput: "critique_drawer" | "snippet";
  staleWarning: string | null;
}

function defaultModeForScene(povEntityId: string | null | undefined): CowriterMode {
  return povEntityId ? "strict_pov" : "reader_safe";
}

export function SmartCowriterPanel() {
  const layout = useWorkspaceLayout();
  const manuscript = useManuscript();
  const editorSession = useEditorSession();

  const { selectedScene, entities, csrfToken, latestContextEpochRef } = manuscript;
  const {
    editorSelection,
    selectionHandoff,
    beatHandoff,
    autosaveSnapshot,
    handleApplySuggestion,
  } = editorSession;

  const scene = selectedScene;
  const sceneId = scene?.scene.id ?? null;
  const projectId = scene?.scene.projectId ?? null;
  const revisionId = scene?.currentRevision.id ?? null;

  const [provider, setProvider] = useState<CowriterProvider>("clipboard");
  const [task, setTask] = useState<CowriterTask>("draft");
  const [mode, setMode] = useState<CowriterMode>(() =>
    defaultModeForScene(scene?.scene.povEntityId),
  );
  const [boundary, setBoundary] = useState<"entry" | "exit">("entry");
  const [povEntityId, setPovEntityId] = useState<string>(scene?.scene.povEntityId ?? "");
  const [includeSelectedProse, setIncludeSelectedProse] = useState(false);
  const [instruction, setInstruction] = useState("");
  const [modelId, setModelId] = useState("");
  const [capabilities, setCapabilities] = useState<Record<string, ProviderCapabilities | null>>({});
  const [checkingProvider, setCheckingProvider] = useState(false);

  const [excludedVersionIds, setExcludedVersionIds] = useState<string[]>([]);
  const [excludedPassageIds, setExcludedPassageIds] = useState<string[]>([]);

  const [compiledBundle, setCompiledBundle] = useState<CompiledContextBundle | null>(null);
  const [compiledSignature, setCompiledSignature] = useState<string | null>(null);
  const [preparedClipboard, setPreparedClipboard] = useState<PrepareClipboardResult | null>(null);
  const [requests, setRequests] = useState<SuggestionRequestRow[]>([]);
  const [selectedRequestId, setSelectedRequestId] = useState<string>("");
  const [pastedResponse, setPastedResponse] = useState("");
  const [comparison, setComparison] = useState<ActiveComparison | null>(null);
  const [critiqueOutput, setCritiqueOutput] = useState<ActiveCritiqueOutput | null>(null);

  const [working, setWorking] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [outOfDateNotice, setOutOfDateNotice] = useState(false);
  const [activeBeatBadge, setActiveBeatBadge] = useState<string | null>(null);
  const [promptTemplates, setPromptTemplates] = useState<PromptTemplateDto[]>([]);
  const [selectedTemplateId, setSelectedTemplateId] = useState<string>("");

  const lastSceneIdRef = useRef<string | null>(null);
  const lastSelectionHandoffRef = useRef<number | null>(null);
  const lastBeatHandoffRef = useRef<number | null>(null);
  const capturedRangeRef = useRef<{ from: number; to: number; text: string; withinTextblock: boolean } | null>(null);

  const activeWorldPointId = scene
    ? boundary === "entry"
      ? scene.scene.worldEntryId
      : scene.scene.worldExitId
    : null;

  const selectedTemplate = useMemo(
    () => promptTemplates.find((t) => t.id === selectedTemplateId) ?? null,
    [promptTemplates, selectedTemplateId],
  );

  const fallbackInsertRange = useMemo(
    () => resolveFallbackInsertRange(scene?.currentRevision.document),
    [scene?.currentRevision.document],
  );

  const validEditorRange = useMemo(() => {
    if (!editorSelection || !sceneId || editorSelection.sceneId !== sceneId) return null;
    return editorSelection;
  }, [editorSelection, sceneId]);

  const currentSignature = useMemo(
    () =>
      JSON.stringify({
        sceneId,
        revisionId,
        epoch: scene?.contextEpoch ?? 0,
        provider,
        modelId,
        task,
        mode,
        boundary,
        povEntityId,
        includeSelectedProse,
        selectedText: includeSelectedProse ? (validEditorRange?.text ?? "") : "",
        instruction,
        templateSystemPrompt: selectedTemplate?.systemPrompt ?? "",
        excludedVersionIds,
        excludedPassageIds,
      }),
    [
      sceneId,
      revisionId,
      scene?.contextEpoch,
      provider,
      modelId,
      task,
      mode,
      boundary,
      povEntityId,
      includeSelectedProse,
      validEditorRange?.text,
      instruction,
      selectedTemplate?.systemPrompt,
      excludedVersionIds,
      excludedPassageIds,
    ],
  );

  // Reset per-scene transient inputs when changing scenes.
  useEffect(() => {
    if (lastSceneIdRef.current === sceneId) return;
    lastSceneIdRef.current = sceneId;
    setProvider("clipboard");
    setMode(defaultModeForScene(scene?.scene.povEntityId));
    setBoundary("entry");
    setPovEntityId(scene?.scene.povEntityId ?? "");
    setIncludeSelectedProse(false);
    setInstruction("");
    setSelectedTemplateId("");
    setExcludedVersionIds([]);
    setExcludedPassageIds([]);
    setCompiledBundle(null);
    setCompiledSignature(null);
    setPreparedClipboard(null);
    setPastedResponse("");
    setComparison(null);
    setCritiqueOutput(null);
    setOutOfDateNotice(false);
    setStatusMessage(null);
    setErrorMessage(null);
    setActiveBeatBadge(null);
  }, [sceneId, scene?.scene.povEntityId]);

  // Preload from BubbleMenu "Revise selection".
  useEffect(() => {
    if (!selectionHandoff || selectionHandoff.sceneId !== sceneId) return;
    if (lastSelectionHandoffRef.current === selectionHandoff.version) return;
    lastSelectionHandoffRef.current = selectionHandoff.version;
    setTask("revise");
    setIncludeSelectedProse(true);
    setActiveBeatBadge(null);
  }, [selectionHandoff, sceneId]);

  // Preload from Scene Beat card "Draft Beat".
  useEffect(() => {
    if (!beatHandoff || beatHandoff.sceneId !== sceneId) return;
    if (lastBeatHandoffRef.current === beatHandoff.version) return;
    lastBeatHandoffRef.current = beatHandoff.version;
    setTask("draft");
    setIncludeSelectedProse(false);
    setInstruction(
      beatHandoff.summary
        ? `Draft prose fulfilling this scene beat:\n${beatHandoff.summary}`
        : "",
    );
    setMode(scene?.scene.povEntityId ? "strict_pov" : "reader_safe");
    setActiveBeatBadge(beatHandoff.summary);
  }, [beatHandoff, sceneId, scene?.scene.povEntityId]);

  // Detect preview staleness cleanly when inputs or scene state drift.
  useEffect(() => {
    if (!compiledSignature) return;
    if (compiledSignature !== currentSignature) {
      setOutOfDateNotice(true);
      setCompiledBundle(null);
      setCompiledSignature(null);
      setPreparedClipboard(null);
    }
  }, [compiledSignature, currentSignature]);

  const loadRequests = useCallback(async () => {
    if (!projectId || !sceneId || !csrfToken) {
      setRequests([]);
      return;
    }
    const url =
      provider === "clipboard"
        ? `/api/v1/clipboard/requests?projectId=${encodeURIComponent(projectId)}&sceneId=${encodeURIComponent(sceneId)}`
        : `/api/v1/generation?projectId=${encodeURIComponent(projectId)}&sceneId=${encodeURIComponent(sceneId)}`;
    const res = await fetch(url, {
      cache: "no-store",
      headers: { "X-CSRF-Token": csrfToken },
    });
    if (!res.ok) return;
    const list = (await res.json()) as SuggestionRequestRow[];
    setRequests(list);
    setSelectedRequestId((prev) =>
      prev && list.some((r) => r.id === prev) ? prev : (list[0]?.id ?? ""),
    );
  }, [projectId, sceneId, provider, csrfToken]);

  useEffect(() => {
    void loadRequests();
  }, [loadRequests]);

  useEffect(() => {
    if (!projectId || !csrfToken) {
      setPromptTemplates([]);
      return;
    }
    fetch(`/api/v1/projects/${encodeURIComponent(projectId)}/prompt-templates`, {
      cache: "no-store",
      headers: { "X-CSRF-Token": csrfToken },
    })
      .then((res) => (res.ok ? res.json() : []))
      .then((list: PromptTemplateDto[]) => {
        if (Array.isArray(list)) setPromptTemplates(list);
      })
      .catch(() => {});
  }, [projectId, csrfToken]);

  // Poll active local AI generation run until settled.
  const hasRunning = requests.some((r) => r.status === "running");
  useEffect(() => {
    if (!hasRunning || provider === "clipboard") return;
    const timer = window.setInterval(() => {
      void loadRequests();
    }, 300);
    return () => window.clearInterval(timer);
  }, [hasRunning, provider, loadRequests]);

  const activeCapabilities = provider === "clipboard" ? null : capabilities[provider] ?? null;
  const activeRun =
    requests.find((r) => r.id === selectedRequestId) ?? requests[0] ?? null;
  const runningRequest = requests.find((r) => r.status === "running") ?? null;

  async function handleCheckProvider() {
    if (provider === "clipboard" || !csrfToken) return;
    setCheckingProvider(true);
    setErrorMessage(null);
    try {
      const res = await fetch("/api/v1/generation", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-CSRF-Token": csrfToken },
        body: JSON.stringify({ action: "probe", providerId: provider }),
      });
      const body = await res.json();
      if (!res.ok) {
        throw new Error(body.error?.message ?? "Provider unavailable.");
      }
      const caps = body as ProviderCapabilities;
      setCapabilities((prev) => ({ ...prev, [provider]: caps }));
      if (caps.models.length > 0) {
        setModelId((prev) =>
          caps.models.some((m) => m.id === prev) ? prev : caps.models[0].id,
        );
      }
      setStatusMessage(
        `${provider === "ollama" ? "Ollama" : provider === "codex-cli" ? "Codex CLI" : "OpenAI-Compatible"} ready (${caps.version}).`,
      );
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "Could not probe provider.");
    } finally {
      setCheckingProvider(false);
    }
  }

  async function compileBundle(): Promise<CompiledContextBundle | null> {
    if (!scene || !projectId || !sceneId || !revisionId || !csrfToken) return null;
    if (!activeWorldPointId) {
      setErrorMessage("Open Scene details in Write to set the time for this boundary.");
      return null;
    }
    if (autosaveSnapshot.status !== "Saved" || autosaveSnapshot.recoveryDraft) {
      setErrorMessage("Save or resolve the current draft before preparing context.");
      return null;
    }

    const selectionText =
      includeSelectedProse && validEditorRange?.text ? validEditorRange.text : undefined;
    capturedRangeRef.current =
      validEditorRange && validEditorRange.withinTextblock
        ? {
            from: validEditorRange.from,
            to: validEditorRange.to,
            text: validEditorRange.text,
            withinTextblock: validEditorRange.withinTextblock,
          }
        : fallbackInsertRange;

    const systemGuidance = selectedTemplate?.systemPrompt.trim();
    const userText = instruction.trim();
    const combinedInstruction = systemGuidance
      ? userText
        ? `${systemGuidance}\n\n${userText}`
        : systemGuidance
      : instruction;

    const res = await fetch("/api/v1/context/compile", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-CSRF-Token": csrfToken },
      body: JSON.stringify({
        projectId,
        sceneId,
        sourceRevisionId: revisionId,
        expectedContextEpoch: latestContextEpochRef.current || scene.contextEpoch,
        mode,
        boundary,
        task,
        ...(povEntityId ? { povEntityId } : {}),
        userInstruction: combinedInstruction,
        selectedProse: selectionText,
        providerId: provider,
        ...(provider !== "clipboard" && modelId ? { modelId } : {}),
        ...(excludedVersionIds.length > 0 ? { excludedVersionIds } : {}),
        ...(excludedPassageIds.length > 0 ? { excludedPassageIds } : {}),
      }),
    });
    const body = await res.json();
    if (!res.ok) {
      throw new Error(body.error?.message ?? "Could not compile scene context.");
    }
    const compiled = body as CompiledContextBundle;
    setCompiledBundle(compiled);
    setCompiledSignature(currentSignature);
    setOutOfDateNotice(false);
    return compiled;
  }

  async function handlePrepareClipboard() {
    if (!csrfToken) return;
    setWorking(true);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const compiled = await compileBundle();
      if (!compiled) return;
      const res = await fetch("/api/v1/clipboard/requests", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-CSRF-Token": csrfToken },
        body: JSON.stringify({ contextId: compiled.contextId }),
      });
      const body = await res.json();
      if (!res.ok) {
        throw new Error(body.error?.message ?? "Could not create clipboard request.");
      }
      const prepared = body as PrepareClipboardResult;
      await loadRequests();
      setPreparedClipboard(prepared);
      if (prepared.requestId) {
        setSelectedRequestId(prepared.requestId);
      }
      setStatusMessage("Prepared clipboard request from verified timeline context.");
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "Could not prepare request.");
    } finally {
      setWorking(false);
    }
  }

  async function handlePreviewGeneration() {
    setWorking(true);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const compiled = await compileBundle();
      if (compiled) {
        setStatusMessage("Context preview compiled and ready for generation.");
      }
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "Could not preview generation.");
    } finally {
      setWorking(false);
    }
  }

  async function handleStartGeneration() {
    if (!csrfToken || !compiledBundle) return;
    setWorking(true);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const res = await fetch("/api/v1/generation", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-CSRF-Token": csrfToken },
        body: JSON.stringify({ action: "start", contextId: compiledBundle.contextId }),
      });
      const body = await res.json();
      if (!res.ok) {
        throw new Error(body.error?.message ?? "Could not start generation.");
      }
      setCompiledBundle(null);
      setCompiledSignature(null);
      await loadRequests();
      setSelectedRequestId(body.requestId);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "Could not start generation.");
    } finally {
      setWorking(false);
    }
  }

  async function handleCancelGeneration(requestId: string) {
    if (!csrfToken) return;
    setWorking(true);
    setErrorMessage(null);
    try {
      const res = await fetch("/api/v1/generation", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-CSRF-Token": csrfToken },
        body: JSON.stringify({ action: "cancel", requestId }),
      });
      const body = await res.json();
      if (!res.ok) {
        throw new Error(body.error?.message ?? "Could not cancel generation.");
      }
      setStatusMessage("Generation cancelled.");
      await loadRequests();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "Could not cancel generation.");
    } finally {
      setWorking(false);
    }
  }

  function openComparisonForRow(row: SuggestionRequestRow, automated: boolean, checkStaleReason?: string | null) {
    const liveRange = validEditorRange;
    const savedRange = capturedRangeRef.current;
    const activeRange =
      liveRange && liveRange.withinTextblock && (liveRange.text.length > 0 || !savedRange?.text)
        ? liveRange
        : savedRange && savedRange.withinTextblock
          ? savedRange
          : fallbackInsertRange;
    const staleByScene =
      Boolean(checkStaleReason) ||
      row.status === "stale" ||
      row.sourceRevisionId !== revisionId ||
      row.contextEpoch !== (latestContextEpochRef.current || scene?.contextEpoch);

    setCritiqueOutput(null);
    setComparison({
      requestId: row.id,
      automated,
      currentText: activeRange.text,
      suggestedText: row.responseText ?? "",
      from: activeRange.from,
      to: activeRange.to,
      canApply: !staleByScene && row.status === "completed" && autosaveSnapshot.status === "Saved",
      canReplaceSelection:
        activeRange.from < activeRange.to &&
        activeRange.withinTextblock &&
        activeRange.text.length > 0,
      staleWarning: staleByScene
        ? checkStaleReason ??
          "The scene or context changed after this suggestion was created. You can inspect it or discard it."
        : null,
    });
  }

  function openCritiqueForRow(
    row: SuggestionRequestRow,
    automated: boolean,
    targetOutput: "critique_drawer" | "snippet",
    checkStaleReason?: string | null,
  ) {
    const staleByScene =
      Boolean(checkStaleReason) ||
      row.status === "stale" ||
      row.sourceRevisionId !== revisionId ||
      row.contextEpoch !== (latestContextEpochRef.current || scene?.contextEpoch);
    setComparison(null);
    setCritiqueOutput({
      requestId: row.id,
      automated,
      title: selectedTemplate?.name ?? (targetOutput === "snippet" ? "AI Snippet" : "Critique Output"),
      text: row.responseText ?? "",
      targetOutput,
      staleWarning: staleByScene
        ? checkStaleReason ??
          "The scene or context changed after this suggestion was created. You can inspect, save to Scratchpad, or discard it."
        : null,
    });
  }

  async function handleSaveResponseToScratchpad(
    text: string,
    titlePrefix?: string,
  ) {
    if (!projectId || !csrfToken || !text.trim()) return;
    setWorking(true);
    setErrorMessage(null);
    try {
      const sceneTitle = scene?.scene.title ?? "Scene";
      const rawTitle = titlePrefix ? `${titlePrefix} — ${sceneTitle}` : `Co-writer — ${sceneTitle}`;
      const title = rawTitle.slice(0, 200);
      const res = await fetch(`/api/v1/projects/${encodeURIComponent(projectId)}/snippets`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-CSRF-Token": csrfToken },
        body: JSON.stringify({
          title,
          contentMd: text,
          category: "idea",
          source: "smart-cowriter",
        }),
      });
      const body = await res.json();
      if (!res.ok) {
        throw new Error(body.error?.message ?? "Could not save suggestion to Scratchpad.");
      }
      setStatusMessage("Saved suggestion to Scratchpad.");
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "Could not save suggestion to Scratchpad.");
    } finally {
      setWorking(false);
    }
  }

  async function handleSaveClipboardResponse() {
    if (!csrfToken || !selectedRequestId) return;
    setWorking(true);
    setErrorMessage(null);
    try {
      const res = await fetch(
        `/api/v1/clipboard/requests/${encodeURIComponent(selectedRequestId)}/response`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-CSRF-Token": csrfToken },
          body: JSON.stringify({ responseText: pastedResponse }),
        },
      );
      const body = await res.json();
      if (!res.ok) {
        throw new Error(body.error?.message ?? "Could not save pasted response.");
      }

      const savedRow = body as ImportClipboardResult;
      await loadRequests();
      const row = {
        id: savedRow.id ?? selectedRequestId,
        status: savedRow.status ?? (savedRow.stale ? "stale" : "completed"),
        sourceRevisionId: savedRow.sourceRevisionId ?? revisionId ?? "",
        contextEpoch: savedRow.contextEpoch ?? scene?.contextEpoch ?? 0,
        responseText: savedRow.responseText ?? pastedResponse,
      } as SuggestionRequestRow;
      const staleReason =
        savedRow.stale || savedRow.status === "stale"
          ? "The scene or context changed after this suggestion was created. You can inspect it or discard it."
          : null;
      if (
        selectedTemplate?.targetOutput === "critique_drawer" ||
        selectedTemplate?.targetOutput === "snippet"
      ) {
        openCritiqueForRow(row, false, selectedTemplate.targetOutput, staleReason);
      } else {
        openComparisonForRow(row, false, staleReason);
      }
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "Could not save response.");
    } finally {
      setWorking(false);
    }
  }

  async function handleApplyFromComparison(
    action: "insert" | "replace",
    acceptedHunkIds?: string[],
  ) {
    if (!comparison) return;
    setWorking(true);
    setErrorMessage(null);
    try {
      await handleApplySuggestion(
        comparison.requestId,
        action,
        comparison.from,
        comparison.to,
        comparison.automated,
        acceptedHunkIds,
      );
      setComparison(null);
      setPastedResponse("");
      setStatusMessage("Suggestion applied as a new revision.");
      await loadRequests();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "Could not apply suggestion.");
    } finally {
      setWorking(false);
    }
  }

  async function handleDiscardComparison() {
    if (!comparison || !csrfToken) {
      setComparison(null);
      return;
    }
    setWorking(true);
    setErrorMessage(null);
    try {
      const res = comparison.automated
        ? await fetch("/api/v1/generation", {
            method: "POST",
            headers: { "Content-Type": "application/json", "X-CSRF-Token": csrfToken },
            body: JSON.stringify({ action: "discard", requestId: comparison.requestId }),
          })
        : await fetch(
            `/api/v1/clipboard/requests/${encodeURIComponent(comparison.requestId)}/discard`,
            {
              method: "POST",
              headers: { "X-CSRF-Token": csrfToken },
            },
          );
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        throw new Error(body?.error?.message ?? "Could not discard suggestion.");
      }
      setComparison(null);
      setStatusMessage("Request discarded.");
      await loadRequests();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "Could not discard suggestion.");
    } finally {
      setWorking(false);
    }
  }

  const promptPreviewText = preparedClipboard?.requestText ?? "";

  const entitiesForViewpoint = entities.filter((item) => !item.archived);

  if (!scene) {
    return (
      <section aria-label="Co-writer" className="space-y-3 text-xs text-[var(--ink-muted)]">
        Select a scene to draft or revise with Co-writer.
      </section>
    );
  }

  return (
    <section
      aria-label="Co-writer"
      data-testid="smart-cowriter-panel"
      className="space-y-3.5 text-xs"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold text-[var(--ink-primary)]">Smart Co-writer</h3>
          <p className="text-[11px] text-[var(--ink-muted)]">
            Timeline-safe prose drafting and multi-block diff review
          </p>
        </div>
        <button
          type="button"
          onClick={() => layout.setIntegrationsOpen(true)}
          className="studio-secondary min-h-7 px-2 py-1 text-[11px]"
        >
          Manage integrations
        </button>
      </div>

      {activeBeatBadge && (
        <div
          data-testid="cowriter-beat-handoff-banner"
          className="flex items-center justify-between gap-2 rounded border border-[var(--accent-primary)] bg-[var(--accent-soft)] px-2.5 py-1.5 text-[11px] text-[var(--accent-ink)]"
        >
          <span className="truncate">Drafting from Beat: {activeBeatBadge}</span>
          <button
            type="button"
            onClick={() => setActiveBeatBadge(null)}
            className="text-[10px] underline"
          >
            Dismiss
          </button>
        </div>
      )}

      {errorMessage && (
        <p role="alert" className="studio-alert">
          {errorMessage}
        </p>
      )}
      {statusMessage && (
        <p role="status" className="text-xs font-medium text-[var(--status-ok-ink)]">
          {statusMessage}
        </p>
      )}
      {outOfDateNotice && (
        <p role="status" className="studio-banner studio-banner--warn">
          Request preview is out of date. Compile again after your changes.
        </p>
      )}

      {/* Provider, Task, Boundary & Viewpoint */}
      <div className="grid gap-2 sm:grid-cols-2">
        <label className="flex flex-col gap-1 font-medium text-[var(--ink-secondary)]">
          <span>Provider</span>
          <select
            aria-label="Provider"
            value={provider}
            onChange={(e) => {
              setProvider(e.target.value as CowriterProvider);
              setCompiledBundle(null);
              setPreparedClipboard(null);
              setErrorMessage(null);
            }}
            className="studio-tool-select"
          >
            <option value="clipboard">Clipboard (Manual Export / Import)</option>
            <option value="ollama">Ollama (Local)</option>
            <option value="codex-cli">Codex CLI (Local)</option>
            <option value="openai-compatible">OpenAI-Compatible (BYOK)</option>
          </select>
        </label>

        <label className="flex flex-col gap-1 font-medium text-[var(--ink-secondary)]">
          <span>Task</span>
          <select
            aria-label="Task"
            value={task}
            onChange={(e) => setTask(e.target.value as CowriterTask)}
            className="studio-tool-select"
          >
            <option value="draft">Draft</option>
            <option value="revise">Rewrite selection</option>
            <option value="brainstorm">Brainstorm</option>
          </select>
        </label>

        <label className="flex flex-col gap-1 font-medium text-[var(--ink-secondary)]">
          <span>Boundary</span>
          <select
            aria-label="Boundary"
            value={boundary}
            onChange={(e) => setBoundary(e.target.value as "entry" | "exit")}
            className="studio-tool-select"
          >
            <option value="entry">Entry (Before scene)</option>
            <option value="exit">Exit (After scene)</option>
          </select>
        </label>

        <label className="flex flex-col gap-1 font-medium text-[var(--ink-secondary)]">
          <span>Clipboard viewpoint</span>
          <select
            aria-label="Clipboard viewpoint"
            value={povEntityId}
            onChange={(e) => setPovEntityId(e.target.value)}
            className="studio-tool-select"
          >
            <option value="">Reader-level / None</option>
            {entitiesForViewpoint.map((ent) => (
              <option key={ent.id} value={ent.id}>
                {ent.authorLabel} ({ent.kind})
              </option>
            ))}
          </select>
        </label>
      </div>

      {/* Local Model Selector for Ollama / Codex CLI */}
      {provider !== "clipboard" && (
        <div className="flex flex-wrap items-end gap-2 rounded border border-[var(--border-subtle)] bg-[var(--surface-subtle)] p-2">
          <label className="flex min-w-0 flex-1 flex-col gap-1 font-medium text-[var(--ink-secondary)]">
            <span>Model</span>
            <select
              aria-label="Model"
              value={modelId}
              onChange={(e) => setModelId(e.target.value)}
              className="studio-tool-select"
            >
              {!(activeCapabilities?.models.length ?? 0) && (
                <option value="">Check provider to load models</option>
              )}
              {(activeCapabilities?.models ?? []).map((m) => (
                <option key={m.id} value={m.id}>
                  {m.id}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            disabled={checkingProvider || working}
            onClick={() => void handleCheckProvider()}
            className="studio-secondary min-h-7 px-2.5 py-1 text-xs"
          >
            {checkingProvider ? "Checking..." : "Check provider"}
          </button>
        </div>
      )}

      {/* Mode Pills, Token Meter, Context Chips, Spoiler Shield */}
      <ContextShieldPanel
        projectId={projectId}
        scene={scene}
        entities={entities}
        csrfToken={csrfToken}
        mode={mode}
        onModeChange={setMode}
        boundary={boundary}
        povEntityId={povEntityId}
        compiledBundle={compiledBundle}
        excludedVersionIds={excludedVersionIds}
        excludedPassageIds={excludedPassageIds}
        onExcludeVersions={(versionIds) =>
          setExcludedVersionIds((prev) => Array.from(new Set([...prev, ...versionIds])))
        }
        onExcludePassage={(passageId) =>
          setExcludedPassageIds((prev) =>
            prev.includes(passageId) ? prev : [...prev, passageId],
          )
        }
        onClearExclusions={() => {
          setExcludedVersionIds([]);
          setExcludedPassageIds([]);
        }}
        draftEstimateChars={
          (selectedTemplate?.systemPrompt.length ?? 0) +
          instruction.length +
          (includeSelectedProse ? (validEditorRange?.text.length ?? 0) : 0)
        }
      />

      {/* Prompt Library Template Selector */}
      {promptTemplates.length > 0 && (
        <div className="space-y-1.5">
          <label className="flex flex-col gap-1 font-medium text-[var(--ink-secondary)]">
            <span>Prompt template</span>
            <select
              aria-label="Prompt template"
              value={selectedTemplateId}
              onChange={(e) => {
                const id = e.target.value;
                setSelectedTemplateId(id);
                const tpl = promptTemplates.find((t) => t.id === id);
                if (tpl) {
                  setMode(tpl.defaultMode);
                  setInstruction(tpl.userTemplate);
                  if (tpl.targetOutput === "critique_drawer") {
                    setTask("brainstorm");
                  } else if (tpl.name.toLowerCase().includes("draft")) {
                    setTask("draft");
                  } else if (tpl.name.toLowerCase().includes("expand") || tpl.name.toLowerCase().includes("tighten")) {
                    setTask("revise");
                  }
                }
              }}
              className="studio-tool-select"
            >
              <option value="">Custom instruction</option>
              {promptTemplates.map((tpl) => (
                <option key={tpl.id} value={tpl.id}>
                  {tpl.name} ({tpl.targetOutput.replace("_", " ")})
                </option>
              ))}
            </select>
          </label>
          {selectedTemplate && (
            <div className="rounded border border-[var(--border-subtle)] bg-[var(--surface-subtle)] px-2.5 py-1.5 text-[11px] text-[var(--ink-secondary)]">
              <div className="flex flex-wrap items-center justify-between gap-1 font-medium">
                <span>Guidance ({selectedTemplate.targetOutput.replace("_", " ")})</span>
                <span className="studio-pill">{selectedTemplate.defaultMode.replace("_", " ")}</span>
              </div>
              <p className="mt-0.5 text-[var(--ink-muted)]">{selectedTemplate.systemPrompt}</p>
            </div>
          )}
        </div>
      )}

      {/* Selection Include Checkbox */}
      <div className="space-y-1">
        <label className="flex items-center gap-2 font-medium text-[var(--ink-secondary)]">
          <input
            type="checkbox"
            checked={includeSelectedProse}
            onChange={(e) => setIncludeSelectedProse(e.target.checked)}
          />
          <span>Include selected prose</span>
        </label>
        {includeSelectedProse && (!validEditorRange || !validEditorRange.text) && (
          <p className="text-[11px] text-[var(--ink-muted)]">
            Return to Write and highlight prose (including across paragraphs, without crossing a Beat card) to send selected prose.
          </p>
        )}
        {includeSelectedProse && validEditorRange && !validEditorRange.withinTextblock && (
          <p className="text-[11px] text-[var(--status-warn-ink)]">
            Selection crosses a Scene Beat card. Select prose paragraphs only for replacement.
          </p>
        )}
      </div>

      {/* Instruction */}
      <label className="flex flex-col gap-1 font-medium text-[var(--ink-secondary)]">
        <span>{provider === "clipboard" ? "Clipboard instruction" : "Instruction"}</span>
        <textarea
          rows={3}
          aria-label={provider === "clipboard" ? "Clipboard instruction" : "Instruction"}
          value={instruction}
          onChange={(e) => setInstruction(e.target.value)}
          placeholder="Describe what should happen next or how the selected passage should be revised..."
          className="w-full resize-y rounded border border-[var(--border-strong)] bg-[var(--surface-paper)] px-2.5 py-1.5 text-xs text-[var(--ink-primary)]"
        />
      </label>

      {!activeWorldPointId && (
        <p role="status" className="studio-banner studio-banner--warn">
          Open Scene details in Write to set the time for this boundary.
        </p>
      )}

      {/* Primary Action Bar */}
      {provider === "clipboard" ? (
        <div className="space-y-3">
          <button
            type="button"
            disabled={working || !csrfToken || !activeWorldPointId}
            onClick={() => void handlePrepareClipboard()}
            className="studio-primary w-full justify-center py-1.5 text-xs"
          >
            {working ? "Compiling..." : "Prepare request"}
          </button>

          {promptPreviewText && (
            <div className="space-y-2 rounded border border-[var(--border-subtle)] bg-[var(--surface-subtle)] p-2.5">
              <label className="flex flex-col gap-1 font-medium text-[var(--ink-secondary)]">
                <span>Prepared request</span>
                <textarea
                  aria-label="Prepared request"
                  readOnly
                  rows={5}
                  value={promptPreviewText}
                  className="w-full resize-y rounded border border-[var(--border-subtle)] bg-[var(--surface-paper)] p-2 font-mono text-[11px] text-[var(--ink-primary)]"
                />
              </label>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard?.writeText(promptPreviewText);
                    setStatusMessage("Request copied.");
                  }}
                  className="studio-secondary min-h-7 px-2.5 py-1 text-xs"
                >
                  Copy request
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const blob = new Blob([promptPreviewText], { type: "text/plain;charset=utf-8" });
                    const url = URL.createObjectURL(blob);
                    const link = document.createElement("a");
                    link.href = url;
                    link.download = `novel-studio-request-${sceneId ?? "scene"}.txt`;
                    link.click();
                    URL.revokeObjectURL(url);
                  }}
                  className="studio-secondary min-h-7 px-2.5 py-1 text-xs"
                >
                  Download request
                </button>
              </div>
            </div>
          )}

          {/* Clipboard Request Selection & Import */}
          <div className="space-y-2 border-t border-[var(--border-subtle)] pt-3">
            <label className="flex flex-col gap-1 font-medium text-[var(--ink-secondary)]">
              <span>Saved clipboard request</span>
              <select
                aria-label="Saved clipboard request"
                value={selectedRequestId}
                onChange={(e) => setSelectedRequestId(e.target.value)}
                className="studio-tool-select"
              >
                {requests.length === 0 && <option value="">No prepared requests yet</option>}
                {requests.map((req) => (
                  <option key={req.id} value={req.id}>
                    {req.task} · {req.status} ({req.id.slice(0, 10)})
                  </option>
                ))}
              </select>
            </label>

            <label className="flex flex-col gap-1 font-medium text-[var(--ink-secondary)]">
              <span>Paste response</span>
              <textarea
                aria-label="Paste response"
                rows={4}
                value={pastedResponse}
                onChange={(e) => setPastedResponse(e.target.value)}
                placeholder="Paste prose output from your external assistant..."
                className="w-full resize-y rounded border border-[var(--border-strong)] bg-[var(--surface-paper)] px-2.5 py-1.5 text-xs text-[var(--ink-primary)]"
              />
            </label>

            <button
              type="button"
              disabled={working || !selectedRequestId || !pastedResponse.trim() || !csrfToken}
              onClick={() => void handleSaveClipboardResponse()}
              className="studio-primary w-full justify-center py-1.5 text-xs"
            >
              Save response for review
            </button>
          </div>
        </div>
      ) : (
        <div className="space-y-2.5">
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={working || !csrfToken || !activeWorldPointId || !modelId}
              onClick={() => void handlePreviewGeneration()}
              className="studio-secondary min-h-7 px-2.5 py-1 text-xs"
            >
              Preview generation request
            </button>
            {compiledBundle && !runningRequest && (
              <button
                type="button"
                disabled={working || !csrfToken}
                onClick={() => void handleStartGeneration()}
                className="studio-primary min-h-7 px-2.5 py-1 text-xs"
              >
                {provider === "ollama"
                  ? "Generate with Ollama"
                  : provider === "codex-cli"
                    ? "Generate with Codex CLI"
                    : "Generate with OpenAI-Compatible"}
              </button>
            )}
            {runningRequest && (
              <button
                type="button"
                disabled={working || !csrfToken}
                onClick={() => void handleCancelGeneration(runningRequest.id)}
                className="studio-danger-btn min-h-7 px-2.5 py-1 text-xs"
              >
                Cancel generation
              </button>
            )}
          </div>

          {activeRun && activeRun.responseText && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded border border-[var(--border-subtle)] bg-[var(--surface-subtle)] p-2">
              <span className="text-[11px] text-[var(--ink-secondary)]">
                Suggestion ready ({activeRun.status})
              </span>
              <div className="flex flex-wrap gap-1.5">
                {selectedTemplate?.targetOutput === "critique_drawer" ? (
                  <button
                    type="button"
                    onClick={() => openCritiqueForRow(activeRun, true, "critique_drawer")}
                    className="studio-primary min-h-7 px-2.5 py-1 text-xs"
                  >
                    View critique
                  </button>
                ) : selectedTemplate?.targetOutput === "snippet" ? (
                  <>
                    <button
                      type="button"
                      disabled={working}
                      onClick={() =>
                        void handleSaveResponseToScratchpad(
                          activeRun.responseText ?? "",
                          selectedTemplate.name,
                        )
                      }
                      className="studio-primary min-h-7 px-2.5 py-1 text-xs"
                    >
                      Save to Scratchpad
                    </button>
                    <button
                      type="button"
                      onClick={() => openCritiqueForRow(activeRun, true, "snippet")}
                      className="studio-secondary min-h-7 px-2 py-1 text-xs"
                    >
                      Preview
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={() => openComparisonForRow(activeRun, true)}
                      className="studio-primary min-h-7 px-2.5 py-1 text-xs"
                    >
                      Compare suggestion
                    </button>
                    <button
                      type="button"
                      disabled={working}
                      onClick={() =>
                        void handleSaveResponseToScratchpad(
                          activeRun.responseText ?? "",
                          selectedTemplate?.name,
                        )
                      }
                      className="studio-secondary min-h-7 px-2 py-1 text-xs"
                    >
                      Save to Scratchpad
                    </button>
                  </>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {critiqueOutput && (
        <div
          data-testid="cowriter-critique-drawer"
          className="space-y-2.5 rounded-lg border border-[var(--border-strong)] bg-[var(--surface-paper)] p-3"
        >
          <div className="flex items-center justify-between gap-2">
            <div>
              <h4 className="text-xs font-semibold text-[var(--ink-primary)]">
                {critiqueOutput.title}
              </h4>
              <p className="text-[11px] text-[var(--ink-muted)]">
                {critiqueOutput.targetOutput === "snippet"
                  ? "Scratchpad snippet candidate (non-canon until promoted)"
                  : "Non-diff developmental critique (canon prose unchanged)"}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setCritiqueOutput(null)}
              className="studio-secondary min-h-6 px-2 py-0.5 text-[11px]"
            >
              Close
            </button>
          </div>
          {critiqueOutput.staleWarning && (
            <p role="alert" className="studio-banner studio-banner--warn">
              {critiqueOutput.staleWarning}
            </p>
          )}
          <div className="max-h-64 overflow-y-auto whitespace-pre-wrap rounded border border-[var(--border-subtle)] bg-[var(--surface-subtle)] p-2.5 text-xs text-[var(--ink-primary)]">
            {critiqueOutput.text}
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={working || !csrfToken}
              onClick={() =>
                void handleSaveResponseToScratchpad(critiqueOutput.text, critiqueOutput.title)
              }
              className="studio-primary min-h-7 px-2.5 py-1 text-xs"
            >
              Save to Scratchpad
            </button>
            <button
              type="button"
              onClick={() => layout.showReference("snippets")}
              className="studio-secondary min-h-7 px-2.5 py-1 text-xs"
            >
              Open Scratchpad
            </button>
            <button
              type="button"
              onClick={() => {
                void navigator.clipboard?.writeText(critiqueOutput.text);
                setStatusMessage("Copied output.");
              }}
              className="studio-secondary min-h-7 px-2.5 py-1 text-xs"
            >
              Copy
            </button>
            <button
              type="button"
              onClick={() => {
                const matchRow = requests.find((r) => r.id === critiqueOutput.requestId);
                if (matchRow) {
                  openComparisonForRow(matchRow, critiqueOutput.automated, critiqueOutput.staleWarning);
                }
              }}
              className="studio-secondary min-h-7 px-2 py-1 text-xs"
            >
              Compare as diff
            </button>
          </div>
        </div>
      )}

      {comparison && (
        <DiffReviewDialog
          currentDraftText={comparison.currentText}
          suggestedProseText={comparison.suggestedText}
          canApply={comparison.canApply}
          canReplaceSelection={comparison.canReplaceSelection}
          staleWarning={comparison.staleWarning}
          busy={working}
          onApply={(action, acceptedHunkIds) =>
            void handleApplyFromComparison(action, acceptedHunkIds)
          }
          onDiscard={() => void handleDiscardComparison()}
          onClose={() => setComparison(null)}
        />
      )}
    </section>
  );
}
