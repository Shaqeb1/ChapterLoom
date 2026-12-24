"use client";

import { useEffect, useRef, useState } from "react";
import { SceneGoal } from "./workspace/scene-goal.tsx";
import { EditorContent, useEditor } from "@tiptap/react";
import { EditorState } from "@tiptap/pm/state";
import { BubbleMenu } from "@tiptap/react/menus";
import { StudioActionMenu, type StudioAction } from "./studio-action-menu.tsx";
import type { Editor } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import type { AutosaveSnapshot } from "../domain/autosave-controller.ts";
import { AUTHOR_MARKER_CATEGORIES, type AuthorMarkerCategory } from "../domain/ids.ts";
import { type TiptapDocument } from "../domain/tiptap.ts";
import type { EntityDto, SceneDetailDto } from "../services/manuscript-service.ts";
import { EntityMentionExtension, entityMentionPluginKey } from "./editor/entity-mention-extension.ts";
import { AuthorMarkerExtension, MARKER_META } from "./editor/marker-extension.ts";
import { MarkerMinimap } from "./editor/marker-minimap.tsx";
import { MentionHoverCard } from "./editor/mention-hover-card.tsx";
import { applyUndoableSuggestionToEditor, extractSelectionDiffText } from "./editor/prose-diff-applier.ts";
import { SceneBeatExtension } from "./editor/scene-beat-extension.tsx";

export interface EditorSelection {
  sceneId: string;
  from: number;
  to: number;
  text: string;
  withinTextblock: boolean;
}

export interface UndoableApplyParams {
  sceneId: string;
  action: "insert" | "replace";
  from: number;
  to: number;
  mergedText: string;
}

interface ActiveMentionPopover {
  entityId: string;
  candidateIds: string[];
  matchedTerm: string;
  rect: { left: number; top: number; bottom: number; right: number };
  pinned: boolean;
}

interface SceneEditorProps {
  sceneId: string;
  scene?: SceneDetailDto | null;
  entities?: EntityDto[];
  worldPoints?: Array<{ id: string; ordinal: number; label: string }>;
  csrfToken?: string | null;
  highlightMentions?: boolean;
  onToggleHighlightMentions?: () => void;
  onSelectEntityInCodex?: (entityId: string) => void;
  onDraftBeat?: (summary: string, worldTimePointId: string | null) => void;
  onRegisterApplyEditor?: (handler: ((params: UndoableApplyParams) => boolean) | null) => void;
  initialDocument: TiptapDocument;
  autosave: AutosaveSnapshot;
  externalContentVersion: number;
  disabled: boolean;
  focusMode: boolean;
  onToggleFocusMode: () => void;
  onDocumentChange: (sceneId: string, document: TiptapDocument) => void;
  onSelectionChange: (selection: EditorSelection) => void;
  onReviseSelection: (selection: EditorSelection) => void;
  onRetrySave: () => void;
  onRestoreRecoveryDraft: () => void;
  onDiscardRecoveryDraft: () => void;
  onResolveConflictKeepLocal: () => void;
  onResolveConflictUseServer: () => void;
}

const selectionMenuOptions = {
  strategy: "absolute",
  placement: "bottom",
  offset: 8,
  flip: true,
  shift: { padding: 10 },
} as const;

const STATUS_DOT_CLASSES: Record<AutosaveSnapshot["status"], string> = {
  Saved: "bg-[var(--status-ok-dot)]",
  Unsaved: "bg-[var(--status-warn-dot)]",
  Saving: "bg-[var(--status-warn-dot)] animate-pulse",
  "Offline/retrying": "bg-[var(--status-danger-dot)]",
  Conflict: "bg-[var(--status-danger-dot)]",
};

const STATUS_BADGE_KIND: Record<AutosaveSnapshot["status"], "ok" | "warn" | "danger"> = {
  Saved: "ok",
  Unsaved: "warn",
  Saving: "warn",
  "Offline/retrying": "danger",
  Conflict: "danger",
};

