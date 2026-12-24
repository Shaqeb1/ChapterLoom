"use client";

import { useEffect, useId, useRef, type ReactNode } from "react";

export function StudioDialog({ title, onClose, children, wide = false }: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  wide?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const heading = useId();

  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);

  return (
    <dialog ref={ref} className="studio-dialog" data-wide={wide || undefined} aria-labelledby={heading}
      onKeyDown={event => event.stopPropagation()}
      onCancel={event => { event.preventDefault(); onClose(); }}>
      <div className="studio-library">
        <header className="studio-panel-head">
          <h2 id={heading}>{title}</h2>
          <button type="button" className="studio-secondary" onClick={onClose} autoFocus>Close</button>
        </header>
        {children}
      </div>
    </dialog>
  );
}
