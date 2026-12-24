"use client";

import { Portrait, profileValue } from "./codex/profile-guides.tsx";
import { useManuscript } from "./workspace/manuscript-store.tsx";
import { CodexSelectionSync } from "./codex/codex-host-context.tsx";
import { CodexProfilePanel } from "./codex/codex-profile-panel.tsx";

import React, { useMemo, useRef, useState } from "react";
import type { EntityKind } from "../domain/ids.ts";
import type { EntityDto } from "../services/manuscript-service.ts";

const BIBLE_ENTITY_KINDS: ReadonlyArray<{ value: EntityKind; label: string; pluralLabel: string }> = [
  { value: "character", label: "Character", pluralLabel: "Characters" },
  { value: "location", label: "Location", pluralLabel: "Locations" },
  { value: "faction", label: "Faction", pluralLabel: "Factions" },
  { value: "item", label: "Item", pluralLabel: "Items" },
  { value: "plotline", label: "Plotline", pluralLabel: "Plotlines" },
];

const KIND_LABELS: Record<EntityKind, string> = {
  character: "Character",
  location: "Location",
  faction: "Faction",
  item: "Item",
  plotline: "Plotline",
};

export interface StoryBiblePanelProps {
  projectId: string | null;
  entities: EntityDto[];
  selectedSceneId: string | null;
  selectedSceneTitle: string | null;
  attachedEntityIds: ReadonlySet<string>;
  disabled: boolean;
  onCreateEntity: (input: { kind: EntityKind; authorLabel: string; authorNotes: string }) => Promise<EntityDto | null>;
  onUpdateEntity: (
    entityId: string,
    input: { kind: EntityKind; authorLabel: string; authorNotes: string },
  ) => Promise<boolean>;
  onRemoveEntity: (entityId: string) => Promise<boolean>;
  onAttachEntity: (entityId: string) => Promise<boolean>;
  onDetachEntity: (entityId: string) => Promise<boolean>;
}

