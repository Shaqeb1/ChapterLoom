import { describe, expect, it } from "vitest";
import {
  DEFAULT_TYPOGRAPHY,
  INITIAL_LAYOUT_STATE,
  clampTypography,
  deriveDockFlags,
  extractPersistedPreferences,
  layoutReducer,
} from "../src/components/workspace/layout-store.tsx";
import { filterPaletteItems, fuzzyMatchScore } from "../src/components/workspace/command-palette.tsx";

describe("workspace layout store and command palette", () => {
  it("clamps typography preferences within editorial bounds", () => {
    const clamped = clampTypography({
      fontFamily: "mono",
      fontSize: 99,
      lineHeight: 0.5,
      paragraphSpacing: 5,
    });
    expect(clamped).toEqual({
      fontFamily: "mono",
      fontSize: 22,
      lineHeight: 1.5,
      paragraphSpacing: 1.8,
    });

    const reset = layoutReducer(
      layoutReducer(INITIAL_LAYOUT_STATE, {
        type: "set_typography",
        patch: { fontFamily: "sans", fontSize: 20 },
      }),
      { type: "reset_typography" },
    );
    expect(reset.typography).toEqual(DEFAULT_TYPOGRAPHY);
  });

  it("cycles themes cleanly and preserves focus mode & split inspector invariants", () => {
    const charcoal = layoutReducer(INITIAL_LAYOUT_STATE, { type: "cycle_theme" });
    expect(charcoal.theme).toBe("charcoal");
    const sepia = layoutReducer(charcoal, { type: "cycle_theme" });
    expect(sepia.theme).toBe("sepia");
    const paper = layoutReducer(sepia, { type: "cycle_theme" });
    expect(paper.theme).toBe("paper");

    const split = layoutReducer(INITIAL_LAYOUT_STATE, { type: "toggle_split_inspector" });
    expect(split.splitInspector).toBe(true);
    expect(split.slotB).toBe("continuity");

    // Choosing the same tool as slot A for slot B clears slot B rather than duplicating panels
    const clearedB = layoutReducer(split, { type: "set_slot_b", tool: "context" });
    expect(clearedB.slotB).toBeNull();

    const focused = layoutReducer(split, { type: "toggle_focus" });
    expect(focused.focusMode).toBe(true);
    const flags = deriveDockFlags(focused, { canPinLeft: true, canPinRight: true, wide: true });
    expect(flags.manuscriptPinned).toBe(false);
    expect(flags.referencePinned).toBe(false);
    expect(flags.sheet).toBeNull();
  });

  it("clamps dock widths and extracts serializable layout preferences", () => {
    let state = layoutReducer(INITIAL_LAYOUT_STATE, {
      type: "set_dock_width",
      dock: "manuscript",
      width: 50,
    });
    state = layoutReducer(state, {
      type: "set_dock_width",
      dock: "reference",
      width: 900,
    });
    state = layoutReducer(state, { type: "set_theme", theme: "sepia" });

    const persisted = extractPersistedPreferences(state);
    expect(persisted.leftWidth).toBe(220);
    expect(persisted.rightWidth).toBe(480);
    expect(persisted.theme).toBe("sepia");

    const rehydrated = layoutReducer(INITIAL_LAYOUT_STATE, {
      type: "hydrate_preferences",
      preferences: persisted,
    });
    expect(rehydrated.leftWidth).toBe(220);
    expect(rehydrated.rightWidth).toBe(480);
    expect(rehydrated.theme).toBe("sepia");
  });

  it("ranks exact and fuzzy palette matches deterministically", () => {
    expect(fuzzyMatchScore("harbor", "Harbor Ambush")).toBeGreaterThan(
      fuzzyMatchScore("hrb", "Harbor Ambush"),
    );
    expect(fuzzyMatchScore("zzz", "Harbor Ambush")).toBe(-1);

    const results = filterPaletteItems(
      [
        { title: "Dockyard Interrogation", subtitle: "Chapter 2", keywords: "scene" },
        { title: "Harbor Ambush", subtitle: "Chapter 1", keywords: "climax" },
        { title: "Captain Mara", subtitle: "Character", keywords: "pov" },
      ],
      "harb",
    );
    expect(results.map((item) => item.title)).toEqual(["Harbor Ambush"]);
  });
});
