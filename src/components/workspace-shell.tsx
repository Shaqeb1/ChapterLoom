"use client";

import { useEffect, useRef, type CSSProperties, type ReactNode } from "react";
import { useWorkspaceLayout, type DockKind } from "./workspace/layout-store.tsx";

const dockIds: Record<DockKind, string> = {
  manuscript: "workspace-manuscript",
  reference: "workspace-tools",
};

const dockNames: Record<DockKind, string> = {
  manuscript: "Manuscript",
  reference: "Inspector",
};

export function WorkspaceShell({
  home,
  header,
  rail,
  feedback,
  manuscript,
  writing,
  reference,
  timeline,
  publish,
  notebook,
  insights,
  recovery,
}: {
  home: ReactNode;
  header: ReactNode;
  rail: ReactNode;
  feedback: ReactNode;
  manuscript: ReactNode;
  writing: ReactNode;
  reference: ReactNode;
  timeline: ReactNode;
  publish?: ReactNode;
  notebook?: ReactNode;
  insights?: ReactNode;
  recovery: ReactNode;
}) {
  const layout = useWorkspaceLayout();
  const closeButton = useRef<HTMLButtonElement | null>(null);
  const previousSheet = useRef<DockKind | null>(null);
  const tabId = (view: typeof layout.activeView) => `workspace-mode-${view}`;

  useEffect(() => {
    const previous = previousSheet.current;
    previousSheet.current = layout.sheet;
    if (layout.sheet) closeButton.current?.focus();
    if (previous && !layout.sheet) {
      const trigger = document.getElementById(`workspace-toggle-${previous}`);
      (trigger ?? document.getElementById(tabId(layout.activeView)))?.focus();
    }
  }, [layout.sheet, layout.activeView]);

  const gridStyle = {
    "--studio-left-width": `${layout.state.leftWidth}px`,
    "--studio-right-width": `${layout.state.rightWidth}px`,
  } as CSSProperties;

  function renderDock(kind: DockKind, main: boolean, pinned: boolean, content: ReactNode) {
    const overlay = layout.sheet === kind;
    const dockLabel = dockNames[kind];
    return (
      <section
        id={dockIds[kind]}
        className={`studio-dock studio-dock--${kind}`}
        data-placement={main ? "main" : overlay ? "sheet" : "dock"}
        hidden={!main && !pinned && !overlay}
        inert={Boolean(layout.sheet && !overlay)}
        role={overlay ? "dialog" : main ? "tabpanel" : undefined}
        aria-modal={overlay || undefined}
        aria-labelledby={main ? tabId(layout.activeView) : undefined}
        aria-label={main ? undefined : dockLabel}
        onKeyDown={(event) => {
          if (!overlay) return;
          if (event.key === "Escape" && !event.defaultPrevented) {
            event.preventDefault();
            layout.closeDock(kind);
          }
          if (event.key === "Tab" && !event.defaultPrevented) {
            const first = closeButton.current;
            const candidates = Array.from(
              event.currentTarget.querySelectorAll<HTMLElement>(
                'button, a[href], input, select, textarea, summary, [tabindex]',
              ),
            ).filter((node) => node.tabIndex >= 0 && !node.matches(":disabled") && node.getClientRects().length);
            const start = candidates[0] ?? first;
            const end = candidates.at(-1) ?? first;
            if (event.shiftKey && document.activeElement === start) {
              event.preventDefault();
              end?.focus();
            }
            if (!event.shiftKey && document.activeElement === end) {
              event.preventDefault();
              start?.focus();
            }
          }
        }}
      >
        {!main && (() => {
          const canPinDock = kind === "manuscript" ? layout.wide : layout.canPinDual;
          return (
            <div className="studio-dock-bar">
              <h2>{dockLabel}</h2>
              <button
                type="button"
                aria-pressed={canPinDock ? layout.pins[kind] : false}
                onClick={() => layout.togglePin(kind)}
                aria-label={`Pin ${dockLabel}`}
              >
                {canPinDock ? (layout.pins[kind] ? "Pinned" : "Pin") : "Pin (wide only)"}
              </button>
              <button
                ref={overlay ? closeButton : undefined}
                type="button"
                aria-label={`Close ${dockLabel}`}
                onClick={() => {
                  layout.closeDock(kind);
                  if (!overlay) document.getElementById(`workspace-toggle-${kind}`)?.focus();
                }}
              >
                ×
              </button>
            </div>
          );
        })()}
        <div className="studio-dock-content">{content}</div>
        {kind === "manuscript" && pinned && (
          <svg className="binder-hills" viewBox="0 0 300 180" fill="currentColor" aria-hidden="true">
            <defs>
              <path id="fir" d="M0 0 5 18 2 17 9 31 5 30 13 45 7 43 16 60 2 58 2 70H-2V58L-16 60 -7 43 -13 45 -5 30 -9 31 -2 17 -5 18Z" />
            </defs>
            <circle cx="197" cy="61" r="30" fill="#dfae67" opacity=".64"/>
            <path opacity=".16" d="M0 90 38 74 68 80 123 50 207 100 250 72 300 49V180H0Z"/>
            <path opacity=".25" d="M0 103 65 75 145 114 219 86 236 90 300 63V180H0Z"/>
            <path opacity=".4" d="M0 93Q76 106 159 142Q241 97 300 90V180H0Z"/>
            <path opacity=".6" d="M0 112Q135 149 180 156Q244 126 300 120V180H0Z"/>
            <path d="M0 131Q98 162 159 166T300 142V180H0Z"/>
            {[[8,58,1.35],[28,96,.81],[50,80,1.16],[70,112,.72],[92,131,.5],[104,118,.7],[243,132,.49],[260,108,.8],[280,118,.59],[297,86,1]].map(([x,y,k]) => (
              <use key={x} href="#fir" transform={`translate(${x} ${y}) scale(${k})`} />
            ))}
            <path d="M70 36q7 0 10 5 2-6 9-7M97 24q5 0 7 4 3-5 8-5M95 45q4 0 6 3 2-4 6-4" fill="none" stroke="currentColor" strokeWidth="1.5"/>
          </svg>
        )}
      </section>
    );
  }

  return (
    <div
      className="studio-shell"
      data-mode={layout.activeView}
      data-theme={layout.state.theme}
      data-focus={layout.focusMode ? "true" : "false"}
    >
      <header className="studio-header" inert={Boolean(layout.sheet)} hidden={layout.focusMode}>
        {header}
      </header>

      <div className="studio-workbench" style={gridStyle}>
        <div inert={Boolean(layout.sheet)} className="studio-rail-slot" hidden={layout.focusMode}>
          {rail}
        </div>

        <div className="studio-workspace-body">
          <div inert={Boolean(layout.sheet)}>{feedback}</div>

          <main
            className="studio-grid"
            data-manuscript={layout.manuscriptPinned}
            data-reference={layout.referencePinned}
          >
            {layout.activeView === "home" && (
              <section id="workspace-home" role="tabpanel" aria-labelledby={tabId("home")}>
                {home}
              </section>
            )}
            {renderDock("manuscript", layout.manuscriptMain, layout.manuscriptPinned, manuscript)}

            <div
              id="workspace-recovery-view"
              className="studio-center-panel"
              role="tabpanel"
              aria-labelledby={tabId("recovery")}
              hidden={layout.activeView !== "recovery"}
              inert={Boolean(layout.sheet)}
            >
              {recovery}
            </div>

            <div
              id="workspace-writing"
              className="studio-writing"
              role={layout.activeView === "write" ? "tabpanel" : undefined}
              aria-labelledby={layout.activeView === "write" ? tabId("write") : undefined}
              hidden={layout.activeView !== "write" && layout.activeView !== "recovery"}
              inert={Boolean(layout.sheet)}
            >
              {writing}
            </div>

            <div
              id="workspace-timeline"
              className="studio-center-panel"
              role="tabpanel"
              aria-labelledby={tabId("timeline")}
              hidden={layout.activeView !== "timeline"}
              inert={Boolean(layout.sheet)}
            >
              {timeline}
            </div>

            {layout.activeView === "publish" && (
              <div id="workspace-publish" className="studio-center-panel" role="tabpanel"
                aria-labelledby={tabId("publish")} inert={Boolean(layout.sheet)}>
                {publish}
              </div>
            )}
            <div id="workspace-notebook" className="studio-center-panel" role="tabpanel"
              aria-labelledby={tabId("notebook")} hidden={layout.activeView !== "notebook"} inert={Boolean(layout.sheet)}>
              {notebook}
            </div>
            <div
              id="workspace-insights"
              className="studio-center-panel"
              role="tabpanel"
              aria-labelledby={tabId("insights")}
              hidden={layout.activeView !== "insights"}
              inert={Boolean(layout.sheet)}
            >
              {insights}
            </div>

            {renderDock("reference", layout.referenceMain, layout.referencePinned, reference)}
          </main>
        </div>
      </div>

      {layout.sheet && (
        <div
          className="studio-backdrop"
          aria-hidden="true"
          onClick={() => layout.sheet && layout.closeDock(layout.sheet)}
        />
      )}
    </div>
  );
}
