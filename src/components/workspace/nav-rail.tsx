"use client";

import type { ReactNode } from "react";
import { WORKSPACE_VIEWS, useWorkspaceLayout, type WorkspaceTheme, type WorkspaceView } from "./layout-store.tsx";

const VIEW_CONFIG: Record<WorkspaceView, { label: string; controlsId: string; icon: ReactNode }> = {
  home: {
    label: "Home",
    controlsId: "workspace-home",
    icon: (
      <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
        <path d="M2.5 8.5 10 2l7.5 6.5v9H12v-6H8v6H2.5Z" strokeLinejoin="round" />
      </svg>
    ),
  },
  write: {
    label: "Write",
    controlsId: "workspace-writing",
    icon: (
      <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" className="size-4" aria-hidden="true">
        <path d="M13.5 3.5a2.1 2.1 0 0 1 3 3L7 16l-4 1 1-4 9.5-9.5Z" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    ),
  },
  plan: {
    label: "Plan",
    controlsId: "workspace-manuscript",
    icon: (
      <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" className="size-4" aria-hidden="true">
        <rect x="3" y="3.5" width="5.5" height="5.5" rx="1.2" />
        <rect x="11.5" y="3.5" width="5.5" height="5.5" rx="1.2" />
        <rect x="3" y="11" width="5.5" height="5.5" rx="1.2" />
        <rect x="11.5" y="11" width="5.5" height="5.5" rx="1.2" />
      </svg>
    ),
  },
  notebook: {
    label: "Notebook",
    controlsId: "workspace-notebook",
    icon: (
      <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
        <rect x="4" y="2" width="13" height="16" rx="2"/>
        <path d="M2 6h4M2 10h4M2 14h4M9 7h5M9 10h4" strokeLinecap="round"/>
      </svg>
    ),
  },
  codex: {
    label: "Codex",
    controlsId: "workspace-tools",
    icon: (
      <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" className="size-4" aria-hidden="true">
        <path d="M4.5 4.2A1.7 1.7 0 0 1 6.2 2.5H16v14H6.2a1.7 1.7 0 0 0-1.7 1.7V4.2Z" strokeLinejoin="round" />
        <path d="M4.5 16.5A1.7 1.7 0 0 1 6.2 15H16" strokeLinecap="round" />
      </svg>
    ),
  },
  timeline: {
    label: "Timeline",
    controlsId: "workspace-timeline",
    icon: (
      <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" className="size-4" aria-hidden="true">
        <circle cx="10" cy="10" r="6.8" />
        <path d="M10 6.2V10l2.6 1.8" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    ),
  },
  insights: {
    label: "Insights",
    controlsId: "workspace-insights",
    icon: (
      <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" className="size-4" aria-hidden="true">
        <path d="M4 15.5V11m4 4.5V7m4 8.5V9.5m4 6V4.5" strokeLinecap="round" />
      </svg>
    ),
  },
  review: {
    label: "Review",
    controlsId: "workspace-tools",
    icon: (
      <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" className="size-4" aria-hidden="true">
        <path d="M4.5 10.5 8 14l7.5-8" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    ),
  },
  publish: {
    label: "Publish",
    controlsId: "workspace-publish",
    icon: (
      <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
        <path d="M3 8v9h14V8M10 12V2M6 6l4-4 4 4" strokeLinecap="round" strokeLinejoin="round"/>
      </svg>
    ),
  },
  recovery: {
    label: "Recovery",
    controlsId: "workspace-recovery-view",
    icon: (
      <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" className="size-4" aria-hidden="true">
        <path d="M10 2.8 4.2 5.2v4.6c0 3.7 2.4 6.5 5.8 7.5 3.4-1 5.8-3.8 5.8-7.5V5.2L10 2.8Z" strokeLinejoin="round" />
      </svg>
    ),
  },
};

const THEME_LABEL: Record<WorkspaceTheme, string> = {
  paper: "Paper",
  charcoal: "Charcoal",
  sepia: "Sepia",
};

