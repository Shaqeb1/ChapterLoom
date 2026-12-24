"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useReducer,
  useSyncExternalStore,
  type ReactNode,
} from "react";

export const WORKSPACE_VIEWS = ["home", "write", "plan", "notebook", "codex", "timeline", "insights", "review", "publish", "recovery"] as const;
export type WorkspaceView = (typeof WORKSPACE_VIEWS)[number];

export const INSPECTOR_TOOLS = [
  "context",
  "clipboard",
  "bible",
  "canon",
  "passages",
  "world",
  "updates",
  "continuity",
  "revisions",
  "snippets",
] as const;
export type InspectorTool = (typeof INSPECTOR_TOOLS)[number];

export type DockKind = "manuscript" | "reference";
export type WorkspaceTheme = "paper" | "charcoal" | "sepia";
export type EditorFontFamily = "serif" | "sans" | "mono";
export type CadenceMode = "draft_flow" | "audit";

export interface TypographySettings {
  fontFamily: EditorFontFamily;
  fontSize: number;
  lineHeight: number;
  paragraphSpacing: number;
}

export interface PersistedLayoutPreferences {
  pins: Record<DockKind, boolean>;
  theme: WorkspaceTheme;
  typography: TypographySettings;
  leftWidth: number;
  rightWidth: number;
  splitInspector: boolean;
  slotB: InspectorTool | null;
  highlightMentions?: boolean;
  cadenceMode?: CadenceMode;
}

export interface WorkspaceLayoutState {
  activeView: WorkspaceView;
  focusMode: boolean;
  pins: Record<DockKind, boolean>;
  collapsed: Record<DockKind, boolean>;
  peek: DockKind | null;
  toolByView: Record<WorkspaceView, InspectorTool>;
  splitInspector: boolean;
  slotB: InspectorTool | null;
  theme: WorkspaceTheme;
  typography: TypographySettings;
  leftWidth: number;
  rightWidth: number;
  commandPaletteOpen: boolean;
  settingsOpen: boolean;
  integrationsOpen: boolean;
  highlightMentions: boolean;
  cadenceMode: CadenceMode;
}

export type WorkspaceLayoutAction =
  | { type: "select_view"; view: WorkspaceView }
  | { type: "return_to_writing" }
  | { type: "toggle_focus" }
  | { type: "set_focus"; value: boolean }
  | { type: "toggle_dock"; dock: DockKind; wide: boolean }
  | { type: "toggle_pin"; dock: DockKind; wide: boolean }
  | { type: "close_dock"; dock: DockKind; wide: boolean }
  | { type: "show_reference"; tool?: InspectorTool; wide?: boolean }
  | { type: "set_slot_a"; tool: InspectorTool }
  | { type: "set_slot_b"; tool: InspectorTool | null }
  | { type: "toggle_split_inspector" }
  | { type: "set_theme"; theme: WorkspaceTheme }
  | { type: "cycle_theme" }
  | { type: "set_typography"; patch: Partial<TypographySettings> }
  | { type: "reset_typography" }
  | { type: "set_dock_width"; dock: DockKind; width: number }
  | { type: "set_command_palette"; open: boolean }
  | { type: "set_settings_open"; open: boolean }
  | { type: "set_integrations_open"; open: boolean }
  | { type: "toggle_highlight_mentions" }
  | { type: "set_cadence_mode"; mode: CadenceMode }
  | { type: "hydrate_preferences"; preferences: Partial<PersistedLayoutPreferences> };

export const LAYOUT_STORAGE_KEY = "novel-studio:workspace-layout:v2";
const LEGACY_PIN_KEY = "novel-studio:workspace-pins:v1";
const WIDE_DUAL_QUERY = "(min-width: 80rem)";
const WIDE_SINGLE_QUERY = "(min-width: 64rem)";

export const DEFAULT_TYPOGRAPHY: TypographySettings = {
  fontFamily: "serif",
  fontSize: 18,
  lineHeight: 1.75,
  paragraphSpacing: 0.85,
};

