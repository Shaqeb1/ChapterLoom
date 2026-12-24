"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  MANUSCRIPT_SEARCH_QUERY_LIMIT,
  type ManuscriptSearchResponse,
} from "../domain/manuscript-search.ts";

type SearchState =
  | { status: "idle" | "searching" }
  | { status: "error"; message: string }
  | { status: "found"; results: ManuscriptSearchResponse };

interface ManuscriptSearchDialogProps {
  projectId: string;
  csrfToken: string | null;
  disabled: boolean;
  onSceneSelect: (sceneId: string) => void;
}

export function ManuscriptSearchDialog({
  projectId,
  csrfToken,
  disabled,
  onSceneSelect,
}: ManuscriptSearchDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const requestRef = useRef<AbortController | null>(null);
  const [query, setQuery] = useState("");
  const [state, setState] = useState<SearchState>({ status: "idle" });

  useEffect(() => () => requestRef.current?.abort(), []);

  function resetResults() {
    requestRef.current?.abort();
    setState({ status: "idle" });
  }

  async function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = query.trim();
    if (!csrfToken || !trimmed) return;

    requestRef.current?.abort();
    const request = new AbortController();
    requestRef.current = request;
    setState({ status: "searching" });
    try {
      const response = await fetch(`/api/v1/projects/${encodeURIComponent(projectId)}/search`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-CSRF-Token": csrfToken },
        body: JSON.stringify({ query: trimmed }),
        signal: request.signal,
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as { error?: { message?: string } } | null;
        throw new Error(body?.error?.message ?? "Manuscript search failed.");
      }
      const results = (await response.json()) as ManuscriptSearchResponse;
      if (!request.signal.aborted) setState({ status: "found", results });
    } catch (error) {
      if (!request.signal.aborted) {
        setState({ status: "error", message: error instanceof Error ? error.message : "Manuscript search failed." });
      }
    } finally {
      if (requestRef.current === request) requestRef.current = null;
    }
  }

  return (
    <>
      <button
        type="button"
        aria-haspopup="dialog"
        onClick={() => dialogRef.current?.showModal()}
        disabled={disabled || !csrfToken}
        className="studio-header-btn" aria-label="Search manuscript">
        <svg viewBox="0 0 20 20" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true"><circle cx="8" cy="8" r="5.5"/><path d="m12 12 5 5"/></svg> Search
      </button>
      <dialog
        ref={dialogRef}
        aria-labelledby="manuscript-search-heading"
        onClose={resetResults}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            event.currentTarget.close();
          }
        }}
        className="m-auto max-h-[85dvh] w-[calc(100%-2rem)] max-w-xl rounded-lg border border-[var(--border-strong)] bg-[var(--surface-elevated)] p-4 text-[var(--ink-primary)] shadow-xl backdrop:bg-black/40 sm:p-6"
      >
        <h2 id="manuscript-search-heading" className="mb-3 font-serif text-xl font-semibold">
          Search manuscript
        </h2>
        <form role="search" onSubmit={(event) => void search(event)}>
          <label htmlFor="manuscript-search-query" className="block text-sm font-medium">
            Scene titles and saved prose
          </label>
          <div className="mt-2 flex flex-wrap gap-2">
            <input
              id="manuscript-search-query"
              type="search"
              autoFocus
              value={query}
              maxLength={MANUSCRIPT_SEARCH_QUERY_LIMIT}
              onChange={(event) => {
                resetResults();
                setQuery(event.target.value);
              }}
              className="min-w-28 flex-1 rounded border border-[var(--border-strong)] bg-[var(--surface-paper)] px-2.5 py-1.5 text-sm text-[var(--ink-primary)]"
            />
            <button
              type="submit"
              disabled={!query.trim() || state.status === "searching"}
              className="rounded bg-[var(--accent-primary)] px-3 py-1.5 text-sm font-medium text-[var(--accent-contrast)] hover:bg-[var(--accent-primary-hover)] disabled:opacity-50"
            >
              Search
            </button>
            <button
              type="button"
              onClick={() => dialogRef.current?.close()}
              className="rounded border border-[var(--border-strong)] bg-[var(--surface-paper)] px-3 py-1.5 text-sm text-[var(--ink-primary)] hover:bg-[var(--surface-hover)]"
            >
              Close
            </button>
          </div>
        </form>

        {state.status === "searching" && <p className="mt-3 text-sm" role="status">Searching saved scenes…</p>}
        {state.status === "error" && <p className="mt-3 text-sm text-[var(--status-danger-ink)]" role="alert">{state.message}</p>}
        {state.status === "found" && (
          <>
            <p className="mt-4 text-sm text-[var(--ink-secondary)]" role="status">
              {state.results.hits.length === 0
                ? "No matching scenes."
                : state.results.hasMore
                  ? `Showing the first ${state.results.hits.length} matching scenes. Narrow your search for more specific results.`
                  : `${state.results.hits.length} matching ${state.results.hits.length === 1 ? "scene" : "scenes"}.`}
            </p>
            {state.results.hits.length > 0 && (
              <ul className="mt-2 divide-y divide-[var(--border-subtle)] border-y border-[var(--border-subtle)]">
                {state.results.hits.map((hit) => (
                  <li key={hit.sceneId}>
                    <button
                      type="button"
                      onClick={() => {
                        dialogRef.current?.close();
                        onSceneSelect(hit.sceneId);
                      }}
                      className="block w-full rounded px-2 py-2.5 text-left outline-offset-[-2px] hover:bg-[var(--surface-hover)] [overflow-wrap:anywhere]"
                    >
                      <span className="block font-medium">{hit.sceneTitle}</span>
                      <span className="block text-xs text-[var(--ink-secondary)]">{hit.bookTitle} / {hit.chapterTitle}</span>
                      {hit.excerpt && <span className="mt-1 block text-sm text-[var(--ink-secondary)]">{hit.excerpt}</span>}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </dialog>
    </>
  );
}