export function NavRail() {
  const layout = useWorkspaceLayout();
  const tabId = (view: WorkspaceView) => `workspace-mode-${view}`;

  return (
    <nav
      aria-label="Studio navigation"
      data-testid="studio-nav-rail"
      className="studio-rail"
      hidden={layout.focusMode}
    >
      <div role="tablist" aria-label="Workspace views" className="studio-rail-tabs">
        {WORKSPACE_VIEWS.map((view, index) => {
          const cfg = VIEW_CONFIG[view];
          const selected = layout.activeView === view;
          return (
            <button
              key={view}
              id={tabId(view)}
              type="button"
              role="tab"
              data-mode={view}
              data-testid={`nav-rail-${view}`}
              aria-label={cfg.label}
              title={cfg.label}
              aria-selected={selected}
              aria-controls={cfg.controlsId}
              tabIndex={selected ? 0 : -1}
              onClick={() => layout.selectView(view)}
              onKeyDown={(event) => {
                const isNext = event.key === "ArrowDown" || event.key === "ArrowRight";
                const isPrev = event.key === "ArrowUp" || event.key === "ArrowLeft";
                if (!isNext && !isPrev && event.key !== "Home" && event.key !== "End") return;
                event.preventDefault();
                const nextIndex =
                  event.key === "Home"
                    ? 0
                    : event.key === "End"
                      ? WORKSPACE_VIEWS.length - 1
                      : (index + (isNext ? 1 : -1) + WORKSPACE_VIEWS.length) % WORKSPACE_VIEWS.length;
                const nextView = WORKSPACE_VIEWS[nextIndex];
                layout.selectView(nextView);
                document.getElementById(tabId(nextView))?.focus();
              }}
              className="studio-rail-btn"
            >
              {cfg.icon}
              <span className="studio-rail-label">{cfg.label}</span>
            </button>
          );
        })}
      </div>

      <div className="studio-rail-utilities">
        <button
          type="button"
          data-testid="nav-rail-command-palette"
          aria-label="Command Palette"
          title="Command Palette (Ctrl/Cmd+K)"
          onClick={() => layout.setCommandPaletteOpen(true)}
          className="studio-rail-btn"
        >
          <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" className="size-4" aria-hidden="true">
            <circle cx="9" cy="9" r="5" />
            <path d="m13 13 3.5 3.5" strokeLinecap="round" />
          </svg>
        </button>

        <button
          type="button"
          data-testid="nav-rail-theme"
          aria-label={`Theme: ${THEME_LABEL[layout.state.theme]}`}
          title={`Theme: ${THEME_LABEL[layout.state.theme]} (click to cycle)`}
          onClick={layout.cycleTheme}
          className="studio-rail-btn"
        >
          <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" className="size-4" aria-hidden="true">
            <path d="M10 3.2v1.4M10 15.4v1.4M4.8 4.8l1 1M14.2 14.2l1 1M3.2 10h1.4M15.4 10h1.4M4.8 15.2l1-1M14.2 5.8l1-1" strokeLinecap="round" />
            <circle cx="10" cy="10" r="3.1" />
          </svg>
        </button>

        <button
          type="button"
          data-testid="nav-rail-settings"
          aria-label="Studio Settings"
          title="Typography & Theme Settings"
          onClick={() => layout.setSettingsOpen(true)}
          className="studio-rail-btn"
        >
          <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" className="size-4" aria-hidden="true">
            <circle cx="10" cy="10" r="2.5" />
            <path d="M10 3.5v1.6M10 14.9v1.6M3.5 10h1.6M14.9 10h1.6M5.4 5.4l1.1 1.1M13.5 13.5l1.1 1.1M5.4 14.6l1.1-1.1M13.5 6.5l1.1-1.1" strokeLinecap="round" />
          </svg>
        </button>

        <button
          type="button"
          data-testid="nav-rail-focus"
          aria-label={layout.focusMode ? "Exit Focus Mode" : "Focus Mode"}
          aria-pressed={layout.focusMode}
          title="Focus Mode (Ctrl/Cmd+Shift+F)"
          onClick={layout.toggleFocus}
          className="studio-rail-btn"
        >
          <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" className="size-4" aria-hidden="true">
            <path d="M3.5 7.5V4.5a1 1 0 0 1 1-1h3M12.5 3.5h3a1 1 0 0 1 1 1v3M16.5 12.5v3a1 1 0 0 1-1 1h-3M7.5 16.5h-3a1 1 0 0 1-1-1v-3" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
      </div>
    </nav>
  );
}