export const TOOLS_BY_VIEW: Record<WorkspaceView, readonly InspectorTool[]> = {
  home: ["context"],
  write: ["context", "clipboard", "bible", "continuity", "snippets", "revisions"],
  plan: ["world", "context", "bible", "snippets"],
  codex: ["bible", "canon", "passages", "snippets"],
  timeline: ["world", "context", "canon"],
  notebook: ["bible", "context"],
  insights: ["snippets", "continuity", "context"],
  review: ["updates", "continuity", "revisions"],
  publish: ["revisions", "continuity"],
  recovery: ["context", "revisions"],
};

export const DEFAULT_TOOL_BY_VIEW: Record<WorkspaceView, InspectorTool> = {
  home: "context",
  write: "context",
  plan: "world",
  codex: "bible",
  timeline: "world",
  notebook: "bible",
  insights: "snippets",
  review: "updates",
  publish: "revisions",
  recovery: "context",
};

export const INITIAL_LAYOUT_STATE: WorkspaceLayoutState = {
  activeView: "write",
  focusMode: false,
  pins: { manuscript: true, reference: false },
  collapsed: { manuscript: false, reference: false },
  peek: null,
  toolByView: { ...DEFAULT_TOOL_BY_VIEW },
  splitInspector: false,
  slotB: "continuity",
  theme: "paper",
  typography: { ...DEFAULT_TYPOGRAPHY },
  leftWidth: 252,
  rightWidth: 360,
  commandPaletteOpen: false,
  settingsOpen: false,
  integrationsOpen: false,
  highlightMentions: true,
  cadenceMode: "draft_flow",
};

function clampNumber(value: unknown, min: number, max: number, fallback: number, step = 1): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  const clamped = Math.min(max, Math.max(min, value));
  return Math.round(clamped / step) * step;
}

export function clampTypography(input: Partial<TypographySettings> | undefined, base = DEFAULT_TYPOGRAPHY): TypographySettings {
  const fontFamily =
    input?.fontFamily === "serif" || input?.fontFamily === "sans" || input?.fontFamily === "mono"
      ? input.fontFamily
      : base.fontFamily;
  return {
    fontFamily,
    fontSize: clampNumber(input?.fontSize, 15, 22, base.fontSize, 1),
    lineHeight: Number(clampNumber(input?.lineHeight, 1.5, 2.0, base.lineHeight, 0.05).toFixed(2)),
    paragraphSpacing: Number(clampNumber(input?.paragraphSpacing, 0.4, 1.8, base.paragraphSpacing, 0.05).toFixed(2)),
  };
}

export function normalizeTheme(value: unknown, fallback: WorkspaceTheme = "paper"): WorkspaceTheme {
  return value === "paper" || value === "charcoal" || value === "sepia" ? value : fallback;
}

export function isInspectorTool(value: unknown): value is InspectorTool {
  return typeof value === "string" && (INSPECTOR_TOOLS as readonly string[]).includes(value);
}

export function deriveDockFlags(
  state: WorkspaceLayoutState,
  capabilities: { canPinLeft: boolean; canPinRight: boolean; wide: boolean },
) {
  const manuscriptMain = state.activeView === "plan";
  const referenceMain = state.activeView === "codex" || state.activeView === "review";
  const timelineMain = state.activeView === "timeline";
  const insightsMain = state.activeView === "insights";
  const recoveryMain = state.activeView === "recovery";

  const manuscriptPinned =
    state.activeView !== "home" &&
    !state.focusMode &&
    capabilities.canPinLeft &&
    !manuscriptMain &&
    state.pins.manuscript &&
    !state.collapsed.manuscript;

  const referencePinned =
    state.activeView !== "home" &&
    !state.focusMode &&
    capabilities.canPinRight &&
    !referenceMain &&
    !timelineMain &&
    state.activeView !== "publish" &&
    state.activeView !== "notebook" &&
    !insightsMain &&
    !recoveryMain &&
    state.pins.reference &&
    !state.collapsed.reference;

  const sheet: DockKind | null =
    state.focusMode ||
    (state.peek === "manuscript" && (manuscriptMain || manuscriptPinned)) ||
    (state.peek === "reference" && (referenceMain || referencePinned))
      ? null
      : state.peek;

  const activeSlotA = state.toolByView[state.activeView];
  const activeSlotB =
    state.splitInspector && state.slotB && state.slotB !== activeSlotA
      ? state.slotB
      : state.splitInspector
        ? INSPECTOR_TOOLS.find((tool) => tool !== activeSlotA) ?? null
        : null;

  return {
    manuscriptMain,
    referenceMain,
    timelineMain,
    insightsMain,
    recoveryMain,
    manuscriptPinned,
    referencePinned,
    sheet,
    activeSlotA,
    activeSlotB,
  };
}

