"use client";

import { useId, useRef, useState } from "react";

export interface StudioAction {
  label: string;
  run: () => void;
  disabled?: boolean;
  pressed?: boolean;
  danger?: boolean;
}

export function StudioActionMenu({ label, caption, actions, disabled }: {
  label: string;
  caption?: string;
  actions: readonly StudioAction[];
  disabled?: boolean;
}) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);

  const items = () => Array.from(menu.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? []);

  function showMenu(last = false) {
    const anchor = trigger.current;
    const popup = menu.current;
    if (!anchor || !popup) return;
    popup.style.maxHeight = "";
    popup.showPopover({ source: anchor });
    const bounds = anchor.getBoundingClientRect();
    const edge = 8;
    const width = document.documentElement.clientWidth;
    const height = document.documentElement.clientHeight;
    popup.style.left = `${Math.max(edge, Math.min(bounds.right - popup.offsetWidth, width - popup.offsetWidth - edge))}px`;
    const top = bounds.bottom + 6 + popup.offsetHeight <= height - edge
      ? bounds.bottom + 6
      : Math.max(edge, bounds.top - popup.offsetHeight - 6);
    popup.style.top = `${top}px`;
    popup.style.maxHeight = `${height - top - edge}px`;
    const options = items();
    (last ? options.at(-1) : options[0])?.focus();
  }

  function closeMenu() {
    menu.current?.hidePopover();
    trigger.current?.focus();
  }

  return (
    <>
      <button ref={trigger} type="button" className="studio-action-trigger" aria-label={label}
        aria-haspopup="menu" aria-expanded={open} aria-controls={id} disabled={disabled}
        onClick={() => menu.current?.matches(":popover-open") ? closeMenu() : showMenu()}
        onKeyDown={event => {
          if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
          event.preventDefault();
          showMenu(event.key === "ArrowUp");
        }}>
        {caption ?? <span aria-hidden="true">⋯</span>}
      </button>
      <div ref={menu} id={id} className="studio-action-menu" popover="auto" role="menu" aria-label={label}
        onToggle={event => setOpen(event.currentTarget.matches(":popover-open"))}
        onBlur={event => {
          if (event.relatedTarget && event.relatedTarget !== trigger.current && !event.currentTarget.contains(event.relatedTarget)) {
            event.currentTarget.hidePopover();
          }
        }}
        onKeyDown={event => {
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            closeMenu();
            return;
          }
          if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
          event.preventDefault();
          event.stopPropagation();
          const options = items();
          const current = options.indexOf(document.activeElement as HTMLButtonElement);
          const next = event.key === "Home" ? 0 : event.key === "End" ? options.length - 1
            : (current + (event.key === "ArrowDown" ? 1 : -1) + options.length) % options.length;
          options[next]?.focus();
        }}>
        {actions.map(action => (
          <button key={action.label} type="button"
            role={action.pressed === undefined ? "menuitem" : "menuitemcheckbox"}
            aria-checked={action.pressed} disabled={action.disabled} data-danger={action.danger || undefined}
            tabIndex={-1} onClick={() => { closeMenu(); action.run(); }}>
            {action.label}
          </button>
        ))}
      </div>
    </>
  );
}
