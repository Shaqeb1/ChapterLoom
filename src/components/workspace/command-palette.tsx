"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { CanonCatalog, CanonCatalogItem } from "../../services/canon-catalog-service.ts";
import { useWorkspaceLayout } from "./layout-store.tsx";
import { useManuscript } from "./manuscript-store.tsx";

export interface PaletteItem {
  id: string;
  category: "Scene" | "Chapter" | "Codex" | "World Time" | "Canon" | "Action";
  title: string;
  subtitle?: string;
  keywords?: string;
  run: () => void;
}

export function fuzzyMatchScore(rawQuery: string, rawTarget: string): number {
  const query = rawQuery.trim().toLowerCase();
  if (!query) return 1;
  const target = rawTarget.toLowerCase();

  const exactIdx = target.indexOf(query);
  if (exactIdx !== -1) {
    return 100 - Math.min(exactIdx, 40) + (exactIdx === 0 ? 25 : 0);
  }

  let qi = 0;
  let score = 0;
  let lastMatch = -1;
  for (let ti = 0; ti < target.length && qi < query.length; ti++) {
    if (target[ti] === query[qi]) {
      score += lastMatch === ti - 1 ? 6 : 2;
      lastMatch = ti;
      qi += 1;
    }
  }
  return qi === query.length ? score : -1;
}

export function filterPaletteItems<T extends { title: string; subtitle?: string; keywords?: string }>(
  items: readonly T[],
  query: string,
  limit = 24,
): T[] {
  const trimmed = query.trim();
  if (!trimmed) return items.slice(0, limit);
  return items
    .map((item) => {
      const hay = `${item.title} ${item.subtitle ?? ""} ${item.keywords ?? ""}`;
      return { item, score: fuzzyMatchScore(trimmed, hay) };
    })
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((entry) => entry.item);
}

