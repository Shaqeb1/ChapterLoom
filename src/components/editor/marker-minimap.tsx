"use client";

import type { Editor } from "@tiptap/core";
import { collectAuthorMarkers, MARKER_META } from "./marker-extension.ts";

export function MarkerMinimap({
  editor,
  revisionTick,
}: {
  editor: Editor | null;
  revisionTick: number;
}) {
  // revisionTick forces re-scan whenever document updates cleanly.
  void revisionTick;
  const markers = collectAuthorMarkers(editor);
  if (markers.length === 0) return null;

  function jumpTo(from: number, to: number) {
    if (!editor) return;
    editor.chain().focus().setTextSelection({ from, to }).scrollIntoView().run();
  }

  return (
    <aside
      aria-label="Author marker minimap"
      data-testid="marker-minimap"
      className="studio-marker-minimap"
    >
      <div className="studio-marker-track" aria-hidden="true" />
      {markers.map((marker) => {
        const meta = MARKER_META[marker.category];
        const title = `${meta.label}${marker.note ? `: ${marker.note}` : ""} — "${marker.excerpt}"`;
        return (
          <button
            key={marker.key}
            type="button"
            data-testid={`marker-tick-${marker.category}`}
            title={title}
            aria-label={title}
            onClick={() => jumpTo(marker.from, marker.to)}
            style={{ top: `${Math.round(marker.ratio * 100)}%` }}
            className={`studio-marker-tick ${meta.badgeClass}`}
          />
        );
      })}
    </aside>
  );
}