export function SceneEditor({
  sceneId,
  scene = null,
  entities = [],
  worldPoints = [],
  csrfToken = null,
  highlightMentions = true,
  onToggleHighlightMentions,
  onSelectEntityInCodex,
  onDraftBeat,
  onRegisterApplyEditor,
  initialDocument,
  autosave,
  externalContentVersion,
  disabled,
  focusMode,
  onToggleFocusMode,
  onDocumentChange,
  onSelectionChange,
  onReviseSelection,
  onRetrySave,
  onRestoreRecoveryDraft,
  onDiscardRecoveryDraft,
  onResolveConflictKeepLocal,
  onResolveConflictUseServer,
}: SceneEditorProps) {
  const [toolbarTick, setToolbarTick] = useState(0);
  const [mounted, setMounted] = useState(false);
  const [markerPickerOpen, setMarkerPickerOpen] = useState(false);
  const [markerNoteInput, setMarkerNoteInput] = useState("");
  const [activeMention, setActiveMention] = useState<ActiveMentionPopover | null>(null);
  const sceneIdRef = useRef(sceneId);
  const suppressUpdateRef = useRef(false);
  const lastLoadedRef = useRef<{ sceneId: string; version: number } | null>(null);
  const entitiesRef = useRef<EntityDto[]>(entities);
  const highlightMentionsRef = useRef<boolean>(highlightMentions);
  const worldPointsRef = useRef(worldPoints);
  const onDraftBeatRef = useRef(onDraftBeat);
  const hoverOpenTimerRef = useRef<number | null>(null);
  const hoverCloseTimerRef = useRef<number | null>(null);

  useEffect(() => {
    setMounted(true);
  }, []);

  sceneIdRef.current = sceneId;
  entitiesRef.current = entities;
  highlightMentionsRef.current = highlightMentions;
  worldPointsRef.current = worldPoints;
  onDraftBeatRef.current = onDraftBeat;

  const isLocked = disabled || autosave.status === "Conflict";

  function hasSceneBeatInRange(doc: Editor["state"]["doc"], from: number, to: number): boolean {
    let found = false;
    doc.nodesBetween(from, to, (node) => {
      if (node.type.name === "sceneBeat") {
        found = true;
        return false;
      }
      return true;
    });
    return found;
  }

  function readSelection(activeEditor: Editor): EditorSelection {
    const { selection, doc } = activeEditor.state;
    const { from, to, $from, $to } = selection;
    const crossesBeat = from < to && hasSceneBeatInRange(doc, from, to);
    return {
      sceneId: sceneIdRef.current,
      from,
      to,
      text: selection.empty ? "" : extractSelectionDiffText(doc, from, to),
      withinTextblock: $from.parent.isTextblock && $to.parent.isTextblock && !crossesBeat,
    };
  }

  const editor = useEditor({
    immediatelyRender: false,
    extensions: [
      StarterKit.configure({
        link: false,
      }),
      EntityMentionExtension.configure({
        getEntities: () => entitiesRef.current,
        isEnabled: () => highlightMentionsRef.current,
      }),
      SceneBeatExtension.configure({
        getWorldPoints: () => worldPointsRef.current,
        onDraftBeat: (summary, worldTimePointId) => onDraftBeatRef.current?.(summary, worldTimePointId),
      }),
      AuthorMarkerExtension,
    ],
    content: initialDocument,
    editable: !isLocked,
    editorProps: {
      attributes: {
        role: "textbox",
        "aria-multiline": "true",
        "aria-label": "Scene prose editor",
        "data-testid": "tiptap-editor-content",
      },
    },
    onUpdate({ editor: activeEditor }) {
      if (suppressUpdateRef.current) return;
      const json = activeEditor.getJSON() as TiptapDocument;
      onDocumentChange(sceneIdRef.current, json);
      onSelectionChange(readSelection(activeEditor));
      setToolbarTick((t) => t + 1);
    },
    onSelectionUpdate({ editor: activeEditor }) {
      if (activeEditor.state.selection.empty) {
        setMarkerPickerOpen(false);
      }
      onSelectionChange(readSelection(activeEditor));
      setToolbarTick((t) => t + 1);
    },
  });

  useEffect(() => {
    if (!editor) return;
    if (editor.isEditable !== !isLocked) {
      editor.setEditable(!isLocked, false);
    }
  }, [editor, isLocked]);

  useEffect(() => {
    if (!editor) return;
    editor.view.dispatch(editor.state.tr.setMeta(entityMentionPluginKey, true));
  }, [editor, entities, highlightMentions]);

  useEffect(() => {
    setActiveMention(null);
  }, [sceneId]);

  useEffect(() => {
    if (!onRegisterApplyEditor) return;
    if (!editor) {
      onRegisterApplyEditor(null);
      return;
    }
    const handler = (params: UndoableApplyParams): boolean => {
      if (sceneIdRef.current !== params.sceneId) return false;
      suppressUpdateRef.current = true;
      let applied = false;
      try {
        applied = applyUndoableSuggestionToEditor(editor, params);
      } finally {
        suppressUpdateRef.current = false;
      }
      if (applied) {
        onSelectionChange(readSelection(editor));
        setToolbarTick((t) => t + 1);
      }
      return applied;
    };
    onRegisterApplyEditor(handler);
    return () => onRegisterApplyEditor(null);
  }, [editor, onRegisterApplyEditor, onSelectionChange]);

  useEffect(() => {
    return () => {
      if (hoverOpenTimerRef.current) window.clearTimeout(hoverOpenTimerRef.current);
      if (hoverCloseTimerRef.current) window.clearTimeout(hoverCloseTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (!activeMention) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setActiveMention(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [activeMention]);

  useEffect(() => {
    if (!editor) return;
    const prev = lastLoadedRef.current;
    if (prev && prev.sceneId === sceneId && prev.version === externalContentVersion) {
      return;
    }
    const sceneChanged = !prev || prev.sceneId !== sceneId;
    lastLoadedRef.current = { sceneId, version: externalContentVersion };
    suppressUpdateRef.current = true;
    try {
      editor
        .chain()
        .setMeta("addToHistory", false)
        .setMeta(entityMentionPluginKey, true)
        .setContent(initialDocument, { emitUpdate: false })
        .run();
      if (sceneChanged) {
        const freshState = EditorState.create({
          schema: editor.state.schema,
          doc: editor.state.doc,
          plugins: editor.state.plugins,
        });
        editor.view.updateState(freshState);
      }
    } finally {
      suppressUpdateRef.current = false;
    }
    onSelectionChange(readSelection(editor));
    setToolbarTick((t) => t + 1);
  }, [editor, sceneId, externalContentVersion, initialDocument]);

  function insertSceneBeatBlock() {
    if (!editor || isLocked) return;
    const beatNode = {
      type: "sceneBeat",
      attrs: {
        beatId: `bt_${globalThis.crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`,
        summary: "",
        status: "planned",
        worldTimePointId: null,
      },
    };
    const atEnd = editor.state.selection.to >= editor.state.doc.content.size - 1;
    editor
      .chain()
      .focus()
      .insertContent(atEnd ? [beatNode, { type: "paragraph" }] : beatNode)
      .run();
  }

  function applyAuthorMarker(category: AuthorMarkerCategory, note = "") {
    if (!editor || isLocked || editor.state.selection.empty) return;
    editor
      .chain()
      .focus()
      .setMark("authorMarker", {
        category,
        markerId: `mk_${globalThis.crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`,
        note: note.trim(),
      })
      .run();
    setMarkerPickerOpen(false);
    setMarkerNoteInput("");
  }

  function clearAuthorMarker() {
    if (!editor || isLocked) return;
    editor.chain().focus().unsetMark("authorMarker").run();
    setMarkerPickerOpen(false);
  }

  function openMentionFromElement(el: HTMLElement, pinned: boolean) {
    const entityId = el.getAttribute("data-entity-id");
    if (!entityId) return;
    const rawIds = el.getAttribute("data-entity-ids") ?? entityId;
    const candidateIds = rawIds.split(",").filter(Boolean);
    const matchedTerm = el.getAttribute("data-mention-term") ?? "";
    const domRect = el.getBoundingClientRect();
    setActiveMention({
      entityId,
      candidateIds: candidateIds.length > 0 ? candidateIds : [entityId],
      matchedTerm,
      rect: {
        left: domRect.left,
        top: domRect.top,
        bottom: domRect.bottom,
        right: domRect.right,
      },
      pinned,
    });
  }

  function scheduleHoverClose() {
    if (hoverOpenTimerRef.current) {
      window.clearTimeout(hoverOpenTimerRef.current);
      hoverOpenTimerRef.current = null;
    }
    if (hoverCloseTimerRef.current) window.clearTimeout(hoverCloseTimerRef.current);
    hoverCloseTimerRef.current = window.setTimeout(() => {
      setActiveMention((prev) => (prev && !prev.pinned ? null : prev));
    }, 240);
  }

  function cancelHoverClose() {
    if (hoverCloseTimerRef.current) {
      window.clearTimeout(hoverCloseTimerRef.current);
      hoverCloseTimerRef.current = null;
    }
  }

  const inlineActions: StudioAction[] = [
    { label: "Bold", pressed: editor?.isActive("bold"), run: () => editor?.chain().focus().toggleBold().run() },
    { label: "Italic", pressed: editor?.isActive("italic"), run: () => editor?.chain().focus().toggleItalic().run() },
    {
      label: "Underline",
      pressed: editor?.isActive("underline"),
      run: () => editor?.chain().focus().toggleUnderline().run(),
    },
    {
      label: "Strikethrough",
      pressed: editor?.isActive("strike"),
      run: () => editor?.chain().focus().toggleStrike().run(),
    },
  ];

  const formatActions: StudioAction[] = [
    ...inlineActions,
    { label: "Paragraph", pressed: editor?.isActive("paragraph"), run: () => editor?.chain().focus().setParagraph().run() },
    ...([1, 2, 3] as const).map((level) => ({
      label: "Heading " + level,
      pressed: editor?.isActive("heading", { level }),
      run: () => editor?.chain().focus().toggleHeading({ level }).run(),
    })),
    {
      label: "Bullet list",
      pressed: editor?.isActive("bulletList"),
      run: () => editor?.chain().focus().toggleBulletList().run(),
    },
    {
      label: "Numbered list",
      pressed: editor?.isActive("orderedList"),
      run: () => editor?.chain().focus().toggleOrderedList().run(),
    },
    {
      label: "Block quote",
      pressed: editor?.isActive("blockquote"),
      run: () => editor?.chain().focus().toggleBlockquote().run(),
    },
    { label: "Scene break", run: () => editor?.chain().focus().setHorizontalRule().run() },
    { label: "Insert scene beat", run: insertSceneBeatBlock },
    ...AUTHOR_MARKER_CATEGORIES.map((category) => ({
      label: `Mark: ${MARKER_META[category].label}`,
      pressed: editor?.isActive("authorMarker", { category }),
      disabled: !editor || editor.state.selection.empty,
      run: () => applyAuthorMarker(category),
    })),
    {
      label: "Clear author marker",
      disabled: !editor?.isActive("authorMarker"),
      run: clearAuthorMarker,
    },
    { label: "Undo", disabled: !editor?.can().undo(), run: () => editor?.chain().focus().undo().run() },
    { label: "Redo", disabled: !editor?.can().redo(), run: () => editor?.chain().focus().redo().run() },
  ];

  const activeMentionEntity = activeMention
    ? entities.find((item) => item.id === activeMention.entityId) ?? null
    : null;
  const activeMentionCandidates = activeMention
    ? entities.filter((item) => activeMention.candidateIds.includes(item.id))
    : [];

  return (
    <div className="space-y-4">
      {autosave.lastError && autosave.status !== "Conflict" && (
        <div role="status" className="studio-banner studio-banner--danger">
          {autosave.lastError} Your edits remain in this editor. Browser draft recovery may be unavailable.
        </div>
      )}

      {autosave.recoveryDraft && !autosave.recoveryDraft.serverAdvanced && !autosave.conflict && (
        <section
          aria-label="Recovered crash buffer"
          data-testid="crash-recovery-banner"
          className="studio-banner studio-banner--warn space-y-3 p-4"
        >
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold">
                Recovered Local Browser Crash Buffer (Not Yet Saved on Server)
              </h3>
              <p className="mt-0.5 text-xs opacity-90">
                Captured{" "}
                {mounted
                  ? new Date(autosave.recoveryDraft.entry.timestamp).toLocaleString()
                  : autosave.recoveryDraft.entry.timestamp}{" "}
                against base revision{" "}
                <code className="font-mono">{autosave.recoveryDraft.entry.baseRevisionId}</code>.
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <button type="button" onClick={onRestoreRecoveryDraft} className="studio-primary min-h-8 px-3 py-1 text-xs">
                Restore Local Draft
              </button>
              <button
                type="button"
                onClick={onDiscardRecoveryDraft}
                className="studio-secondary min-h-8 px-3 py-1 text-xs"
              >
                Discard Local Draft
              </button>
            </div>
          </div>
          <div className="rounded border border-[var(--border-subtle)] bg-[var(--surface-elevated)] p-2.5 text-xs text-[var(--ink-primary)]">
            <div className="font-semibold text-[var(--ink-muted)]">Recovered Draft Preview:</div>
            <p className="mt-1 whitespace-pre-wrap">
              {autosave.recoveryDraft.entry.proseText || "(Empty formatting-only draft)"}
            </p>
          </div>
        </section>
      )}

      {autosave.conflict && (
        <section
          aria-label="Revision conflict comparison"
          data-testid="conflict-panel"
          className="studio-banner studio-banner--danger space-y-3 p-4"
        >
          <div>
            <h3 className="text-sm font-semibold">
              {autosave.recoveryDraft?.serverAdvanced
                ? "Recovered Local Crash Buffer Conflicts With Newer Server Revision"
                : "Revision Conflict — Scene Changed Elsewhere"}
            </h3>
            <p className="mt-0.5 text-xs opacity-90">
              Both copies are preserved below. Base revision{" "}
              <code className="font-mono">{autosave.conflict.baseRevisionId}</code> was superseded by server revision{" "}
              <code className="font-mono">{autosave.conflict.serverRevision.id}</code>.
            </p>
          </div>

          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <div className="rounded border border-[var(--border-subtle)] bg-[var(--surface-elevated)] p-3 text-[var(--ink-primary)]">
              <div className="text-xs font-semibold uppercase tracking-wide text-[var(--ink-muted)]">
                Local Browser Draft (Unsaved)
              </div>
              <p
                data-testid="conflict-local-prose"
                className="mt-2 max-h-48 overflow-y-auto whitespace-pre-wrap text-sm"
              >
                {autosave.conflict.localProseText || "(Empty document)"}
              </p>
            </div>

            <div className="rounded border border-[var(--border-subtle)] bg-[var(--surface-elevated)] p-3 text-[var(--ink-primary)]">
              <div className="text-xs font-semibold uppercase tracking-wide text-[var(--ink-muted)]">
                Current Server Revision ({autosave.conflict.serverRevision.wordCount} words)
              </div>
              <p
                data-testid="conflict-server-prose"
                className="mt-2 max-h-48 overflow-y-auto whitespace-pre-wrap text-sm"
              >
                {autosave.conflict.serverRevision.proseText || "(Empty document)"}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={onResolveConflictKeepLocal}
              className="studio-primary min-h-8 px-3 py-1.5 text-xs"
            >
              Keep My Local Draft (Save New Revision)
            </button>
            <button
              type="button"
              onClick={onResolveConflictUseServer}
              className="studio-secondary min-h-8 px-3 py-1.5 text-xs"
            >
              Use Server Revision (Discard Local Draft)
            </button>
          </div>
        </section>
      )}

      <div className="studio-prose-box">
        <div className="studio-format-entry" hidden={focusMode}>
          {inlineActions.map(action => (
            <button key={action.label} type="button" aria-label={action.label} title={action.label} disabled={!editor || isLocked}
              aria-pressed={action.pressed} onMouseDown={e => e.preventDefault()} onClick={action.run}>
              {action.label[0]}
            </button>
          ))}
          <StudioActionMenu
            label="Format prose"
            caption="Format ▾"
            actions={formatActions}
            disabled={!editor || isLocked}
          />
          {scene && (
            <SceneGoal key={sceneId} projectId={scene.scene.projectId} sceneId={sceneId} words={autosave.wordCount} />
          )}
        </div>
        {editor && (
          <BubbleMenu
            editor={editor}
            className="studio-format-bubble"
            role="group"
            aria-label="Format selection"
            updateDelay={80}
            options={selectionMenuOptions}
          >
            {inlineActions.map((action, index) => (
              <button
                key={action.label}
                type="button"
                aria-label={action.label}
                aria-pressed={action.pressed}
                disabled={isLocked}
                onMouseDown={(event) => event.preventDefault()}
                onClick={action.run}
              >
                {["B", "I", "U", "S"][index]}
              </button>
            ))}
            <button
              type="button"
              disabled={isLocked || editor.state.selection.empty}
              aria-expanded={markerPickerOpen}
              data-testid="bubble-marker-toggle"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => setMarkerPickerOpen((prev) => !prev)}
            >
              Mark
            </button>
            <button
              type="button"
              disabled={isLocked || editor.state.selection.empty}
              className="studio-revise-selection"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => onReviseSelection(readSelection(editor))}
            >
              Revise selection
            </button>
            {markerPickerOpen && (
              <div
                data-testid="bubble-marker-popover"
                className="mt-1.5 flex w-full flex-col gap-1.5 border-t border-[var(--border-subtle)] pt-1.5"
                onMouseDown={(event) => event.stopPropagation()}
              >
                <input
                  type="text"
                  value={markerNoteInput}
                  onChange={(e) => setMarkerNoteInput(e.target.value)}
                  placeholder="Optional marker note..."
                  aria-label="Marker note"
                  className="rounded border border-[var(--border-subtle)] bg-[var(--surface-paper)] px-2 py-1 text-[11px] text-[var(--ink-primary)]"
                />
                <div className="flex flex-wrap items-center gap-1">
                  {AUTHOR_MARKER_CATEGORIES.map((category) => (
                    <button
                      key={category}
                      type="button"
                      data-testid={`apply-marker-${category}`}
                      onClick={() => applyAuthorMarker(category, markerNoteInput)}
                      className="rounded border border-[var(--border-subtle)] px-1.5 py-0.5 text-[11px]"
                    >
                      {MARKER_META[category].label}
                    </button>
                  ))}
                  {editor.isActive("authorMarker") && (
                    <button
                      type="button"
                      onClick={clearAuthorMarker}
                      className="rounded border border-[var(--border-subtle)] px-1.5 py-0.5 text-[11px]"
                    >
                      Clear
                    </button>
                  )}
                </div>
              </div>
            )}
          </BubbleMenu>
        )}
        <div className="relative">
          <div
            className="tiptap-prose"
            onPointerOver={(event) => {
              const target = (event.target as HTMLElement | null)?.closest<HTMLElement>(".studio-entity-mention");
              if (!target) return;
              cancelHoverClose();
              if (activeMention?.pinned) return;
              if (hoverOpenTimerRef.current) window.clearTimeout(hoverOpenTimerRef.current);
              hoverOpenTimerRef.current = window.setTimeout(() => {
                openMentionFromElement(target, false);
              }, 110);
            }}
            onPointerOut={(event) => {
              const target = (event.target as HTMLElement | null)?.closest<HTMLElement>(".studio-entity-mention");
              if (!target) return;
              scheduleHoverClose();
            }}
            onClick={(event) => {
              const target = (event.target as HTMLElement | null)?.closest<HTMLElement>(".studio-entity-mention");
              if (!target) return;
              cancelHoverClose();
              if (hoverOpenTimerRef.current) {
                window.clearTimeout(hoverOpenTimerRef.current);
                hoverOpenTimerRef.current = null;
              }
              openMentionFromElement(target, true);
            }}
            onKeyDown={(event) => {
              if (event.key === "Escape" && activeMention) {
                event.preventDefault();
                setActiveMention(null);
                return;
              }
              const target = event.target as HTMLElement | null;
              if (!target?.classList?.contains("studio-entity-mention")) return;
              if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                event.stopPropagation();
                cancelHoverClose();
                if (hoverOpenTimerRef.current) {
                  window.clearTimeout(hoverOpenTimerRef.current);
                  hoverOpenTimerRef.current = null;
                }
                openMentionFromElement(target, true);
              }
            }}
          >
            <EditorContent editor={editor} data-hint={disabled ? undefined : "Start writing your scene…"} />
          </div>
          <MarkerMinimap editor={editor} revisionTick={toolbarTick} />
        </div>
        {activeMention && activeMentionEntity && scene && (
          <div onPointerEnter={cancelHoverClose} onPointerLeave={scheduleHoverClose}>
            <MentionHoverCard
              entity={activeMentionEntity}
              candidates={activeMentionCandidates}
              matchedTerm={activeMention.matchedTerm}
              rect={activeMention.rect}
              scene={scene}
              csrfToken={csrfToken}
              boundary="entry"
              mode={scene.scene.povEntityId ? "strict_pov" : "reader_safe"}
              povEntityId={scene.scene.povEntityId}
              onSelectEntityInCodex={(entityId) => {
                setActiveMention(null);
                onSelectEntityInCodex?.(entityId);
              }}
              onSwitchCandidate={(entityId) =>
                setActiveMention((prev) => (prev ? { ...prev, entityId } : prev))
              }
              onClose={() => setActiveMention(null)}
            />
          </div>
        )}
      </div>

      {/* Editorial Status & Word Count Footer */}
      <div className="studio-editor-footer">
        <div className="flex flex-wrap items-center gap-2.5">
          <span
            data-testid="save-status"
            role="status"
            aria-live="polite"
            data-status-kind={STATUS_BADGE_KIND[autosave.status]}
            className="studio-save-badge"
          >
            <span aria-hidden="true" className={`size-2 rounded-full ${STATUS_DOT_CLASSES[autosave.status]}`} />
            {autosave.status}
          </span>
          <span className="text-xs text-[var(--ink-muted)]" data-testid="editor-word-count">
            {autosave.wordCount} {autosave.wordCount === 1 ? "word" : "words"}
          </span>
          {mounted && autosave.lastSavedAt && (
            <span className="text-xs text-[var(--ink-muted)]" data-testid="last-saved-at">
              Saved {new Date(autosave.lastSavedAt).toLocaleTimeString()}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {autosave.status === "Offline/retrying" && (
            <button
              type="button"
              onClick={onRetrySave}
              className="studio-danger-btn min-h-7 px-2.5 py-1 text-xs"
            >
              Retry Save
            </button>
          )}
          {onToggleHighlightMentions && (
            <button
              type="button"
              data-testid="toggle-mention-highlights"
              aria-pressed={highlightMentions}
              onClick={onToggleHighlightMentions}
              className="studio-action-trigger"
            >
              {highlightMentions ? "Mentions On" : "Mentions Off"}
            </button>
          )}
          <button
            type="button"
            aria-pressed={focusMode}
            onClick={onToggleFocusMode}
            className="studio-action-trigger"
          >
            {focusMode ? "Exit Focus" : "Focus Mode"}
          </button>
        </div>
      </div>
    </div>
  );
}