export function CommandPalette() {
  const layout = useWorkspaceLayout();
  const manuscript = useManuscript();
  const open = layout.state.commandPaletteOpen;

  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const [canonCache, setCanonCache] = useState<{ projectId: string; epoch: number; items: CanonCatalogItem[] } | null>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const {
    tree,
    entities,
    worldTimePoints,
    selectedScene,
    csrfToken,
    handleSelectScene,
    handleCreateScene,
  } = manuscript;

  const projectId = tree?.project.id ?? null;
  const epoch = tree?.contextEpoch ?? 0;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open) {
      if (!dialog.open) dialog.showModal();
      setQuery("");
      setActiveIndex(0);
      requestAnimationFrame(() => inputRef.current?.focus());
    } else if (dialog.open) {
      dialog.close();
    }
  }, [open]);

  // Lazily load canon assertions when Command Palette opens so canon search stays fresh & CSRF-authenticated.
  useEffect(() => {
    if (!open || !projectId || !csrfToken) return;
    if (canonCache && canonCache.projectId === projectId && canonCache.epoch === epoch) return;
    const controller = new AbortController();
    fetch(`/api/v1/canon?projectId=${encodeURIComponent(projectId)}`, {
      headers: { "X-CSRF-Token": csrfToken },
      cache: "no-store",
      signal: controller.signal,
    })
      .then(async (res) => (res.ok ? ((await res.json()) as CanonCatalog) : null))
      .then((catalog) => {
        if (!controller.signal.aborted && catalog) {
          setCanonCache({ projectId, epoch, items: catalog.items });
        }
      })
      .catch(() => {});
    return () => controller.abort();
  }, [open, projectId, epoch, csrfToken, canonCache]);

  const allItems = useMemo<PaletteItem[]>(() => {
    const list: PaletteItem[] = [];

    if (tree) {
      for (const book of tree.books) {
        for (const chapter of book.chapters) {
          list.push({
            id: `ch:${chapter.id}`,
            category: "Chapter",
            title: chapter.title,
            subtitle: book.title,
            run: () => {
              layout.selectView("plan");
            },
          });
          for (const scene of chapter.scenes) {
            list.push({
              id: `scn:${scene.id}`,
              category: "Scene",
              title: scene.title,
              subtitle: `${book.title} / ${chapter.title} · #${scene.seriesOrder ?? "?"} · ${scene.status}`,
              run: () => {
                void handleSelectScene(scene.id);
              },
            });
          }
        }
      }
    }

    for (const entity of entities) {
      list.push({
        id: `ent:${entity.id}`,
        category: "Codex",
        title: entity.authorLabel,
        subtitle: entity.kind,
        run: () => {
          layout.selectView("codex");
          layout.setSlotA("bible");
        },
      });
    }

    for (const pt of worldTimePoints) {
      list.push({
        id: `wtp:${pt.id}`,
        category: "World Time",
        title: pt.label,
        subtitle: `World ordinal #${pt.ordinal}`,
        run: () => {
          layout.selectView("timeline");
        },
      });
    }

    if (canonCache && canonCache.projectId === projectId) {
      for (const item of canonCache.items) {
        const text = Object.values(item.fact.value).filter(Boolean).join(" · ") || item.fact.predicate;
        list.push({
          id: `canon:${item.logicalId}`,
          category: "Canon",
          title: text || item.fact.kind,
          subtitle: `${item.fact.kind} · ${item.fact.audience} · v${item.versionNo}`,
          keywords: item.fact.predicate,
          run: () => {
            layout.selectView("codex");
            layout.setSlotA("canon");
          },
        });
      }
    }

    const activeChapterId =
      selectedScene?.scene.chapterId ?? tree?.books[0]?.chapters[0]?.id ?? null;

    list.push(
      {
        id: "act:focus",
        category: "Action",
        title: layout.focusMode ? "Exit Focus Mode" : "Toggle Focus Mode",
        subtitle: "Ctrl/Cmd + Shift + F",
        run: () => layout.toggleFocus(),
      },
      {
        id: "act:spoiler-shield",
        category: "Action",
        title: "Open Spoiler Shield / Context Inspector",
        subtitle: "Inspect POV & reader-safe context",
        run: () => layout.showReference("context"),
      },
      {
        id: "act:cowriter",
        category: "Action",
        title: "Open Co-writer",
        subtitle: "Draft, revise, or brainstorm",
        run: () => layout.showReference("clipboard"),
      },
      {
        id: "act:continuity",
        category: "Action",
        title: "Open Continuity Health",
        subtitle: "Review stale canon, passages & diagnostics",
        run: () => layout.showReference("continuity"),
      },
      ...(activeChapterId
        ? [
            {
              id: "act:new-scene",
              category: "Action" as const,
              title: "New Scene in Current Chapter",
              subtitle: "Creates a new scene and opens it in Write",
              run: () => {
                const count = tree?.books.flatMap((b) => b.chapters).find((c) => c.id === activeChapterId)?.scenes.length ?? 0;
                void handleCreateScene(activeChapterId, `Scene ${count + 1}`);
              },
            },
          ]
        : []),
      {
        id: "act:recovery",
        category: "Action",
        title: "Create Backup / Open Recovery",
        subtitle: "Exports, SQLite backups, restore & MCP integrations",
        run: () => layout.selectView("recovery"),
      },
      {
        id: "act:settings",
        category: "Action",
        title: "Typography & Theme Settings",
        subtitle: "Font family, size, spacing, Paper / Charcoal / Sepia",
        run: () => layout.setSettingsOpen(true),
      },
      {
        id: "act:theme-paper",
        category: "Action",
        title: "Switch Theme: Paper",
        subtitle: "Warm daylight surface",
        run: () => layout.setTheme("paper"),
      },
      {
        id: "act:theme-charcoal",
        category: "Action",
        title: "Switch Theme: Charcoal",
        subtitle: "Low-glare dark mode",
        run: () => layout.setTheme("charcoal"),
      },
      {
        id: "act:theme-sepia",
        category: "Action",
        title: "Switch Theme: Sepia",
        subtitle: "Warm print surface",
        run: () => layout.setTheme("sepia"),
      },
    );

    return list;
  }, [tree, entities, worldTimePoints, canonCache, projectId, selectedScene?.scene.chapterId, layout, handleSelectScene, handleCreateScene]);

  const results = useMemo(() => filterPaletteItems(allItems, query, 20), [allItems, query]);
  const clampedIndex = results.length > 0 ? Math.min(activeIndex, results.length - 1) : 0;

  function execute(item: PaletteItem | undefined) {
    if (!item) return;
    layout.setCommandPaletteOpen(false);
    item.run();
  }

  return (
    <dialog
      ref={dialogRef}
      aria-label="Command Palette"
      data-testid="command-palette-dialog"
      onCancel={(event) => {
        event.preventDefault();
        layout.setCommandPaletteOpen(false);
      }}
      onClick={(event) => {
        if (event.target === dialogRef.current) {
          layout.setCommandPaletteOpen(false);
        }
      }}
      className="studio-palette-dialog"
    >
      <div className="studio-palette-box">
        <div className="studio-palette-input-row">
          <input
            ref={inputRef}
            type="search"
            role="combobox"
            aria-label="Jump to scene, codex entry, or action"
            aria-expanded="true"
            aria-controls="command-palette-list"
            placeholder="Jump to scene, codex entry, world time, or command..."
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActiveIndex(0);
            }}
            onKeyDown={(event) => {
              if (event.key === "ArrowDown") {
                event.preventDefault();
                if (results.length > 0) setActiveIndex((i) => (i + 1) % results.length);
              } else if (event.key === "ArrowUp") {
                event.preventDefault();
                if (results.length > 0) setActiveIndex((i) => (i - 1 + results.length) % results.length);
              } else if (event.key === "Enter") {
                event.preventDefault();
                execute(results[clampedIndex]);
              } else if (event.key === "Escape") {
                event.preventDefault();
                layout.setCommandPaletteOpen(false);
              }
            }}
            className="studio-palette-input"
          />
          <button
            type="button"
            onClick={() => layout.setCommandPaletteOpen(false)}
            className="studio-secondary min-h-8 px-2.5 text-xs"
          >
            Esc
          </button>
        </div>

        <ul
          id="command-palette-list"
          role="listbox"
          aria-label="Command palette results"
          className="studio-palette-list"
        >
          {results.length === 0 ? (
            <li className="px-3 py-6 text-center text-xs text-[var(--ink-muted)]">
              No matching scenes, entries, or commands.
            </li>
          ) : (
            results.map((item, idx) => (
              <li key={item.id} role="option" aria-selected={idx === clampedIndex}>
                <button
                  type="button"
                  data-active={idx === clampedIndex || undefined}
                  onMouseEnter={() => setActiveIndex(idx)}
                  onClick={() => execute(item)}
                  className="studio-palette-row"
                >
                  <span className="studio-palette-cat">{item.category}</span>
                  <span className="min-w-0 flex-1 truncate font-medium">{item.title}</span>
                  {item.subtitle && (
                    <span className="max-w-52 truncate text-xs text-[var(--ink-muted)]">{item.subtitle}</span>
                  )}
                </button>
              </li>
            ))
          )}
        </ul>
      </div>
    </dialog>
  );
}