export function layoutReducer(state: WorkspaceLayoutState, action: WorkspaceLayoutAction): WorkspaceLayoutState {
  switch (action.type) {
    case "select_view":
      return {
        ...state,
        activeView: action.view,
        focusMode: false,
        peek: null,
      };
    case "return_to_writing":
      return {
        ...state,
        activeView: "write",
        peek: null,
      };
    case "toggle_focus":
      return {
        ...state,
        activeView: state.activeView === "home" ? "write" : state.activeView,
        focusMode: !state.focusMode,
        peek: null,
      };
    case "set_focus":
      return {
        ...state,
        focusMode: action.value,
        peek: null,
      };
    case "toggle_dock": {
      if (action.wide && state.pins[action.dock]) {
        return {
          ...state,
          collapsed: { ...state.collapsed, [action.dock]: !state.collapsed[action.dock] },
          peek: null,
        };
      }
      return {
        ...state,
        peek: state.peek === action.dock ? null : action.dock,
      };
    }
    case "toggle_pin": {
      if (!action.wide) {
        return state;
      }
      const nextPinned = !state.pins[action.dock];
      return {
        ...state,
        pins: { ...state.pins, [action.dock]: nextPinned },
        collapsed: { ...state.collapsed, [action.dock]: false },
        peek: nextPinned ? null : action.dock,
      };
    }
    case "close_dock": {
      if (action.wide && state.pins[action.dock] && !state.collapsed[action.dock]) {
        return {
          ...state,
          collapsed: { ...state.collapsed, [action.dock]: true },
          peek: null,
        };
      }
      return {
        ...state,
        peek: state.peek === action.dock ? null : state.peek,
      };
    }
    case "show_reference": {
      const nextView =
        state.activeView === "home" || state.activeView === "timeline" || state.activeView === "recovery"
          ? "write"
          : state.activeView;
      const nextToolByView = action.tool
        ? { ...state.toolByView, [nextView]: action.tool }
        : state.toolByView;
      const referenceMain = nextView === "codex" || nextView === "review";
      const canPinInView =
        Boolean(action.wide) &&
        state.pins.reference &&
        !referenceMain &&
        nextView !== "insights" &&
        nextView !== "publish" &&
        nextView !== "notebook";
      return {
        ...state,
        activeView: nextView,
        focusMode: false,
        collapsed: { ...state.collapsed, reference: false },
        toolByView: nextToolByView,
        peek: referenceMain || canPinInView ? null : "reference",
      };
    }
    case "set_slot_a":
      return {
        ...state,
        toolByView: { ...state.toolByView, [state.activeView]: action.tool },
      };
    case "set_slot_b": {
      const activeA = state.toolByView[state.activeView];
      const nextB = action.tool === activeA ? null : action.tool;
      return {
        ...state,
        slotB: nextB,
        splitInspector: nextB !== null ? true : state.splitInspector,
      };
    }
    case "toggle_split_inspector": {
      const nextSplit = !state.splitInspector;
      const activeA = state.toolByView[state.activeView];
      const fallbackB = INSPECTOR_TOOLS.find((t) => t !== activeA) ?? "continuity";
      return {
        ...state,
        splitInspector: nextSplit,
        slotB: nextSplit ? (state.slotB && state.slotB !== activeA ? state.slotB : fallbackB) : state.slotB,
      };
    }
    case "set_theme":
      return { ...state, theme: action.theme };
    case "cycle_theme": {
      const order: WorkspaceTheme[] = ["paper", "charcoal", "sepia"];
      const idx = order.indexOf(state.theme);
      return { ...state, theme: order[(idx + 1) % order.length] };
    }
    case "set_typography":
      return {
        ...state,
        typography: clampTypography({ ...state.typography, ...action.patch }, state.typography),
      };
    case "reset_typography":
      return { ...state, typography: { ...DEFAULT_TYPOGRAPHY } };
    case "set_dock_width":
      if (action.dock === "manuscript") {
        return { ...state, leftWidth: clampNumber(action.width, 220, 360, state.leftWidth) };
      }
      return { ...state, rightWidth: clampNumber(action.width, 320, 480, state.rightWidth) };
    case "set_command_palette":
      return { ...state, commandPaletteOpen: action.open };
    case "set_settings_open":
      return { ...state, settingsOpen: action.open };
    case "set_integrations_open":
      return { ...state, integrationsOpen: action.open };
    case "toggle_highlight_mentions":
      return { ...state, highlightMentions: !state.highlightMentions };
    case "set_cadence_mode":
      return { ...state, cadenceMode: action.mode };
    case "hydrate_preferences": {
      const p = action.preferences;
      return {
        ...state,
        pins: p.pins
          ? {
              manuscript: typeof p.pins.manuscript === "boolean" ? p.pins.manuscript : state.pins.manuscript,
              reference: typeof p.pins.reference === "boolean" ? p.pins.reference : state.pins.reference,
            }
          : state.pins,
        theme: p.theme ? normalizeTheme(p.theme, state.theme) : state.theme,
        typography: p.typography ? clampTypography(p.typography, state.typography) : state.typography,
        leftWidth: p.leftWidth !== undefined ? clampNumber(p.leftWidth, 220, 360, state.leftWidth) : state.leftWidth,
        rightWidth:
          p.rightWidth !== undefined ? clampNumber(p.rightWidth, 320, 480, state.rightWidth) : state.rightWidth,
        splitInspector: typeof p.splitInspector === "boolean" ? p.splitInspector : state.splitInspector,
        slotB: p.slotB === null ? null : isInspectorTool(p.slotB) ? p.slotB : state.slotB,
        highlightMentions:
          typeof p.highlightMentions === "boolean" ? p.highlightMentions : state.highlightMentions,
        cadenceMode:
          p.cadenceMode === "draft_flow" || p.cadenceMode === "audit" ? p.cadenceMode : state.cadenceMode,
      };
    }
  }
}

