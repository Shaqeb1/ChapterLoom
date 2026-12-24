"use client";

import { NodeViewWrapper, ReactNodeViewRenderer, type NodeViewProps } from "@tiptap/react";
import { SCENE_BEAT_STATUSES, type SceneBeatStatus } from "../../domain/ids.ts";
import { SceneBeatNodeSchema } from "../../domain/tiptap-extensions.ts";

export interface SceneBeatExtensionOptions {
  onDraftBeat?: (summary: string, worldTimePointId: string | null) => void;
  getWorldPoints?: () => Array<{ id: string; ordinal: number; label: string }>;
}

const STATUS_LABEL: Record<SceneBeatStatus, string> = {
  planned: "Planned",
  drafting: "Drafting",
  complete: "Complete",
};

function SceneBeatNodeView({ node, updateAttributes, deleteNode, editor, getPos, extension }: NodeViewProps) {
  const options = extension.options as SceneBeatExtensionOptions;
  const summary = typeof node.attrs.summary === "string" ? node.attrs.summary : "";
  const status: SceneBeatStatus =
    node.attrs.status === "drafting" || node.attrs.status === "complete" ? node.attrs.status : "planned";
  const worldTimePointId = typeof node.attrs.worldTimePointId === "string" ? node.attrs.worldTimePointId : "";
  const editable = editor.isEditable;
  const worldPoints = options.getWorldPoints?.() ?? [];

  function moveBeat(direction: -1 | 1) {
    if (!editable || typeof getPos !== "function") return;
    const pos = getPos();
    if (typeof pos !== "number") return;
    const { doc, tr } = editor.state;
    const resolved = doc.resolve(pos);
    const parent = resolved.parent;
    const index = resolved.index();
    const targetIndex = index + direction;
    if (targetIndex < 0 || targetIndex >= parent.childCount) return;

    const currentNode = parent.child(index);
    const neighbor = parent.child(targetIndex);
    const nodeStart = pos;
    const nodeEnd = pos + currentNode.nodeSize;

    if (direction === -1) {
      const targetStart = nodeStart - neighbor.nodeSize;
      tr.delete(nodeStart, nodeEnd).insert(targetStart, currentNode);
    } else {
      const targetEnd = nodeEnd + neighbor.nodeSize;
      tr.insert(targetEnd, currentNode).delete(nodeStart, nodeEnd);
    }
    editor.view.dispatch(tr.scrollIntoView());
  }

  return (
    <NodeViewWrapper
      as="div"
      data-type="scene-beat"
      data-testid="scene-beat-card"
      contentEditable={false}
      className="studio-scene-beat-card"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="rounded bg-[var(--accent-soft)] px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-[var(--accent-ink)]">
            Scene Beat
          </span>
          <select
            aria-label="Beat status"
            value={status}
            disabled={!editable}
            onChange={(e) => updateAttributes({ status: e.target.value as SceneBeatStatus })}
            className="studio-tool-select text-[11px]"
          >
            {SCENE_BEAT_STATUSES.map((st) => (
              <option key={st} value={st}>
                {STATUS_LABEL[st]}
              </option>
            ))}
          </select>
          {worldPoints.length > 0 && (
            <select
              aria-label="Beat world point"
              value={worldTimePointId}
              disabled={!editable}
              onChange={(e) => updateAttributes({ worldTimePointId: e.target.value || null })}
              className="studio-tool-select text-[11px]"
            >
              <option value="">Scene time</option>
              {worldPoints.map((pt) => (
                <option key={pt.id} value={pt.id}>
                  #{pt.ordinal} {pt.label}
                </option>
              ))}
            </select>
          )}
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            disabled={!editable}
            onClick={() => moveBeat(-1)}
            aria-label="Move beat up"
            title="Move beat up"
            className="studio-secondary min-h-6 px-1.5 py-0 text-[11px]"
          >
            ↑
          </button>
          <button
            type="button"
            disabled={!editable}
            onClick={() => moveBeat(1)}
            aria-label="Move beat down"
            title="Move beat down"
            className="studio-secondary min-h-6 px-1.5 py-0 text-[11px]"
          >
            ↓
          </button>
          {options.onDraftBeat && (
            <button
              type="button"
              data-testid="beat-draft-btn"
              disabled={!summary.trim()}
              onClick={() => options.onDraftBeat?.(summary.trim(), worldTimePointId || null)}
              className="studio-primary min-h-6 px-2 py-0.5 text-[11px]"
            >
              Draft Beat
            </button>
          )}
          <button
            type="button"
            disabled={!editable}
            onClick={deleteNode}
            aria-label="Remove beat card"
            className="studio-secondary min-h-6 px-1.5 py-0 text-[11px]"
          >
            ×
          </button>
        </div>
      </div>

      <textarea
        aria-label="Beat instruction"
        data-testid="scene-beat-summary-input"
        placeholder="Describe this scene beat (excluded from clean prose exports and word count)..."
        value={summary}
        disabled={!editable}
        rows={2}
        maxLength={2000}
        onChange={(e) => updateAttributes({ summary: e.target.value })}
        className="mt-1.5 w-full resize-y rounded border border-[var(--border-subtle)] bg-[var(--surface-paper)] px-2.5 py-1.5 text-xs text-[var(--ink-primary)]"
      />
    </NodeViewWrapper>
  );
}

export const SceneBeatExtension = SceneBeatNodeSchema.extend<SceneBeatExtensionOptions>({
  addOptions() {
    return {
      onDraftBeat: undefined,
      getWorldPoints: undefined,
    };
  },

  addNodeView() {
    return ReactNodeViewRenderer(SceneBeatNodeView, {
      stopEvent({ event }) {
        const target = event.target as HTMLElement | null;
        return Boolean(target?.closest("input, textarea, select, button"));
      },
      ignoreMutation() {
        return true;
      },
    });
  },
});
