"use client";

import { useCallback, useEffect, useState } from "react";
import type { SnippetDto } from "../../services/insights-service.ts";
import { useEditorSession } from "../workspace/editor-session.tsx";
import { useWorkspaceLayout } from "../workspace/layout-store.tsx";
import { useManuscript } from "../workspace/manuscript-store.tsx";

export function ScratchpadPanel() {
  const layout = useWorkspaceLayout();
  const manuscript = useManuscript();
  const { autosaveSnapshot } = useEditorSession();
  const {
    tree,
    csrfToken,
    allChapters,
    handleCreateEntity,
    refreshTreeAndScene,
    flushBeforeRestore,
    setBusy: setManuscriptBusy,
  } = manuscript;
  const projectId = tree?.project.id ?? null;

  const [snippets, setSnippets] = useState<SnippetDto[]>([]);
  const [title, setTitle] = useState("");
  const [contentMd, setContentMd] = useState("");
  const [tagsText, setTagsText] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState("");
  const [editContentMd, setEditContentMd] = useState("");
  const [editTagsText, setEditTagsText] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadSnippets = useCallback(async () => {
    if (!projectId || !csrfToken) {
      setSnippets([]);
      return;
    }
    const res = await fetch(`/api/v1/projects/${encodeURIComponent(projectId)}/snippets`, {
      cache: "no-store",
      headers: { "X-CSRF-Token": csrfToken },
    });
    if (res.ok) {
      setSnippets((await res.json()) as SnippetDto[]);
    }
  }, [projectId, csrfToken]);

  useEffect(() => {
    const refresh = () => void loadSnippets().catch(() => setError("Could not load your notebook."));
    refresh();
    window.addEventListener("notebook-changed", refresh);
    return () => window.removeEventListener("notebook-changed", refresh);
  }, [loadSnippets]);

  async function createSnippet(e: React.FormEvent) {
    e.preventDefault();
    if (!projectId || !csrfToken || !title.trim() || busy) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const tags = tagsText
        .split(",")
        .map((t) => t.trim())
        .filter(Boolean);
      const res = await fetch(`/api/v1/projects/${encodeURIComponent(projectId)}/snippets`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-CSRF-Token": csrfToken },
        body: JSON.stringify({ title: title.trim(), contentMd, tags }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        throw new Error(body?.error?.message ?? "Could not save snippet.");
      }
      setTitle("");
      setContentMd("");
      setTagsText("");
      setNotice("Snippet saved outside canon.");
      window.dispatchEvent(new Event("notebook-changed"));
      await loadSnippets();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save snippet.");
    } finally {
      setBusy(false);
    }
  }

  async function deleteSnippet(note: SnippetDto) {
    if (!window.confirm('Permanently delete "' + note.title + '" from this novel’s notebook?')) return;
    if (!projectId || !csrfToken || busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/v1/projects/${encodeURIComponent(projectId)}/snippets`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json", "X-CSRF-Token": csrfToken },
        body: JSON.stringify({ snippetId: note.id, expectedUpdatedAt: note.updatedAt }),
      });
      if (!res.ok) setError((await res.json()).error?.message ?? "Delete failed.");
      else window.dispatchEvent(new Event("notebook-changed"));
      await loadSnippets();
    } catch {
      setError("Could not refresh your notes.");
    } finally {
      setBusy(false);
    }
  }

  function startEdit(note: SnippetDto) {
    setEditingId(note.id);
    setEditTitle(note.title);
    setEditContentMd(note.contentMd);
    setEditTagsText(note.tags.join(", "));
    setError(null);
    setNotice(null);
  }

  async function saveEdit(note: SnippetDto) {
    if (!projectId || !csrfToken || !editTitle.trim() || busy) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const tags = editTagsText
        .split(",")
        .map((t) => t.trim())
        .filter(Boolean);
      const res = await fetch(`/api/v1/projects/${encodeURIComponent(projectId)}/snippets`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", "X-CSRF-Token": csrfToken },
        body: JSON.stringify({
          snippetId: note.id,
          expectedUpdatedAt: note.updatedAt,
          title: editTitle.trim(),
          contentMd: editContentMd,
          tags,
        }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        throw new Error(body?.error?.message ?? "Could not update snippet.");
      }
      setEditingId(null);
      setNotice("Snippet updated.");
      window.dispatchEvent(new Event("notebook-changed"));
      await loadSnippets();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not update snippet.");
    } finally {
      setBusy(false);
    }
  }

  async function promoteToScene(snippet: SnippetDto) {
    const targetChapter = allChapters[0];
    if (!projectId || !csrfToken || !targetChapter || busy) return;
    if (autosaveSnapshot.status === "Conflict" || autosaveSnapshot.recoveryDraft) {
      setError("Resolve the current scene conflict or recovery draft before promoting to a new scene.");
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      try {
        await flushBeforeRestore();
      } finally {
        setManuscriptBusy(false);
      }
      const createdRes = await fetch("/api/v1/scenes", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-CSRF-Token": csrfToken },
        body: JSON.stringify({ projectId, chapterId: targetChapter.id, title: snippet.title }),
      });
      const createdBody = await createdRes.json();
      if (!createdRes.ok) {
        throw new Error(createdBody.error?.message ?? "Could not create scene.");
      }
      const newSceneId = createdBody.scene.id as string;
      const baseRevisionId = createdBody.initialRevision.id as string;
      const paragraphs = snippet.contentMd
        .split(/\r?\n\r?\n/)
        .map((p) => p.trim())
        .filter(Boolean);
      const doc = {
        type: "doc",
        content:
          paragraphs.length > 0
            ? paragraphs.map((text) => ({ type: "paragraph", content: [{ type: "text", text }] }))
            : [{ type: "paragraph" }],
      };
      const written = await fetch(`/api/v1/scenes/${encodeURIComponent(newSceneId)}/document`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", "X-CSRF-Token": csrfToken },
        body: JSON.stringify({
          projectId,
          baseRevisionId,
          clientMutationId: `snippet_${crypto.randomUUID()}`,
          document: doc,
        }),
      });
      if (!written.ok) {
        const errBody = await written.json().catch(() => null);
        await refreshTreeAndScene(projectId, newSceneId);
        throw new Error(
          errBody?.error?.message ??
            "A blank scene was created, but the text could not be copied. Your note is still in Notebook.",
        );
      }
      await refreshTreeAndScene(projectId, newSceneId);
      setNotice(`Promoted "${snippet.title}" to a new scene.`);
      layout.selectView("write");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not promote snippet.");
    } finally {
      setBusy(false);
    }
  }

  async function promoteToCodex(snippet: SnippetDto) {
    if (!projectId || !csrfToken || busy) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const entity = await handleCreateEntity({
        kind: "item",
        authorLabel: snippet.title,
        authorNotes: snippet.contentMd,
      });
      if (entity) {
        setNotice(`Created Codex entry "${snippet.title}".`);
        layout.showReference("bible");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create Codex entry.");
    } finally {
      setBusy(false);
    }
  }

  if (!projectId) {
    return <p className="studio-empty">Select a project to use the Scratchpad.</p>;
  }

  return (
    <section aria-label="Local Scratchpad Snippets" data-testid="scratchpad-panel" className="space-y-3 text-xs">
      <div>
        <h3 className="text-sm font-semibold text-[var(--ink-primary)]">Scratchpad</h3>
        <p className="text-[11px] text-[var(--ink-muted)]">
          Shared with this novel’s <button className="underline" onClick={() => layout.selectView("notebook")}>Notebook</button>.
        </p>
      </div>

      {error && <p role="alert" className="studio-alert">{error}</p>}
      {notice && <p role="status" className="font-medium text-[var(--status-ok-ink)]">{notice}</p>}

      <form onSubmit={(e) => void createSnippet(e)} className="space-y-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-subtle)] p-2.5">
        <input
          type="text"
          aria-label="Snippet title"
          placeholder="Snippet title..."
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          className="studio-field w-full text-xs"
        />
        <textarea
          rows={3}
          aria-label="Snippet notes"
          placeholder="Paste cut prose, dialogue scraps, or research clippings..."
          value={contentMd}
          onChange={(e) => setContentMd(e.target.value)}
          className="w-full resize-y rounded border border-[var(--border-strong)] bg-[var(--surface-paper)] p-2 text-xs text-[var(--ink-primary)]"
        />
        <div className="flex flex-wrap items-center gap-2">
          <input
            type="text"
            aria-label="Snippet tags"
            placeholder="Tags (comma-separated)..."
            value={tagsText}
            onChange={(e) => setTagsText(e.target.value)}
            className="studio-field min-w-0 flex-1 text-xs"
          />
          <button
            type="submit"
            disabled={busy || !csrfToken || !title.trim()}
            className="studio-primary min-h-7 px-3 py-1 text-xs"
          >
            Save Snippet
          </button>
        </div>
      </form>

      <div className="space-y-2">
        {snippets.length === 0 ? (
          <p className="text-[var(--ink-muted)]">No scratchpad snippets yet.</p>
        ) : (
          snippets.map((snippet) => (
            <article key={snippet.id} className="studio-card space-y-2">
              {editingId === snippet.id ? (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void saveEdit(snippet);
                  }}
                  className="space-y-2"
                >
                  <input
                    type="text"
                    aria-label={`Edit title for ${snippet.title}`}
                    value={editTitle}
                    onChange={(e) => setEditTitle(e.target.value)}
                    className="studio-field w-full text-xs"
                  />
                  <textarea
                    rows={3}
                    aria-label={`Edit notes for ${snippet.title}`}
                    value={editContentMd}
                    onChange={(e) => setEditContentMd(e.target.value)}
                    className="w-full resize-y rounded border border-[var(--border-strong)] bg-[var(--surface-paper)] p-2 text-xs text-[var(--ink-primary)]"
                  />
                  <input
                    type="text"
                    aria-label={`Edit tags for ${snippet.title}`}
                    placeholder="Tags (comma-separated)..."
                    value={editTagsText}
                    onChange={(e) => setEditTagsText(e.target.value)}
                    className="studio-field w-full text-xs"
                  />
                  <div className="flex flex-wrap gap-1.5">
                    <button
                      type="submit"
                      disabled={busy || !csrfToken || !editTitle.trim()}
                      className="studio-primary min-h-6 px-2.5 py-0.5 text-[11px]"
                    >
                      Save changes
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => setEditingId(null)}
                      className="studio-secondary min-h-6 px-2 py-0.5 text-[11px]"
                    >
                      Cancel
                    </button>
                  </div>
                </form>
              ) : (
                <>
                  <div className="flex items-start justify-between gap-2">
                    <strong className="text-xs text-[var(--ink-primary)]">{snippet.title}</strong>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => startEdit(snippet)}
                        className="text-[11px] text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void deleteSnippet(snippet)}
                        className="text-[11px] text-[var(--ink-muted)] hover:text-[var(--status-danger-ink)]"
                      >
                        Delete
                      </button>
                    </div>
                  </div>
                  {snippet.contentMd && (
                    <p className="whitespace-pre-wrap text-xs text-[var(--ink-secondary)]">{snippet.contentMd}</p>
                  )}
                  {snippet.tags.length > 0 && (
                    <div className="flex flex-wrap gap-1">
                      {snippet.tags.map((tag) => (
                        <span key={tag} className="studio-pill text-[10px]">
                          #{tag}
                        </span>
                      ))}
                    </div>
                  )}
                  <div className="flex flex-wrap gap-1.5 pt-1">
                    <button
                      type="button"
                      disabled={busy || allChapters.length === 0}
                      onClick={() => void promoteToScene(snippet)}
                      className="studio-secondary min-h-6 px-2 py-0.5 text-[11px]"
                    >
                      Promote to Scene
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void promoteToCodex(snippet)}
                      className="studio-secondary min-h-6 px-2 py-0.5 text-[11px]"
                    >
                      Create Codex Entry
                    </button>
                  </div>
                </>
              )}
            </article>
          ))
        )}
      </div>
    </section>
  );
}