export function extractPersistedPreferences(state: WorkspaceLayoutState): PersistedLayoutPreferences {
  return {
    pins: state.pins,
    theme: state.theme,
    typography: state.typography,
    leftWidth: state.leftWidth,
    rightWidth: state.rightWidth,
    splitInspector: state.splitInspector,
    slotB: state.slotB,
    highlightMentions: state.highlightMentions,
    cadenceMode: state.cadenceMode,
  };
}

function subscribeMedia(query: string) {
  return (onChange: () => void) => {
    const media = window.matchMedia(query);
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  };
}

export interface WorkspaceLayoutContextValue {
  state: WorkspaceLayoutState;
  activeView: WorkspaceView;
  focusMode: boolean;
  wide: boolean;
  canPinDual: boolean;
  pins: Record<DockKind, boolean>;
  sheet: DockKind | null;
  manuscriptMain: boolean;
  referenceMain: boolean;
  timelineMain: boolean;
  insightsMain: boolean;
  recoveryMain: boolean;
  manuscriptPinned: boolean;
  referencePinned: boolean;
  activeSlotA: InspectorTool;
  activeSlotB: InspectorTool | null;
  selectView: (view: WorkspaceView) => void;
  returnToWriting: () => void;
  toggleFocus: () => void;
  setFocus: (value: boolean) => void;
  toggleDock: (dock: DockKind) => void;
  togglePin: (dock: DockKind) => void;
  closeDock: (dock: DockKind) => void;
  showReference: (tool?: InspectorTool) => void;
  setSlotA: (tool: InspectorTool) => void;
  setSlotB: (tool: InspectorTool | null) => void;
  toggleSplitInspector: () => void;
  setTheme: (theme: WorkspaceTheme) => void;
  cycleTheme: () => void;
  setTypography: (patch: Partial<TypographySettings>) => void;
  resetTypography: () => void;
  setDockWidth: (dock: DockKind, width: number) => void;
  setCommandPaletteOpen: (open: boolean) => void;
  setSettingsOpen: (open: boolean) => void;
  setIntegrationsOpen: (open: boolean) => void;
  highlightMentions: boolean;
  toggleHighlightMentions: () => void;
  cadenceMode: CadenceMode;
  setCadenceMode: (mode: CadenceMode) => void;
}

