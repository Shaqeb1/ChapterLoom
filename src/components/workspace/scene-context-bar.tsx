"use client";

import { useEffect, useRef, useState } from "react";
import { SCENE_STATUSES, type SceneStatus } from "../../domain/ids.ts";
import { StudioActionMenu } from "../studio-action-menu.tsx";
import { useEditorSession } from "./editor-session.tsx";
import { useWorkspaceLayout } from "./layout-store.tsx";
import { useManuscript } from "./manuscript-store.tsx";

type ActivePopover = "pov" | "world" | "status" | "details" | null;

const STATUS_LABELS: Record<SceneStatus, string> = {
  outline: "Outline",
  drafting: "Drafting",
  revision: "Revision",
  locked: "Locked",
};

const COLOR_OPTIONS: ReadonlyArray<{ id: string | null; label: string; hex?: string }> = [
  { id: null, label: "None" },
  { id: "amber", label: "Amber", hex: "#d4943a" },
  { id: "sage", label: "Sage", hex: "#4c7a62" },
  { id: "cobalt", label: "Cobalt", hex: "#486a9c" },
  { id: "plum", label: "Plum", hex: "#7c5887" },
  { id: "rose", label: "Rose", hex: "#a85762" },
];

export function SceneContextBar() {
  const layout = useWorkspaceLayout();
  const manuscript = useManuscript();
  const editorSession = useEditorSession();

  const {
    tree,
    entities,
    worldTimePoints,
    selectedScene,
    selectedBreadcrumbs,
    activeSiblings,
    activeIndex,
    activeTreeScene,
    unattachedEntities,
    continuitySummary,
    csrfToken,
    busy,
    sceneActions,
    handleUpdateSceneMetadata,
    handleCreateWorldPoint,
    handleAttachEntityToScene,
    handleDetachEntityFromScene,
  } = manuscript;

  const [expanded, setExpanded] = useState(false);
  const [openPopover, setOpenPopover] = useState<ActivePopover>(null);
  const [selectedAttachEntityId, setSelectedAttachEntityId] = useState<string>("");
  const [worldEntryDraft, setWorldEntryDraft] = useState<string>(selectedScene?.scene.worldEntryId ?? "");
  const [worldExitDraft, setWorldExitDraft] = useState<string>(selectedScene?.scene.worldExitId ?? "");
  const [worldError, setWorldError] = useState<string | null>(null);
  const [quickOrdinal, setQuickOrdinal] = useState<string>("");
  const [quickLabel, setQuickLabel] = useState<string>("");
  const barRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setWorldEntryDraft(selectedScene?.scene.worldEntryId ?? "");
    setWorldExitDraft(selectedScene?.scene.worldExitId ?? "");
    setWorldError(null);
  }, [selectedScene?.scene.id, selectedScene?.scene.worldEntryId, selectedScene?.scene.worldExitId]);

  useEffect(() => {
    if (unattachedEntities.length === 0) {
      setSelectedAttachEntityId("");
      return;
    }
    if (!unattachedEntities.some((entity) => entity.id === selectedAttachEntityId)) {
      setSelectedAttachEntityId(unattachedEntities[0].id);
    }
  }, [unattachedEntities, selectedAttachEntityId]);

  useEffect(() => {
    if (!openPopover) return;
    function handleOutside(event: MouseEvent) {
      if (barRef.current && !barRef.current.contains(event.target as Node)) {
        setOpenPopover(null);
      }
    }
    function handleEscape(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setOpenPopover(null);
      }
    }
    document.addEventListener("mousedown", handleOutside);
    document.addEventListener("keydown", handleEscape);
    return () => {
      document.removeEventListener("mousedown", handleOutside);
      document.removeEventListener("keydown", handleEscape);
    };
  }, [openPopover]);

  if (!selectedScene) return null;

  const characterEntities = entities.filter((e) => e.kind === "character");
  const currentPovEntity = selectedScene.scene.povEntityId
    ? characterEntities.find((e) => e.id === selectedScene.scene.povEntityId)
    : undefined;
  const povText = selectedScene.scene.povEntityId
    ? currentPovEntity
      ? currentPovEntity.authorLabel
      : "Archived POV"
    : "No POV";

  const hasWorldCoords = Boolean(selectedScene.scene.worldEntryId && selectedScene.scene.worldExitId);
  const worldSummary = hasWorldCoords
    ? selectedScene.scene.worldEntryId === selectedScene.scene.worldExitId
      ? `${selectedScene.scene.worldEntryLabel ?? "Point"} (#${selectedScene.scene.worldEntryOrdinal ?? "?"})`
      : `${selectedScene.scene.worldEntryLabel ?? "Entry"} (#${selectedScene.scene.worldEntryOrdinal ?? "?"}) → ${selectedScene.scene.worldExitLabel ?? "Exit"} (#${selectedScene.scene.worldExitOrdinal ?? "?"})`
    : "World time: Unassigned";

  const staleCount = continuitySummary?.staleCount ?? null;
  const currentColor = COLOR_OPTIONS.find((c) => c.id === selectedScene.scene.colorTag);

  const togglePopover = (which: Exclude<ActivePopover, null>) => {
    setWorldError(null);
    setOpenPopover((prev) => (prev === which ? null : which));
  };

  async function submitQuickWorldPoint() {
    const parsedOrdinal = Number(quickOrdinal.trim());
    const trimmedLabel = quickLabel.trim();
    if (
      quickOrdinal.trim().length === 0 ||
      !Number.isInteger(parsedOrdinal) ||
      !Number.isSafeInteger(parsedOrdinal)
    ) {
      setWorldError("Enter an integer ordinal for the new world point.");
      return;
    }
    if (!trimmedLabel) {
      setWorldError("Enter a label for the new world point.");
      return;
    }
    setWorldError(null);
    const created = await handleCreateWorldPoint({ ordinal: parsedOrdinal, label: trimmedLabel });
    if (created) {
      setQuickOrdinal("");
      setQuickLabel("");
      setWorldEntryDraft(created.id);
      setWorldExitDraft(created.id);
    }
  }

  return (
    <div ref={barRef} className="studio-scene-header">
      <div className="studio-scene-title-row">
        <div className="min-w-0">
          {selectedBreadcrumbs && (
            <p className="text-[11px] font-medium uppercase tracking-wider text-[var(--ink-muted)]">
              {selectedBreadcrumbs}
            </p>
          )}
          <h2 data-testid="selected-scene-title" className="studio-scene-title">
            {selectedScene.scene.title}
          </h2>
        </div>

        <div className="studio-scene-heading-actions">
          <button type="button" className="studio-header-btn" aria-expanded={expanded} hidden={layout.focusMode} onClick={() => setExpanded(!expanded)}>Scene details {expanded ? "−" : "+"}</button>
          {activeTreeScene && (
            <StudioActionMenu
              label="Scene actions"
              
              actions={sceneActions(
                activeTreeScene,
                activeIndex,
                activeSiblings.length,
                editorSession.autosaveSnapshot,
                true,
              )}
            />
          )}
        </div>
      </div>

      {/* Persistent 40px Scene Context Bar */}
      <div
        role="region"
        aria-label="Scene context bar"
        data-testid="scene-context-bar"
        className="studio-context-bar"
        hidden={layout.focusMode || !expanded}
      >
        <span className="studio-order-badge">Reading order #{selectedScene.scene.seriesOrder}</span>
        {/* 1. POV Character Pill */}
        <div className="relative">
          <button
            type="button"
            data-testid="context-pill-pov"
            aria-expanded={openPopover === "pov"}
            onClick={() => togglePopover("pov")}
            className="studio-context-pill"
            data-active={openPopover === "pov" || undefined}
          >
            <span className="studio-context-pill-k">POV</span>
            <span className="truncate">{povText}</span>
          </button>

          {openPopover === "pov" && (
            <div role="dialog" aria-label="POV character selector" className="studio-context-popover">
              <div className="mb-2 text-xs font-semibold text-[var(--ink-secondary)]">Point of View Character</div>
              <div className="space-y-1">
                <button
                  type="button"
                  disabled={busy || !csrfToken}
                  onClick={() => {
                    void handleUpdateSceneMetadata({ povEntityId: null }).then((r) => {
                      if (r.ok) setOpenPopover(null);
                    });
                  }}
                  className="studio-popover-option"
                  aria-pressed={selectedScene.scene.povEntityId === null}
                >
                  Unassigned (No POV)
                </button>
                {characterEntities.map((char) => (
                  <button
                    key={char.id}
                    type="button"
                    disabled={busy || !csrfToken}
                    onClick={() => {
                      void handleUpdateSceneMetadata({ povEntityId: char.id }).then((r) => {
                        if (r.ok) setOpenPopover(null);
                      });
                    }}
                    className="studio-popover-option"
                    aria-pressed={selectedScene.scene.povEntityId === char.id}
                  >
                    {char.authorLabel}
                  </button>
                ))}
                {characterEntities.length === 0 && (
                  <p className="pt-1 text-xs text-[var(--ink-muted)]">
                    Add a Character in Codex / Entries to assign scene POV.
                  </p>
                )}
              </div>
            </div>
          )}
        </div>

        {/* 2. World Time Pill */}
        <div className="relative">
          <button
            type="button"
            data-testid="context-pill-world"
            aria-expanded={openPopover === "world"}
            onClick={() => togglePopover("world")}
            className="studio-context-pill"
            data-active={openPopover === "world" || undefined}
          >
            <span className="studio-context-pill-k">Time</span>
            <span data-testid="scene-world-time" className="truncate">
              {worldSummary}
            </span>
          </button>

          {openPopover === "world" && (
            <div role="dialog" aria-label="Scene world time selector" className="studio-context-popover studio-context-popover--wide">
              <div className="mb-2 flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-[var(--ink-secondary)]">World Time (Entry → Exit)</span>
                <button
                  type="button"
                  data-testid="open-world-time-tab"
                  onClick={() => {
                    setOpenPopover(null);
                    layout.selectView("timeline");
                  }}
                  className="studio-tool-link text-xs"
                >
                  Manage World Points
                </button>
              </div>

              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <label className="flex flex-col gap-1 text-[11px] text-[var(--ink-muted)]">
                  <span>World entry</span>
                  <select
                    aria-label="Scene world entry"
                    data-testid="scene-world-entry-select"
                    value={worldEntryDraft}
                    disabled={busy || !csrfToken}
                    onChange={(e) => {
                      const val = e.target.value;
                      setWorldError(null);
                      setWorldEntryDraft(val);
                      if (val && !worldExitDraft) setWorldExitDraft(val);
                      else if (!val) setWorldExitDraft("");
                    }}
                    className="studio-field min-h-8 text-xs"
                  >
                    <option value="">Not established (unknown)</option>
                    {worldTimePoints.map((pt) => (
                      <option key={pt.id} value={pt.id}>
                        {pt.label} (#{pt.ordinal})
                      </option>
                    ))}
                  </select>
                </label>

                <label className="flex flex-col gap-1 text-[11px] text-[var(--ink-muted)]">
                  <span>World exit</span>
                  <select
                    aria-label="Scene world exit"
                    data-testid="scene-world-exit-select"
                    value={worldExitDraft}
                    disabled={busy || !csrfToken}
                    onChange={(e) => {
                      setWorldError(null);
                      setWorldExitDraft(e.target.value);
                    }}
                    className="studio-field min-h-8 text-xs"
                  >
                    <option value="">Not established (unknown)</option>
                    {worldTimePoints.map((pt) => (
                      <option key={pt.id} value={pt.id}>
                        {pt.label} (#{pt.ordinal})
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              {worldError && (
                <p role="alert" data-testid="scene-world-error" className="mt-2 text-xs text-[var(--status-danger-ink)]">
                  {worldError}
                </p>
              )}

              <div className="mt-2.5 flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  data-testid="scene-world-save-btn"
                  disabled={busy || !csrfToken}
                  onClick={() => {
                    void handleUpdateSceneMetadata({
                      worldEntryId: worldEntryDraft || null,
                      worldExitId: worldExitDraft || null,
                    }).then((res) => {
                      if (!res.ok) setWorldError(res.error ?? "Could not save world coordinates.");
                      else setOpenPopover(null);
                    });
                  }}
                  className="studio-primary min-h-8 px-2.5 py-1 text-xs"
                >
                  Save Coordinates
                </button>
                <button
                  type="button"
                  data-testid="scene-world-clear-btn"
                  disabled={
                    busy || !csrfToken || (!selectedScene.scene.worldEntryId && !selectedScene.scene.worldExitId)
                  }
                  onClick={() => {
                    void handleUpdateSceneMetadata({ worldEntryId: null, worldExitId: null }).then((res) => {
                      if (!res.ok) setWorldError(res.error ?? "Could not clear world coordinates.");
                      else setOpenPopover(null);
                    });
                  }}
                  className="studio-secondary min-h-8 px-2.5 py-1 text-xs"
                >
                  Clear to Unknown
                </button>
              </div>

              <div className="mt-3 border-t border-[var(--border-subtle)] pt-2.5">
                <div className="mb-1.5 text-[11px] font-semibold text-[var(--ink-muted)]">
                  Quick-create world-time point
                </div>
                <div className="flex flex-wrap gap-1.5">
                  <input
                    type="number"
                    step="1"
                    aria-label="New world point ordinal"
                    placeholder="#"
                    value={quickOrdinal}
                    onChange={(e) => setQuickOrdinal(e.target.value)}
                    className="studio-field min-h-8 w-20 font-mono text-xs"
                  />
                  <input
                    type="text"
                    aria-label="New world point label"
                    placeholder="Day / event label..."
                    value={quickLabel}
                    onChange={(e) => setQuickLabel(e.target.value)}
                    className="studio-field min-h-8 min-w-28 flex-1 text-xs"
                  />
                  <button
                    type="button"
                    disabled={busy || !csrfToken}
                    onClick={() => void submitQuickWorldPoint()}
                    className="studio-secondary min-h-8 px-2.5 text-xs"
                  >
                    Create
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* 3. Scene Status & Color Tag Pill */}
        <div className="relative">
          <button
            type="button"
            data-testid="context-pill-status"
            aria-expanded={openPopover === "status"}
            onClick={() => togglePopover("status")}
            className="studio-context-pill"
            data-active={openPopover === "status" || undefined}
          >
            {currentColor?.hex && (
              <span aria-hidden="true" className="size-2 rounded-full" style={{ backgroundColor: currentColor.hex }} />
            )}
            <span className="studio-context-pill-k">Status</span>
            <span>{STATUS_LABELS[selectedScene.scene.status]}</span>
          </button>

          {openPopover === "status" && (
            <div role="dialog" aria-label="Scene status and color selector" className="studio-context-popover">
              <div className="mb-1.5 text-xs font-semibold text-[var(--ink-secondary)]">Drafting Stage</div>
              <div className="space-y-1">
                {SCENE_STATUSES.map((st) => (
                  <button
                    key={st}
                    type="button"
                    data-testid={`scene-status-option-${st}`}
                    disabled={busy || !csrfToken}
                    aria-pressed={selectedScene.scene.status === st}
                    onClick={() => {
                      void handleUpdateSceneMetadata({ status: st }).then((r) => {
                        if (r.ok) setOpenPopover(null);
                      });
                    }}
                    className="studio-popover-option"
                  >
                    {STATUS_LABELS[st]}
                  </button>
                ))}
              </div>
              <div className="mt-3 border-t border-[var(--border-subtle)] pt-2">
                <div className="mb-1.5 text-[11px] font-semibold text-[var(--ink-muted)]">Color Tag</div>
                <div className="flex flex-wrap gap-1.5">
                  {COLOR_OPTIONS.map((opt) => (
                    <button
                      key={opt.label}
                      type="button"
                      aria-label={`Color tag ${opt.label}`}
                      aria-pressed={(selectedScene.scene.colorTag ?? null) === opt.id}
                      disabled={busy || !csrfToken}
                      onClick={() => {
                        void handleUpdateSceneMetadata({ colorTag: opt.id });
                      }}
                      className="studio-chip-btn min-h-7 px-2 text-[11px]"
                      data-active={(selectedScene.scene.colorTag ?? null) === opt.id || undefined}
                    >
                      {opt.hex && (
                        <span aria-hidden="true" className="size-2 rounded-full" style={{ backgroundColor: opt.hex }} />
                      )}
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>

        {/* 4. Continuity Health Pill & Cadence Mode */}
        <button
          type="button"
          data-testid="context-pill-continuity"
          onClick={() => {
            setOpenPopover(null);
            layout.showReference("continuity");
          }}
          className="studio-context-pill"
          title="Open Continuity review in Inspector"
        >
          <span
            aria-hidden="true"
            className={`size-2 rounded-full ${
              layout.cadenceMode === "draft_flow"
                ? "bg-[var(--ink-muted)]"
                : staleCount === null
                  ? "bg-[var(--ink-muted)]"
                  : staleCount === 0
                    ? "bg-[var(--status-ok-dot)]"
                    : "bg-[var(--status-warn-dot)]"
            }`}
          />
          <span>
            {layout.cadenceMode === "draft_flow"
              ? staleCount === null || staleCount === 0
                ? "Continuity"
                : `Continuity (${staleCount})`
              : staleCount === null
                ? "Continuity"
                : staleCount === 0
                  ? "Continuity clean"
                  : `${staleCount} stale`}
          </span>
        </button>

        <button
          type="button"
          data-testid="cadence-mode-toggle"
          aria-pressed={layout.cadenceMode === "audit"}
          onClick={() =>
            layout.setCadenceMode(layout.cadenceMode === "draft_flow" ? "audit" : "draft_flow")
          }
          className="studio-context-pill"
          data-active={layout.cadenceMode === "audit" || undefined}
          title={
            layout.cadenceMode === "draft_flow"
              ? "Draft Flow mode: calm background queuing. Click to switch to Audit mode."
              : "Audit mode: highlights unassigned coordinates & stale canon. Click to switch to Draft Flow."
          }
        >
          <span>{layout.cadenceMode === "draft_flow" ? "Draft Flow" : "Audit Mode"}</span>
        </button>

        <button
          type="button"
          data-testid="context-pill-scan-updates"
          onClick={() => {
            setOpenPopover(null);
            layout.showReference("updates");
          }}
          className="studio-context-pill"
          title="Scan Scene for Updates in Updates Inbox"
        >
          <span>Scan Scene</span>
        </button>

        {/* 5. Compact Scene Details & Attachments Drawer */}
        <div className="relative ml-auto">
          <button
            type="button"
            data-testid="context-pill-details"
            aria-expanded={openPopover === "details"}
            onClick={() => togglePopover("details")}
            className="studio-context-pill"
            data-active={openPopover === "details" || undefined}
          >
            <span>Details ({selectedScene.attachments.length})</span>
          </button>

          {openPopover === "details" && (
            <div
              role="dialog"
              aria-label="Scene details and attachments"
              className="studio-context-popover studio-context-popover--wide studio-context-popover--right"
            >
              <div className="space-y-3 text-xs">
                <section aria-label="Scene Attachments" data-testid="scene-attachments-card" className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-[var(--ink-secondary)]">Scene Attachments</span>
                    <span data-testid="scene-attachments-count" className="font-mono text-[11px] text-[var(--ink-muted)]">
                      {selectedScene.attachments.length} attached
                    </span>
                  </div>
                  <p className="text-[11px] text-[var(--ink-muted)]">
                    Explicit author links marking relevance. Notes stay private and are not auto-sent to AI.
                  </p>
                  {selectedScene.attachments.length === 0 ? (
                    <p data-testid="scene-attachments-empty" className="text-[11px] text-[var(--ink-muted)]">
                      No Story Bible entries attached to this scene yet.
                    </p>
                  ) : (
                    <ul data-testid="scene-attachments-list" className="flex flex-wrap gap-1.5">
                      {selectedScene.attachments.map((attachment) => (
                        <li
                          key={attachment.entityId}
                          data-testid={`scene-attachment-item-${attachment.entityId}`}
                          className="flex items-center gap-1.5 rounded border border-[var(--border-subtle)] bg-[var(--surface-subtle)] px-2 py-1"
                        >
                          <span className="text-[10px] font-semibold uppercase text-[var(--ink-muted)]">
                            {attachment.kind}
                          </span>
                          <span data-testid={`scene-attachment-label-${attachment.entityId}`} className="font-medium">
                            {attachment.authorLabel}
                          </span>
                          <button
                            type="button"
                            data-testid={`scene-attachment-detach-${attachment.entityId}`}
                            disabled={busy || !csrfToken}
                            onClick={() => void handleDetachEntityFromScene(attachment.entityId)}
                            className="studio-secondary min-h-6 px-1.5 py-0 text-[11px]"
                          >
                            Detach
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}

                  {unattachedEntities.length > 0 ? (
                    <div className="flex flex-wrap items-center gap-1.5 pt-1">
                      <select
                        aria-label="Entity to attach"
                        data-testid="scene-attach-select"
                        value={selectedAttachEntityId}
                        onChange={(event) => setSelectedAttachEntityId(event.target.value)}
                        disabled={busy || !csrfToken}
                        className="studio-field min-h-8 min-w-36 flex-1 text-xs"
                      >
                        {unattachedEntities.map((entity) => (
                          <option key={entity.id} value={entity.id}>
                            {entity.authorLabel} ({entity.kind})
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        data-testid="scene-attach-submit"
                        disabled={busy || !csrfToken || !selectedAttachEntityId}
                        onClick={() => void handleAttachEntityToScene(selectedAttachEntityId)}
                        className="studio-primary min-h-8 px-2.5 py-1 text-xs"
                      >
                        Attach Entity
                      </button>
                    </div>
                  ) : (
                    <p className="text-[11px] text-[var(--ink-muted)]">
                      {entities.length === 0
                        ? "Create a Story Bible entry in Codex to attach it to this scene."
                        : "All active Story Bible entries are attached to this scene."}
                    </p>
                  )}
                </section>

                <div className="border-t border-[var(--border-subtle)] pt-2.5">
                  <div className="mb-1 font-semibold text-[var(--ink-secondary)]">Provenance & Revision</div>
                  <dl className="space-y-1 text-[11px]">
                    <div className="flex justify-between gap-2">
                      <dt className="text-[var(--ink-muted)]">Revision ID:</dt>
                      <dd data-testid="current-revision-id" className="truncate font-mono">
                        {selectedScene.currentRevision.id}
                      </dd>
                    </div>
                    <div className="flex justify-between gap-2">
                      <dt className="text-[var(--ink-muted)]">Entry / Exit anchors:</dt>
                      <dd className="truncate font-mono">
                        {selectedScene.boundaries.entry.id.slice(0, 12)}… / {selectedScene.boundaries.exit.id.slice(0, 12)}…
                      </dd>
                    </div>
                    <div className="flex justify-between gap-2">
                      <dt className="text-[var(--ink-muted)]">Context epoch:</dt>
                      <dd className="font-mono">{tree?.contextEpoch ?? selectedScene.contextEpoch}</dd>
                    </div>
                  </dl>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
