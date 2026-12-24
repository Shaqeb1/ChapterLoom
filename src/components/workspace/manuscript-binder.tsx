"use client";

import { useState } from "react";
import type { SceneStatus } from "../../domain/ids.ts";
import { StudioActionMenu } from "../studio-action-menu.tsx";
import { useEditorSession } from "./editor-session.tsx";
import { useManuscript } from "./manuscript-store.tsx";

const STATUS_DOT: Record<SceneStatus, string> = {
  outline: "bg-[#8a7c66]",
  drafting: "bg-[#4f7868]",
  revision: "bg-[#b08930]",
  locked: "bg-[#55618d]",
};

const COLOR_SWATCH: Record<string, string> = {
  amber: "#d4943a",
  sage: "#4c7a62",
  cobalt: "#486a9c",
  plum: "#7c5887",
  rose: "#a85762",
  slate: "#6b7280",
};

export function ManuscriptBinder() {
  const manuscript = useManuscript();
  const editorSession = useEditorSession();
  const [filterQuery, setFilterQuery] = useState("");

  const {
    tree,
    entities,
    selectedScene,
    busy,
    csrfToken,
    showArchiveDrawer,
    setShowArchiveDrawer,
    newBookTitle,
    setNewBookTitle,
    chapterTitles,
    setChapterTitles,
    sceneTitles,
    setSceneTitles,
    unarchiveChapterTargets,
    setUnarchiveChapterTargets,
    allChapters,
    orderActions,
    sceneActions,
    handleSelectScene,
    handleCreateBook,
    handleCreateChapter,
    handleCreateScene,
    handleInspectArchivedScene,
    handleUnarchiveScene,
  } = manuscript;

  const { autosaveSnapshot } = editorSession;
  let manuscriptWords = 0;
  for (const book of tree?.books ?? []) {
    for (const chapter of book.chapters) {
      for (const scene of chapter.scenes) manuscriptWords += scene.wordCount;
    }
  }
  const normalizedFilter = filterQuery.trim().toLowerCase();
  const povNameById = new Map(entities.map((ent) => [ent.id, ent.authorLabel]));

  return (
    <section aria-label="Manuscript hierarchy" className="studio-manuscript">
      <div className="mb-3 flex items-center justify-between gap-2">
        <span className="binder-total">{manuscriptWords.toLocaleString("en-US")} {manuscriptWords === 1 ? "word" : "words"}</span>
        {tree && (
          <button
            type="button"
            data-testid="toggle-archive-drawer"
            aria-expanded={showArchiveDrawer}
            onClick={() => setShowArchiveDrawer((v) => !v)}
            className="studio-chip-btn"
            data-active={showArchiveDrawer || undefined}
          >
            Archive ({tree.archived.scenes.length})
          </button>
        )}
      </div>

      {tree ? (
        <div className="space-y-3.5">
          <div className="flex items-center gap-1.5">
            <input
              type="search"
              aria-label="Filter binder scenes"
              placeholder="Find a scene…"
              value={filterQuery}
              onChange={(e) => setFilterQuery(e.target.value)}
              className="studio-field binder-filter"
            />
          </div>

          <div className="space-y-3">
            {tree.books.map((book, bookIdx) => (
              <div
                key={book.id}
                data-testid={`book-node-${book.id}`}
                className="studio-binder-book"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold uppercase tracking-wider text-[var(--ink-secondary)]">
                    {book.title}
                  </span>
                  <StudioActionMenu
                    label={`Book actions for ${book.title}`}
                    actions={orderActions(book.id, tree.project.id, book.title, bookIdx, tree.books.length)}
                  />
                </div>

                <div className="mt-2 space-y-2.5 border-l border-[var(--border-subtle)] pl-2.5">
                  {book.chapters.map((chapter, chapterIdx) => {
                    const visibleScenes = normalizedFilter
                      ? chapter.scenes.filter((sc) => sc.title.toLowerCase().includes(normalizedFilter))
                      : chapter.scenes;
                    if (normalizedFilter && visibleScenes.length === 0) return null;

                    return (
                      <div key={chapter.id} data-testid={`chapter-node-${chapter.id}`} className="space-y-1">
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <span className="font-medium text-[var(--ink-secondary)]">{chapter.title}</span>
                          <StudioActionMenu
                            label={`Chapter actions for ${chapter.title}`}
                            actions={orderActions(
                              chapter.id,
                              book.id,
                              chapter.title,
                              chapterIdx,
                              book.chapters.length,
                            )}
                          />
                        </div>

                        <ul className="space-y-0.5">
                          {visibleScenes.map((scene) => {
                            const sceneIdx = chapter.scenes.findIndex((s) => s.id === scene.id);
                            const isSelected = selectedScene?.scene.id === scene.id;
                            const swatchColor = scene.colorTag
                              ? (COLOR_SWATCH[scene.colorTag] ?? (scene.colorTag.startsWith("#") ? scene.colorTag : undefined))
                              : undefined;
                            return (
                              <li
                                key={scene.id}
                                data-testid={`scene-node-${scene.id}`}
                                className="studio-binder-scene"
                                data-selected={isSelected || undefined}
                              >
                                <button
                                  type="button"
                                  aria-current={isSelected ? "true" : undefined}
                                  onClick={() => void handleSelectScene(scene.id)}
                                  className="flex min-w-0 flex-1 items-center gap-2 text-left"
                                >
                                  <span
                                    data-testid={`series-order-${scene.id}`}
                                    className="studio-binder-order"
                                  >
                                    #{scene.seriesOrder}
                                  </span>
                                  <span
                                    aria-hidden="true"
                                    className={`size-1.5 shrink-0 rounded-full ${swatchColor ? "" : STATUS_DOT[scene.status]}`}
                                    style={swatchColor ? { backgroundColor: swatchColor } : undefined}
                                    title={`Status: ${scene.status}`}
                                  />
                                  <span className="min-w-0 flex-1 truncate">{scene.title}</span>
                                  {scene.povEntityId && povNameById.has(scene.povEntityId) && (
                                    <span className="shrink-0 rounded bg-[var(--surface-subtle)] px-1 text-[10px] text-[var(--ink-muted)]">
                                      {povNameById.get(scene.povEntityId)}
                                    </span>
                                  )}
                                  <span className="shrink-0 font-mono text-[10px] text-[var(--ink-muted)]">
                                    {scene.wordCount}w
                                  </span>
                                </button>
                                <StudioActionMenu
                                  label={`Scene actions for ${scene.title}`}
                                  actions={sceneActions(scene, sceneIdx, chapter.scenes.length, autosaveSnapshot)}
                                />
                              </li>
                            );
                          })}
                        </ul>

                        <details className="binder-add"><summary>＋ Add scene</summary><form
                          onSubmit={(e) => {
                            e.preventDefault();
                            e.currentTarget.closest("details")?.removeAttribute("open");
                            void handleCreateScene(chapter.id);
                          }}
                          className="flex gap-1.5 pt-1"
                        >
                          <input
                            type="text"
                            aria-label={`New scene in ${chapter.title}`}
                            placeholder="Add scene..."
                            value={sceneTitles[chapter.id] ?? ""}
                            onChange={(e) =>
                              setSceneTitles((prev) => ({ ...prev, [chapter.id]: e.target.value }))
                            }
                            className="studio-field min-h-7 min-w-0 flex-1 text-xs"
                          />
                          <button
                            type="submit"
                            disabled={
                              busy || !csrfToken || (sceneTitles[chapter.id] ?? "").trim().length === 0
                            }
                            className="studio-secondary min-h-7 shrink-0 px-2 text-xs"
                          >
                            Add Scene
                          </button>
                        </form></details>
                      </div>
                    );
                  })}

                  <details className="binder-add"><summary>＋ Add chapter</summary><form
                    onSubmit={(e) => {
                      e.preventDefault();
                      e.currentTarget.closest("details")?.removeAttribute("open");
                      void handleCreateChapter(book.id);
                    }}
                    className="flex gap-1.5 pt-1"
                  >
                    <input
                      type="text"
                      aria-label={`New chapter in ${book.title}`}
                      placeholder="Add chapter..."
                      value={chapterTitles[book.id] ?? ""}
                      onChange={(e) =>
                        setChapterTitles((prev) => ({ ...prev, [book.id]: e.target.value }))
                      }
                      className="studio-field min-h-7 min-w-0 flex-1 text-xs"
                    />
                    <button
                      type="submit"
                      disabled={busy || !csrfToken || (chapterTitles[book.id] ?? "").trim().length === 0}
                      className="studio-secondary min-h-7 shrink-0 px-2 text-xs"
                    >
                      Add Chapter
                    </button>
                  </form></details>
                </div>
              </div>
            ))}
          </div>

          <details className="binder-add"><summary>＋ Add book</summary><form
            onSubmit={(e) => {
              e.preventDefault();
              e.currentTarget.closest("details")?.removeAttribute("open");
              void handleCreateBook();
            }}
            className="flex gap-1.5"
          >
            <input
              type="text"
              aria-label="New book title"
              placeholder="Add book..."
              value={newBookTitle}
              onChange={(e) => setNewBookTitle(e.target.value)}
              className="studio-field min-w-0 flex-1 text-xs"
            />
            <button
              type="submit"
              disabled={busy || !csrfToken || newBookTitle.trim().length === 0}
              className="studio-secondary min-h-8 shrink-0 px-2.5 text-xs"
            >
              Add Book
            </button>
          </form></details>
          {showArchiveDrawer && (
            <div data-testid="archive-drawer" className="studio-card space-y-2.5">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-[var(--ink-muted)]">
                  Archived Scenes ({tree.archived.scenes.length})
                </h3>
              </div>
              {tree.archived.scenes.length === 0 ? (
                <p className="text-xs text-[var(--ink-muted)]">No archived scenes in this project.</p>
              ) : (
                <ul className="space-y-2">
                  {tree.archived.scenes.map((archivedScene) => {
                    const defaultChapterId =
                      allChapters.some((ch) => ch.id === archivedScene.chapterId)
                        ? archivedScene.chapterId
                        : (allChapters[0]?.id ?? "");
                    const selectedChapter =
                      unarchiveChapterTargets[archivedScene.id] ?? defaultChapterId;
                    return (
                      <li
                        key={archivedScene.id}
                        data-testid={`archived-scene-${archivedScene.id}`}
                        className="space-y-2 rounded border border-[var(--border-subtle)] bg-[var(--surface-subtle)] p-2.5 text-xs"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-medium text-[var(--ink-primary)]">{archivedScene.title}</span>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleInspectArchivedScene(archivedScene.id)}
                            className="studio-secondary min-h-6 px-2 py-0.5 text-[11px]"
                          >
                            Inspect History
                          </button>
                        </div>
                        <div className="space-y-0.5 font-mono text-[10px] text-[var(--ink-muted)]">
                          <div className="truncate">ID: {archivedScene.id}</div>
                          <div>
                            World:{" "}
                            {archivedScene.worldEntryId && archivedScene.worldExitId
                              ? `${archivedScene.worldEntryId} → ${archivedScene.worldExitId}`
                              : "Not established"}
                          </div>
                        </div>
                        {allChapters.length > 0 && (
                          <div className="flex items-center gap-1.5">
                            <select
                              aria-label={`Restore chapter for ${archivedScene.title}`}
                              value={selectedChapter}
                              disabled={busy}
                              onChange={(e) =>
                                setUnarchiveChapterTargets((prev) => ({
                                  ...prev,
                                  [archivedScene.id]: e.target.value,
                                }))
                              }
                              className="studio-field min-h-7 min-w-0 flex-1 text-[11px]"
                            >
                              {allChapters.map((ch) => (
                                <option key={ch.id} value={ch.id}>
                                  {ch.label}
                                </option>
                              ))}
                            </select>
                            <button
                              type="button"
                              data-testid={`unarchive-scene-${archivedScene.id}`}
                              disabled={busy || !csrfToken || !selectedChapter}
                              onClick={() => void handleUnarchiveScene(archivedScene.id, selectedChapter)}
                              className="studio-primary min-h-7 px-2 py-1 text-[11px]"
                            >
                              Restore Scene
                            </button>
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          )}
        </div>
      ) : (
        <p className="text-sm text-[var(--ink-muted)]">No active project loaded.</p>
      )}
    </section>
  );
}