const WorkspaceLayoutContext = createContext<WorkspaceLayoutContextValue | null>(null);

const startupLayout: WorkspaceLayoutState = { ...INITIAL_LAYOUT_STATE, activeView: "home" };

export function WorkspaceLayoutProvider({ children }: { children: ReactNode }) {
  const [state, dispatch] = useReducer(layoutReducer, startupLayout);

  const wideSingle = useSyncExternalStore(
    subscribeMedia(WIDE_SINGLE_QUERY),
    () => window.matchMedia(WIDE_SINGLE_QUERY).matches,
    () => false,
  );
  const wideDual = useSyncExternalStore(
    subscribeMedia(WIDE_DUAL_QUERY),
    () => window.matchMedia(WIDE_DUAL_QUERY).matches,
    () => false,
  );

  // Hydrate persisted preferences after SSR mount to avoid hydration mismatches.
  useEffect(() => {
    try {
      const savedRaw = window.localStorage.getItem(LAYOUT_STORAGE_KEY);
      if (savedRaw) {
        const parsed = JSON.parse(savedRaw) as Partial<PersistedLayoutPreferences>;
        if (parsed && typeof parsed === "object") {
          dispatch({ type: "hydrate_preferences", preferences: parsed });
          return;
        }
      }
      const legacyPinsRaw = window.localStorage.getItem(LEGACY_PIN_KEY);
      if (legacyPinsRaw) {
        const legacy = JSON.parse(legacyPinsRaw) as { manuscript?: unknown; reference?: unknown };
        if (legacy && typeof legacy.manuscript === "boolean" && typeof legacy.reference === "boolean") {
          dispatch({
            type: "hydrate_preferences",
            preferences: { pins: { manuscript: legacy.manuscript, reference: legacy.reference } },
          });
        }
      }
    } catch {
      // Layout preferences are optional when localStorage is unavailable.
    }
  }, []);

  const persisted = useMemo(() => extractPersistedPreferences(state), [
    state.pins,
    state.theme,
    state.typography,
    state.leftWidth,
    state.rightWidth,
    state.splitInspector,
    state.slotB,
    state.highlightMentions,
    state.cadenceMode,
  ]);

  useEffect(() => {
    try {
      window.localStorage.setItem(LAYOUT_STORAGE_KEY, JSON.stringify(persisted));
      window.localStorage.setItem(LEGACY_PIN_KEY, JSON.stringify(persisted.pins));
    } catch {
      // Keep session layout state if persistence fails.
    }
  }, [persisted]);

  useEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = state.theme;
    const fontMap: Record<EditorFontFamily, string> = {
      serif: '"Literata", "Newsreader", "Iowan Old Style", "Palatino Linotype", Georgia, serif',
      sans: '"Inter", "Segoe UI", system-ui, -apple-system, sans-serif',
      mono: '"JetBrains Mono", "Cascadia Code", "SFMono-Regular", Consolas, monospace',
    };
    root.style.setProperty("--editor-font-family", fontMap[state.typography.fontFamily]);
    root.style.setProperty("--editor-font-size", `${state.typography.fontSize}px`);
    root.style.setProperty("--editor-line-height", String(state.typography.lineHeight));
    root.style.setProperty("--editor-paragraph-spacing", `${state.typography.paragraphSpacing}rem`);
  }, [state.theme, state.typography]);

  const flags = useMemo(
    () =>
      deriveDockFlags(state, {
        canPinLeft: wideSingle,
        canPinRight: wideDual,
        wide: wideDual || wideSingle,
      }),
    [state, wideSingle, wideDual],
  );

  const selectView = useCallback((view: WorkspaceView) => dispatch({ type: "select_view", view }), []);
  const returnToWriting = useCallback(() => dispatch({ type: "return_to_writing" }), []);
  const toggleFocus = useCallback(() => dispatch({ type: "toggle_focus" }), []);
  const setFocus = useCallback((value: boolean) => dispatch({ type: "set_focus", value }), []);
  const toggleDock = useCallback(
    (dock: DockKind) =>
      dispatch({ type: "toggle_dock", dock, wide: dock === "manuscript" ? wideSingle : wideDual }),
    [wideSingle, wideDual],
  );
  const togglePin = useCallback(
    (dock: DockKind) =>
      dispatch({ type: "toggle_pin", dock, wide: dock === "manuscript" ? wideSingle : wideDual }),
    [wideSingle, wideDual],
  );
  const closeDock = useCallback(
    (dock: DockKind) =>
      dispatch({ type: "close_dock", dock, wide: dock === "manuscript" ? wideSingle : wideDual }),
    [wideSingle, wideDual],
  );
  const showReference = useCallback(
    (tool?: InspectorTool) => dispatch({ type: "show_reference", tool, wide: wideDual }),
    [wideDual],
  );
  const setSlotA = useCallback((tool: InspectorTool) => dispatch({ type: "set_slot_a", tool }), []);
  const setSlotB = useCallback((tool: InspectorTool | null) => dispatch({ type: "set_slot_b", tool }), []);
  const toggleSplitInspector = useCallback(() => dispatch({ type: "toggle_split_inspector" }), []);
  const setTheme = useCallback((theme: WorkspaceTheme) => dispatch({ type: "set_theme", theme }), []);
  const cycleTheme = useCallback(() => dispatch({ type: "cycle_theme" }), []);
  const setTypography = useCallback((patch: Partial<TypographySettings>) => dispatch({ type: "set_typography", patch }), []);
  const resetTypography = useCallback(() => dispatch({ type: "reset_typography" }), []);
  const setDockWidth = useCallback((dock: DockKind, width: number) => dispatch({ type: "set_dock_width", dock, width }), []);
  const setCommandPaletteOpen = useCallback((open: boolean) => dispatch({ type: "set_command_palette", open }), []);
  const setSettingsOpen = useCallback((open: boolean) => dispatch({ type: "set_settings_open", open }), []);
  const setIntegrationsOpen = useCallback((open: boolean) => dispatch({ type: "set_integrations_open", open }), []);
  const toggleHighlightMentions = useCallback(() => dispatch({ type: "toggle_highlight_mentions" }), []);
  const setCadenceMode = useCallback((mode: CadenceMode) => dispatch({ type: "set_cadence_mode", mode }), []);

  const value = useMemo<WorkspaceLayoutContextValue>(
    () => ({
      state,
      activeView: state.activeView,
      focusMode: state.focusMode,
      wide: wideSingle,
      canPinDual: wideDual,
      pins: state.pins,
      sheet: flags.sheet,
      manuscriptMain: flags.manuscriptMain,
      referenceMain: flags.referenceMain,
      timelineMain: flags.timelineMain,
      insightsMain: flags.insightsMain,
      recoveryMain: flags.recoveryMain,
      manuscriptPinned: flags.manuscriptPinned,
      referencePinned: flags.referencePinned,
      activeSlotA: flags.activeSlotA,
      activeSlotB: flags.activeSlotB,
      highlightMentions: state.highlightMentions,
      cadenceMode: state.cadenceMode,
      selectView,
      returnToWriting,
      toggleFocus,
      setFocus,
      toggleDock,
      togglePin,
      closeDock,
      showReference,
      setSlotA,
      setSlotB,
      toggleSplitInspector,
      setTheme,
      cycleTheme,
      setTypography,
      resetTypography,
      setDockWidth,
      setCommandPaletteOpen,
      setSettingsOpen,
      setIntegrationsOpen,
      toggleHighlightMentions,
      setCadenceMode,
    }),
    [
      state,
      wideSingle,
      wideDual,
      flags,
      selectView,
      returnToWriting,
      toggleFocus,
      setFocus,
      toggleDock,
      togglePin,
      closeDock,
      showReference,
      setSlotA,
      setSlotB,
      toggleSplitInspector,
      setTheme,
      cycleTheme,
      setTypography,
      resetTypography,
      setDockWidth,
      setCommandPaletteOpen,
      setSettingsOpen,
      setIntegrationsOpen,
      toggleHighlightMentions,
      setCadenceMode,
    ],
  );

  return <WorkspaceLayoutContext.Provider value={value}>{children}</WorkspaceLayoutContext.Provider>;
}

export function useWorkspaceLayout(): WorkspaceLayoutContextValue {
  const ctx = useContext(WorkspaceLayoutContext);
  if (!ctx) {
    throw new Error("useWorkspaceLayout must be used inside WorkspaceLayoutProvider.");
  }
  return ctx;
}
