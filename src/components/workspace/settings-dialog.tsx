"use client";

import { StudioDialog } from "../studio-dialog.tsx";
import { useWorkspaceLayout, type EditorFontFamily, type WorkspaceTheme } from "./layout-store.tsx";

const THEMES: ReadonlyArray<{ id: WorkspaceTheme; label: string; desc: string; swatch: string; ink: string }> = [
  { id: "paper", label: "Paper", desc: "Warm daylight surface", swatch: "#FAF8F5", ink: "#1F1E1C" },
  { id: "charcoal", label: "Charcoal", desc: "Low-glare dark studio", swatch: "#161719", ink: "#E6E4DF" },
  { id: "sepia", label: "Sepia", desc: "Warm print tone", swatch: "#F4ECD8", ink: "#2B251D" },
];

const FONTS: ReadonlyArray<{ id: EditorFontFamily; label: string; sample: string }> = [
  { id: "serif", label: "Literary Serif", sample: "Literata / Newsreader / Georgia" },
  { id: "sans", label: "Editorial Sans", sample: "Inter / System UI" },
  { id: "mono", label: "Typewriter Mono", sample: "JetBrains Mono / Consolas" },
];

export function SettingsDialog() {
  const layout = useWorkspaceLayout();
  if (!layout.state.settingsOpen) return null;

  const { theme, typography } = layout.state;

  return (
    <StudioDialog title="Studio Appearance & Typography" onClose={() => layout.setSettingsOpen(false)}>
      <div className="space-y-5" data-testid="studio-settings-panel">
        <section className="space-y-2.5">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--ink-muted)]">Color Theme</h3>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            {THEMES.map((item) => (
              <button
                key={item.id}
                type="button"
                data-testid={`theme-option-${item.id}`}
                aria-pressed={theme === item.id}
                onClick={() => layout.setTheme(item.id)}
                className="studio-theme-card"
                data-active={theme === item.id || undefined}
              >
                <span
                  aria-hidden="true"
                  className="flex size-7 items-center justify-center rounded-md border border-black/15 text-xs font-serif font-semibold"
                  style={{ backgroundColor: item.swatch, color: item.ink }}
                >
                  Aa
                </span>
                <span className="text-left">
                  <span className="block text-sm font-semibold">{item.label}</span>
                  <span className="block text-xs text-[var(--ink-muted)]">{item.desc}</span>
                </span>
              </button>
            ))}
          </div>
        </section>

        <section className="space-y-3 border-t border-[var(--border-subtle)] pt-4">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
              Manuscript Typography
            </h3>
            <button type="button" onClick={layout.resetTypography} className="studio-secondary min-h-7 px-2.5 text-xs">
              Reset defaults
            </button>
          </div>

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            {FONTS.map((font) => (
              <button
                key={font.id}
                type="button"
                data-testid={`font-option-${font.id}`}
                aria-pressed={typography.fontFamily === font.id}
                onClick={() => layout.setTypography({ fontFamily: font.id })}
                className="studio-theme-card"
                data-active={typography.fontFamily === font.id || undefined}
              >
                <span className="text-left">
                  <span className="block text-sm font-semibold">{font.label}</span>
                  <span className="block text-[11px] text-[var(--ink-muted)]">{font.sample}</span>
                </span>
              </button>
            ))}
          </div>

          <div className="grid grid-cols-1 gap-3 pt-1 sm:grid-cols-3">
            <label className="flex flex-col gap-1 text-xs font-medium text-[var(--ink-secondary)]">
              <span>Font size: {typography.fontSize}px</span>
              <input
                type="range"
                min={15}
                max={22}
                step={1}
                aria-label="Editor font size"
                value={typography.fontSize}
                onChange={(e) => layout.setTypography({ fontSize: Number(e.target.value) })}
              />
            </label>

            <label className="flex flex-col gap-1 text-xs font-medium text-[var(--ink-secondary)]">
              <span>Line height: {typography.lineHeight.toFixed(2)}</span>
              <input
                type="range"
                min={1.5}
                max={2.0}
                step={0.05}
                aria-label="Editor line height"
                value={typography.lineHeight}
                onChange={(e) => layout.setTypography({ lineHeight: Number(e.target.value) })}
              />
            </label>

            <label className="flex flex-col gap-1 text-xs font-medium text-[var(--ink-secondary)]">
              <span>Paragraph gap: {typography.paragraphSpacing.toFixed(2)}rem</span>
              <input
                type="range"
                min={0.4}
                max={1.8}
                step={0.05}
                aria-label="Editor paragraph spacing"
                value={typography.paragraphSpacing}
                onChange={(e) => layout.setTypography({ paragraphSpacing: Number(e.target.value) })}
              />
            </label>
          </div>
        </section>
      </div>
    </StudioDialog>
  );
}