export function StoryBiblePanel({
  projectId,
  entities,
  selectedSceneId,
  selectedSceneTitle,
  attachedEntityIds,
  disabled,
  onCreateEntity,
  onUpdateEntity,
  onRemoveEntity,
  onAttachEntity,
  onDetachEntity,
}: StoryBiblePanelProps) {
  const { storySection, setStorySection } = useManuscript();
  const [kindFilter, setKindFilter] = useState<"all" | EntityKind>("all");
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const detailRef = useRef<HTMLElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const [createKind, setCreateKind] = useState<EntityKind>("character");
  const [createLabel, setCreateLabel] = useState<string>("");
  const [createNotes, setCreateNotes] = useState<string>("");
  const [submittingCreate, setSubmittingCreate] = useState<boolean>(false);

  const [drafts, setDrafts] = useState<Record<string, Pick<EntityDto, "kind" | "authorLabel" | "authorNotes">>>({});
  const [submittingEditId, setSubmittingEditId] = useState<string | null>(null);

  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null);
  const [submittingRemoveId, setSubmittingRemoveId] = useState<string | null>(null);
  const [attachingEntityId, setAttachingEntityId] = useState<string | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);

  const countsByKind = useMemo(() => {
    const counts: Record<EntityKind, number> = {
      character: 0,
      location: 0,
      faction: 0,
      item: 0,
      plotline: 0,
    };
    for (const entity of entities) {
      counts[entity.kind] += 1;
    }
    return counts;
  }, [entities]);

  const filteredEntities = useMemo(() => {
    const search = query.trim().toLocaleLowerCase();
    return entities.filter(entry => {
      if (storySection === "character" && entry.kind !== "character") return false;
      if (storySection === "world" && entry.kind === "character") return false;
      if (storySection === "world" && kindFilter !== "all" && entry.kind !== kindFilter) return false;
      return [entry.authorLabel, ...entry.aliases.map(a => a.alias)].some(text => text.toLocaleLowerCase().includes(search));
    });
  }, [entities, kindFilter, query, storySection]);

  function changeSection(section: typeof storySection) {
    setStorySection(section);
    setKindFilter("all");
    setQuery("");
    setCreating(false);
    setLocalError(null);
    setConfirmRemoveId(null);
  }

  React.useEffect(() => {
    setQuery("");
    setKindFilter("all");
    setCreating(false);
  }, [storySection]);
  const entity = filteredEntities.find(entity => entity.id === selectedId) ?? filteredEntities[0];
  const edit = entity ? drafts[entity.id] : undefined;
  const isConfirmingRemove = confirmRemoveId === entity?.id;
  const isAttached = entity ? attachedEntityIds.has(entity.id) : false;
  const isMutatingThis = disabled || submittingEditId === entity?.id
    || submittingRemoveId === entity?.id || attachingEntityId === entity?.id;

  function updateDraft(entityId: string, draft: Pick<EntityDto, "kind" | "authorLabel" | "authorNotes">) {
    setDrafts(previous => ({ ...previous, [entityId]: draft }));
  }

  function discardDraft(entityId: string) {
    setDrafts(previous => {
      const next = { ...previous };
      delete next[entityId];
      return next;
    });
    setLocalError(null);
  }

  function showDetail() {
    requestAnimationFrame(() => detailRef.current?.focus());
  }

  function beginEdit(entity: EntityDto) {
    setLocalError(null);
    setConfirmRemoveId(null);
    updateDraft(entity.id, { kind: entity.kind, authorLabel: entity.authorLabel, authorNotes: entity.authorNotes });
  }

  async function handleCreateSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!projectId) {
      return;
    }
    const trimmedLabel = createLabel.trim();
    if (!trimmedLabel) {
      setLocalError("Enter an author label before adding a Story Bible entry.");
      return;
    }
    setLocalError(null);
    setSubmittingCreate(true);
    try {
      const created = await onCreateEntity({
        kind: createKind,
        authorLabel: trimmedLabel,
        authorNotes: createNotes,
      });
      if (created) {
        if (storySection !== "all") setStorySection(created.kind === "character" ? "character" : "world");
        setCreateLabel("");
        setCreateNotes("");
        setKindFilter("all");
        setQuery("");
        setSelectedId(created.id);
        setCreating(false);
        showDetail();
      }
    } finally {
      setSubmittingCreate(false);
    }
  }

  async function handleSaveEdit(entityId: string) {
    const draft = drafts[entityId];
    if (!draft) return;
    const trimmedLabel = draft.authorLabel.trim();
    if (!trimmedLabel) {
      setLocalError("Author label cannot be empty.");
      return;
    }
    setLocalError(null);
    setSubmittingEditId(entityId);
    try {
      const ok = await onUpdateEntity(entityId, {
        kind: draft.kind,
        authorLabel: trimmedLabel,
        authorNotes: draft.authorNotes,
      });
      if (ok) {
        discardDraft(entityId);
        changeSection(draft.kind === "character" ? "character" : "world");
        setSelectedId(entityId);
      }
    } finally {
      setSubmittingEditId(null);
    }
  }

  async function handleConfirmRemove(entityId: string) {
    setLocalError(null);
    setSubmittingRemoveId(entityId);
    try {
      const ok = await onRemoveEntity(entityId);
      if (ok) {
        discardDraft(entityId);
        setConfirmRemoveId(null);
      }
    } finally {
      setSubmittingRemoveId(null);
    }
  }

  async function handleToggleAttachment(entityId: string, currentlyAttached: boolean) {
    setLocalError(null);
    setAttachingEntityId(entityId);
    try {
      if (currentlyAttached) {
        await onDetachEntity(entityId);
      } else {
        await onAttachEntity(entityId);
      }
    } finally {
      setAttachingEntityId(null);
    }
  }

  return (
    <aside aria-label="Story Bible" data-testid="story-bible-panel" className="studio-library story-library">
      <CodexSelectionSync
        onSelectEntity={id => {
          changeSection(entities.find(e => e.id === id)?.kind === "character" ? "character" : "world");
          setSelectedId(id);
        }}
        onClearCreate={() => {
          setCreating(false);
          setConfirmRemoveId(null);
          setLocalError(null);
        }}
        onShowDetail={showDetail}
      />
      <header className="studio-panel-head">
        <div>
          <h2>{storySection === "character" ? "Characters" : storySection === "world" ? "Story world" : "Story Bible"}</h2>
          <p data-testid="bible-author-privacy-note">Private author notes and scene references. Canon is managed separately.</p>
        </div>
        <button type="button" className="studio-primary" disabled={disabled || !projectId} onClick={() => {
          if (!createLabel && !createNotes) setCreateKind(storySection === "world" ? (kindFilter === "all" ? "location" : kindFilter) : "character");
          setCreating(true); setLocalError(null); showDetail();
        }}>{storySection === "character" ? "New character" : "New entry"}</button>
      </header>
      <div className="story-switch" aria-label="Browse entries" role="group">
        <button data-testid="bible-filter-all" aria-pressed={storySection === "all"} onClick={() => changeSection("all")}>All entries</button>
        <button data-testid="bible-filter-character" aria-pressed={storySection === "character"} onClick={() => changeSection("character")}>Characters · {countsByKind.character}</button>
        <button aria-pressed={storySection === "world"} onClick={() => changeSection("world")}>Story world · {entities.length - countsByKind.character}</button>
      </div>
      {localError && <p role="alert" data-testid="bible-local-error" className="studio-alert">{localError}</p>}
      <div className="studio-split">
        <div className="studio-index">
          <input className="studio-field" aria-label="Search Story Bible" type="search" placeholder="Search names and aliases" value={query} onChange={event => setQuery(event.target.value)} />
          {storySection === "world" && (
            <div className="story-switch" role="group" aria-label="Filter story world">
              <button aria-pressed={kindFilter === "all"} onClick={() => setKindFilter("all")}>All</button>
              {BIBLE_ENTITY_KINDS.filter(k => k.value !== "character").map(kind =>
                <button type="button" key={kind.value} data-testid={`bible-filter-${kind.value}`}
                  aria-pressed={kindFilter === kind.value} onClick={() => setKindFilter(kind.value)}>
                  {kind.pluralLabel} ({countsByKind[kind.value]})
                </button>)}
            </div>
          )}
          <p className="studio-count" data-testid="bible-total-count">{filteredEntities.length} of {entities.length} {entities.length === 1 ? "entry" : "entries"}</p>
          <ul className="studio-list" data-testid="bible-entity-list" ref={listRef} aria-label="Bible entries">
            {filteredEntities.map(entry => <li key={entry.id}>
              <button type="button" className="studio-record" aria-current={!creating && entity?.id === entry.id ? "true" : undefined}
                onClick={() => { setSelectedId(entry.id); setCreating(false); setConfirmRemoveId(null); setLocalError(null); showDetail(); }}>
                <Portrait entry={entry}/>
                <span><strong>{entry.authorLabel}</strong>
                <small>{profileValue(entry, "Story role")?.attrValue || KIND_LABELS[entry.kind]}{attachedEntityIds.has(entry.id) ? " · In scene" : ""}{drafts[entry.id] ? " · Editing" : ""}</small></span>
              </button>
            </li>)}
          </ul>
          {filteredEntities.length === 0 && <p className="studio-empty" data-testid="bible-empty-state">
            {entities.length ? "No entries match your filters." : "Add an entry to start your Story Bible."}
          </p>}
        </div>
        <section className="studio-detail" aria-label="Entry details" tabIndex={-1} ref={detailRef}>
          {creating ? (
            <form
              onSubmit={handleCreateSubmit}
              data-testid="bible-create-form"
              className="studio-card space-y-3"
            >
              <div className="flex items-center justify-between gap-2">
                <h3 className="studio-detail-title">New entry</h3>
                <select
                  aria-label="Entity kind"
                  data-testid="bible-create-kind"
                  value={createKind}
                  onChange={(event) => setCreateKind(event.target.value as EntityKind)}
                  disabled={disabled || submittingCreate || !projectId}
                  className="rounded border border-[var(--border-strong)] bg-[var(--surface-subtle)] px-2 py-1 text-xs text-[var(--ink-primary)]"
                >
                  {BIBLE_ENTITY_KINDS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </div>

              <input
                type="text"
                aria-label="Author label"
                data-testid="bible-create-label"
                value={createLabel}
                onChange={(event) => setCreateLabel(event.target.value)}
                disabled={disabled || submittingCreate || !projectId}
                placeholder={createKind === "character" ? "Character name" : "Name of this entry"}
                maxLength={240}
                className="rounded border border-[var(--border-strong)] bg-[var(--surface-paper)] px-2.5 py-1.5 text-sm text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)]"
              />

              <textarea
                aria-label="Author notes"
                data-testid="bible-create-notes"
                value={createNotes}
                onChange={(event) => setCreateNotes(event.target.value)}
                disabled={disabled || submittingCreate || !projectId}
                placeholder="Private notes (optional). You can fill out the profile later."
                rows={2}
                className="resize-y rounded border border-[var(--border-strong)] bg-[var(--surface-paper)] px-2.5 py-1.5 text-xs text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)]"
              />

              <div className="flex flex-wrap justify-end gap-2">
                <button type="button" className="studio-secondary" onClick={() => { setCreating(false); setLocalError(null); listRef.current?.querySelector("button")?.focus(); }}>Back to entries</button>
                <button
                  type="submit"
                  data-testid="bible-create-submit"
                  disabled={disabled || submittingCreate || !projectId}
                  className="rounded bg-[var(--accent-primary)] px-3 py-1.5 text-xs font-medium text-[var(--accent-contrast)] transition hover:bg-[var(--accent-primary-hover)] disabled:opacity-50"
                >
                  {submittingCreate ? "Adding..." : "Add Entry"}
                </button>
              </div>
            </form>
          ) : entity ? (
              <div
                key={entity.id}
                data-testid={`bible-entity-card-${entity.id}`}
                className="studio-card space-y-4"
              >
                {edit ? (
                  <div className="flex flex-col gap-2" data-testid={`bible-edit-form-${entity.id}`}>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-semibold uppercase tracking-wide text-[var(--ink-muted)]">
                        Editing Entry
                      </span>
                      <select
                        aria-label="Edit entity kind"
                        data-testid={`bible-edit-kind-${entity.id}`}
                        value={edit.kind}
                        onChange={(event) => updateDraft(entity.id, { ...edit, kind: event.target.value as EntityKind })}
                        disabled={isMutatingThis}
                        className="rounded border border-[var(--border-strong)] bg-[var(--surface-subtle)] px-2 py-1 text-xs text-[var(--ink-primary)]"
                      >
                        {BIBLE_ENTITY_KINDS.map((option) => (
                          <option key={option.value} value={option.value}>
                            {option.label}
                          </option>
                        ))}
                      </select>
                    </div>

                    <input
                      type="text"
                      aria-label="Edit author label"
                      data-testid={`bible-edit-label-${entity.id}`}
                      value={edit.authorLabel}
                      onChange={(event) => updateDraft(entity.id, { ...edit, authorLabel: event.target.value })}
                      disabled={isMutatingThis}
                      maxLength={240}
                      className="rounded border border-[var(--border-strong)] bg-[var(--surface-paper)] px-2.5 py-1.5 text-sm text-[var(--ink-primary)]"
                    />

                    <textarea
                      aria-label="Edit author notes"
                      data-testid={`bible-edit-notes-${entity.id}`}
                      value={edit.authorNotes}
                      onChange={(event) => updateDraft(entity.id, { ...edit, authorNotes: event.target.value })}
                      disabled={isMutatingThis}
                      rows={3}
                      className="resize-y rounded border border-[var(--border-strong)] bg-[var(--surface-paper)] px-2.5 py-1.5 text-xs text-[var(--ink-primary)]"
                    />

                    <div className="flex flex-wrap justify-end gap-1.5">
                      <button
                        type="button"
                        data-testid={`bible-edit-cancel-${entity.id}`}
                        onClick={() => discardDraft(entity.id)}
                        disabled={isMutatingThis}
                        className="rounded border border-[var(--border-strong)] px-2.5 py-1 text-xs font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] disabled:opacity-50"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        data-testid={`bible-edit-save-${entity.id}`}
                        onClick={() => void handleSaveEdit(entity.id)}
                        disabled={isMutatingThis}
                        className="rounded bg-[var(--accent-primary)] px-2.5 py-1 text-xs font-medium text-[var(--accent-contrast)] hover:bg-[var(--accent-primary-hover)] disabled:opacity-50"
                      >
                        {submittingEditId === entity.id ? "Saving..." : "Save"}
                      </button>
                    </div>
                  </div>
                ) : (
                  <CodexProfilePanel
                    entity={entity}
                    entities={entities}
                    projectId={projectId}
                    selectedSceneId={selectedSceneId}
                    selectedSceneTitle={selectedSceneTitle}
                    isAttached={isAttached}
                    isMutatingThis={isMutatingThis}
                    attachingEntityId={attachingEntityId}
                    isConfirmingRemove={isConfirmingRemove}
                    submittingRemoveId={submittingRemoveId}
                    onToggleAttachment={handleToggleAttachment}
                    onBeginEdit={beginEdit}
                    onConfirmRemove={handleConfirmRemove}
                    onCancelRemove={() => setConfirmRemoveId(null)}
                    onRequestRemove={(entityId) => setConfirmRemoveId(entityId)}
                  />
                )}
              </div>
          ) : <div className="story-welcome">
            <h3>{storySection === "world" ? "Build the world around your cast" : "Who drives your story?"}</h3>
            <p>{storySection === "world" ? "Choose a starting point. Add history, customs and lore as the story grows." : "Start with a name. Explore what this person wants, what they hide and how they change."}</p>
            {BIBLE_ENTITY_KINDS.filter(k => storySection === "world" ? k.value !== "character" : k.value === "character").map(k =>
              <button className="studio-secondary" key={k.value} disabled={disabled} onClick={() => {
                setCreateKind(k.value); setCreating(true); setLocalError(null); showDetail();
              }}>＋ {k.label}</button>)}
          </div>}
        </section>
      </div>
    </aside>
  );
}
