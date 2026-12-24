"use client";

import { useEffect, useId, useRef, useState } from "react";

export function SceneActionDialog({ action, title, destinations, onClose, onConfirm }: {
  action: "move" | "archive";
  title: string;
  destinations: ReadonlyArray<{ id: string; label: string }>;
  onClose: () => void;
  onConfirm: (chapterId: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [destination, setDestination] = useState(destinations[0]?.id ?? "");
  const moving = action === "move";

  useEffect(() => {
    const node = dialog.current;
    node?.showModal();
    return () => node?.close();
  }, []);

  return (
    <dialog ref={dialog} className="studio-scene-dialog" aria-labelledby={titleId}
      onCancel={event => { event.preventDefault(); dialog.current?.close(); onClose(); }}>
      <form onSubmit={event => {
        event.preventDefault();
        dialog.current?.close();
        onConfirm(destination);
      }}>
        <h2 id={titleId}>{moving ? "Move scene" : "Archive scene"}</h2>
        <p>{moving
          ? `Move “${title}” to the start of another chapter. Its world time stays the same.`
          : `Archive “${title}”? You can restore it from Manuscript → Archive.`}</p>
        {moving && (
          <label>
            Destination chapter
            <select value={destination} onChange={event => setDestination(event.target.value)} required autoFocus>
              {destinations.map(chapter => <option key={chapter.id} value={chapter.id}>{chapter.label}</option>)}
            </select>
          </label>
        )}
        <div className="studio-scene-dialog-actions">
          <button type="button" className="studio-action-trigger" autoFocus={!moving}
            onClick={() => { dialog.current?.close(); onClose(); }}>Cancel</button>
          <button type="submit" data-danger={!moving || undefined}
            disabled={moving && !destination}>{moving ? "Move to chapter start" : "Archive scene"}</button>
        </div>
      </form>
    </dialog>
  );
}
