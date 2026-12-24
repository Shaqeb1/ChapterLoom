"use client";

import { useEffect, useMemo, useState, type FormEvent } from "react";
import type { EntityKind } from "../../domain/ids.ts";
import type { readCanonCatalog } from "../../services/canon-catalog-service.ts";
import type { EntityDto, ProjectTreeDto, WorldTimePointDto } from "../../services/manuscript-service.ts";
import { useOptionalCodexHost } from "./codex-host-context.tsx";
import { GuidedProfile } from "./guided-profile.tsx";
import { guides, Portrait } from "./profile-guides.tsx";
import { QuickFactDrawer } from "./quick-fact-drawer.tsx";

export type CanonCatalogData = ReturnType<typeof readCanonCatalog>;
export type CanonCatalogItem = CanonCatalogData["items"][number];

const KIND_LABELS: Record<EntityKind, string> = {
  character: "Character",
  location: "Location",
  faction: "Faction",
  item: "Item",
  plotline: "Plotline",
};

const AUDIENCE_BADGE: Record<
  CanonCatalogItem["fact"]["audience"],
  { label: string; className: string }
> = {
  public: {
    label: "Reader Knows",
    className: "bg-[var(--status-ok-bg)] text-[var(--status-ok-ink)]",
  },
  restricted: {
    label: "POV / Restricted",
    className: "bg-[var(--status-warn-bg)] text-[var(--status-warn-ink)]",
  },
  author: {
    label: "Hidden",
    className: "bg-[var(--status-danger-bg)] text-[var(--status-danger-ink)]",
  },
};

function describeCanonFact(item: CanonCatalogItem, entityNameMap: Map<string, string>): { title: string; subtitle: string } {
  const { fact } = item;
  const targetName = fact.objectEntityId ? entityNameMap.get(fact.objectEntityId) ?? "Unknown entity" : null;
  if (fact.kind === "state") {
    return {
      title: `${fact.predicate.replaceAll("_", " ")}: ${fact.value.value ?? "—"}`,
      subtitle: "Character State",
    };
  }
  if (fact.kind === "relationship") {
    const predicateLabel = fact.predicate.replaceAll("_", " ");
    const detail = fact.value.value || fact.value.role;
    return {
      title: `${predicateLabel} → ${targetName ?? "Target"}${detail ? ` (${detail})` : ""}`,
      subtitle: "Relationship",
    };
  }
  if (fact.kind === "proposition") {
    return {
      title: fact.value.claim ?? "Story Claim",
      subtitle: `Claim · Truth: ${fact.value.truth ?? "unknown"}`,
    };
  }
  if (fact.kind === "event") {
    return {
      title: fact.value.title ?? "Story Event",
      subtitle: fact.value.description || "Timeline Event",
    };
  }
  if (fact.kind === "name") {
    return {
      title: `${fact.predicate === "alias" ? "Alias" : "Name"}: ${fact.value.text ?? "—"}`,
      subtitle: "Canonical Name",
    };
  }
  if (fact.kind === "knowledge") {
    return {
      title: `${fact.predicate} fact ${(item.fact.targetVersion as string | null)?.slice(0, 8) ?? ""}`.trim(),
      subtitle: fact.value.note || "POV Knowledge",
    };
  }
  return {
    title: fact.value.text ?? fact.predicate ?? fact.kind,
    subtitle: fact.kind.toUpperCase(),
  };
}

interface CodexProfilePanelProps {
  entity: EntityDto;
  entities?: EntityDto[];
  projectId: string | null;
  tree?: ProjectTreeDto | null;
  worldTimePoints?: WorldTimePointDto[];
  selectedSceneId: string | null;
  selectedSceneTitle: string | null;
  selectedSceneWorldPointId?: string | null;
  isAttached: boolean;
  isMutatingThis: boolean;
  attachingEntityId: string | null;
  isConfirmingRemove: boolean;
  submittingRemoveId: string | null;
  csrfToken?: string | null;
  onToggleAttachment: (entityId: string, attached: boolean) => Promise<void>;
  onBeginEdit: (entity: EntityDto) => void;
  onConfirmRemove: (entityId: string) => Promise<void>;
  onCancelRemove: () => void;
  onRequestRemove: (entityId: string) => void;
  onAddAlias?: (entityId: string, alias: string) => Promise<boolean>;
  onRemoveAlias?: (entityId: string, aliasId: string) => Promise<boolean>;
  onUpsertAttribute?: (entityId: string, attrKey: string, attrValue: string) => Promise<boolean>;
  onRemoveAttribute?: (entityId: string, attributeId: string) => Promise<boolean>;
  onJumpToScene?: (sceneId: string) => void;
  onCanonChanged?: (contextEpoch: number) => void;
}

export function CodexProfilePanel({
  entity,
  entities: entitiesProp,
  projectId,
  tree: treeProp,
  worldTimePoints: worldTimePointsProp,
  selectedSceneId,
  selectedSceneTitle,
  selectedSceneWorldPointId: selectedSceneWorldPointIdProp,
  isAttached,
  isMutatingThis,
  attachingEntityId,
  isConfirmingRemove,
  submittingRemoveId,
  csrfToken: csrfTokenProp,
  onToggleAttachment,
  onBeginEdit,
  onConfirmRemove,
  onCancelRemove,
  onRequestRemove,
  onAddAlias: onAddAliasProp,
  onRemoveAlias: onRemoveAliasProp,
  onUpsertAttribute: onUpsertAttributeProp,
  onRemoveAttribute: onRemoveAttributeProp,
  onJumpToScene: onJumpToSceneProp,
  onCanonChanged: onCanonChangedProp,
}: CodexProfilePanelProps) {
  const host = useOptionalCodexHost();
  const entities = entitiesProp ?? host?.entities ?? [entity];
  const tree = treeProp ?? host?.tree ?? null;
  const worldTimePoints = worldTimePointsProp ?? host?.worldTimePoints ?? [];
  const selectedSceneWorldPointId =
    selectedSceneWorldPointIdProp ?? host?.selectedSceneWorldPointId ?? null;
  const csrfToken = csrfTokenProp ?? host?.csrfToken ?? null;
  const onAddAlias = onAddAliasProp ?? host?.onAddAlias;
  const onRemoveAlias = onRemoveAliasProp ?? host?.onRemoveAlias;
  const onUpsertAttribute = onUpsertAttributeProp ?? host?.onUpsertAttribute;
  const onRemoveAttribute = onRemoveAttributeProp ?? host?.onRemoveAttribute;
  const onJumpToScene = onJumpToSceneProp ?? host?.onJumpToScene;
  const onCanonChanged = onCanonChangedProp ?? host?.onCanonChanged;
  const [aliasInput, setAliasInput] = useState("");
  const [aliasBusy, setAliasBusy] = useState(false);

  const [attrKeyInput, setAttrKeyInput] = useState("");
  const [attrValueInput, setAttrValueInput] = useState("");
  const [attrBusy, setAttrBusy] = useState(false);

  const [canonLoading, setCanonLoading] = useState(false);
  const [canonError, setCanonError] = useState<string | null>(null);
  const [catalogItems, setCatalogItems] = useState<CanonCatalogItem[]>([]);
  const [catalogEpoch, setCatalogEpoch] = useState<number>(tree?.contextEpoch ?? 0);
  const [canonRefreshTick, setCanonRefreshTick] = useState(0);
  const [quickFactOpen, setQuickFactOpen] = useState(false);

  useEffect(() => {
    setAliasInput("");
    setAttrKeyInput("");
    setAttrValueInput("");
  }, [entity.id]);

  useEffect(() => {
    if (!projectId || !csrfToken) {
      if (!projectId) setCatalogItems([]);
      return;
    }
    const controller = new AbortController();
    setCanonLoading(true);
    setCanonError(null);
    fetch(`/api/v1/canon?projectId=${encodeURIComponent(projectId)}`, {
      cache: "no-store",
      headers: { "X-CSRF-Token": csrfToken },
      signal: controller.signal,
    })
      .then(async (res) => {
        const body = await res.json();
        if (!res.ok) throw new Error(body.error?.message ?? `Failed loading timeline (${res.status}).`);
        return body as CanonCatalogData;
      })
      .then((data) => {
        if (!controller.signal.aborted) {
          setCatalogItems(data.items);
          setCatalogEpoch(data.contextEpoch);
        }
      })
      .catch((err) => {
        if (!controller.signal.aborted) {
          setCanonError(err instanceof Error ? err.message : "Could not load canonical timeline.");
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setCanonLoading(false);
      });
    return () => controller.abort();
  }, [projectId, csrfToken, tree?.contextEpoch, canonRefreshTick]);

  const worldPointMap = useMemo(
    () => new Map(worldTimePoints.map((pt) => [pt.id, pt])),
    [worldTimePoints],
  );
  const entityNameMap = useMemo(
    () => new Map(entities.map((e) => [e.id, e.authorLabel])),
    [entities],
  );
  const sceneTitleMap = useMemo(() => {
    const map = new Map<string, string>();
    if (!tree) return map;
    for (const book of tree.books) {
      for (const chapter of book.chapters) {
        for (const scene of chapter.scenes) {
          map.set(scene.id, scene.title);
        }
      }
    }
    return map;
  }, [tree]);

  const entityTimeline = useMemo(() => {
    const relevant = catalogItems.filter((item) => {
      const f = item.fact;
      return (
        f.subjectEntityId === entity.id ||
        f.objectEntityId === entity.id ||
        f.participants.some((p) => p.entityId === entity.id)
      );
    });
    return relevant.sort((a, b) => {
      if (a.fact.temporalMode !== b.fact.temporalMode) {
        return a.fact.temporalMode === "atemporal" ? -1 : 1;
      }
      const ordA = a.fact.worldFromId ? (worldPointMap.get(a.fact.worldFromId)?.ordinal ?? 999_999) : -1;
      const ordB = b.fact.worldFromId ? (worldPointMap.get(b.fact.worldFromId)?.ordinal ?? 999_999) : -1;
      if (ordA !== ordB) return ordA - ordB;
      return a.versionNo - b.versionNo;
    });
  }, [catalogItems, entity.id, worldPointMap]);

  const custom = entity.attributes.filter(attr => !attr.attrKey.startsWith("connection:") &&
    !Object.keys(guides[entity.kind]).some(key => key.toLowerCase() === attr.attrKey.toLowerCase()));

  async function handleAliasSubmit(event: FormEvent) {
    event.preventDefault();
    const cleaned = aliasInput.trim();
    if (!cleaned || aliasBusy || !onAddAlias) return;
    setAliasBusy(true);
    try {
      const ok = await onAddAlias(entity.id, cleaned);
      if (ok) setAliasInput("");
    } finally {
      setAliasBusy(false);
    }
  }

  async function handleAttributeSubmit(event: FormEvent) {
    event.preventDefault();
    const key = attrKeyInput.trim();
    if (!key || key.startsWith("connection:") || attrBusy || !onUpsertAttribute) return;
    setAttrBusy(true);
    try {
      const ok = await onUpsertAttribute(entity.id, key, attrValueInput);
      if (ok) {
        setAttrKeyInput("");
        setAttrValueInput("");
      }
    } finally {
      setAttrBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      {/* Header & Scene Attachment */}
      <div className="story-heading">
        <Portrait entry={entity} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="rounded bg-[var(--surface-subtle)] px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-[var(--ink-secondary)]">
              {KIND_LABELS[entity.kind]}
            </span>
            {selectedSceneId && isAttached && (
              <span
                data-testid={`bible-entity-attached-badge-${entity.id}`}
                className="rounded bg-[var(--status-ok-bg)] px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-[var(--status-ok-ink)]"
              >
                In Scene
              </span>
            )}
          </div>
          <h3 data-testid={`bible-entity-label-${entity.id}`} className="studio-detail-title">
            {entity.authorLabel}
          </h3>
        </div>
      </div>

      {/* Scene Attachment & Edit/Remove Footer */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-2">
        {selectedSceneId ? (
          <button
            type="button"
            data-testid={
              isAttached ? `bible-detach-btn-${entity.id}` : `bible-attach-btn-${entity.id}`
            }
            disabled={isMutatingThis}
            onClick={() => void onToggleAttachment(entity.id, isAttached)}
            title={
              selectedSceneTitle
                ? `${isAttached ? "Detach from" : "Attach to"} ${selectedSceneTitle}`
                : undefined
            }
            className={`rounded px-2 py-1 text-xs font-medium transition disabled:opacity-50 ${
              isAttached
                ? "border border-[var(--accent-primary)] bg-[var(--accent-soft)] text-[var(--accent-ink)] hover:opacity-90"
                : "border border-[var(--border-strong)] bg-[var(--surface-subtle)] text-[var(--ink-primary)] hover:bg-[var(--surface-hover)]"
            }`}
          >
            {attachingEntityId === entity.id
              ? "Updating..."
              : isAttached
                ? "Detach from Scene"
                : "Attach to Scene"}
          </button>
        ) : (
          <span className="text-[11px] text-[var(--ink-muted)]">Select a scene to attach</span>
        )}

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            data-testid={`bible-edit-btn-${entity.id}`}
            onClick={() => onBeginEdit(entity)}
            disabled={isMutatingThis}
            className="rounded border border-[var(--border-strong)] px-2 py-1 text-xs text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] disabled:opacity-50"
          >
            Edit
          </button>

          {isConfirmingRemove ? (
            <>
              <button
                type="button"
                data-testid={`bible-remove-confirm-${entity.id}`}
                onClick={() => void onConfirmRemove(entity.id)}
                disabled={isMutatingThis}
                className="rounded bg-[var(--status-danger-dot)] px-2 py-1 text-xs font-medium text-white hover:opacity-90 disabled:opacity-50"
              >
                {submittingRemoveId === entity.id ? "Removing..." : "Confirm Remove"}
              </button>
              <button
                type="button"
                data-testid={`bible-remove-cancel-${entity.id}`}
                onClick={onCancelRemove}
                disabled={isMutatingThis}
                className="rounded border border-[var(--border-strong)] px-2 py-1 text-xs text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] disabled:opacity-50"
              >
                Cancel
              </button>
            </>
          ) : (
            <button
              type="button"
              data-testid={`bible-remove-btn-${entity.id}`}
              onClick={() => onRequestRemove(entity.id)}
              disabled={isMutatingThis}
              className="rounded border border-[var(--status-danger-dot)] bg-[var(--status-danger-bg)] px-2 py-1 text-xs text-[var(--status-danger-ink)] hover:opacity-90 disabled:opacity-50"
            >
              Remove
            </button>
          )}
        </div>
      </div>

      {/* Private Author Notes */}
      <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-subtle)] p-2.5">
        <div className="mb-1 flex flex-wrap items-center justify-between gap-1.5">
          <span className="text-[11px] font-semibold uppercase tracking-wide text-[var(--ink-muted)]">
            Private Author Notes
          </span>
          <span
            data-testid="codex-notes-locked-badge"
            className="rounded border border-[var(--border-subtle)] bg-[var(--surface-paper)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--ink-muted)]"
          >
            Locked · Never sent to AI
          </span>
        </div>
        <p
          data-testid={`bible-entity-notes-${entity.id}`}
          className={`whitespace-pre-wrap break-words text-xs ${
            entity.authorNotes ? "text-[var(--ink-secondary)]" : "italic text-[var(--ink-muted)]"
          }`}
        >
          {entity.authorNotes || "No author notes yet."}
        </p>
      </div>

      <GuidedProfile entry={entity} disabled={isMutatingThis} />
      <details className="story-extra">
        <summary>Aliases and custom details</summary>
      {/* Aliases */}
      <section aria-label="Entity aliases" data-testid="codex-aliases-section" className="space-y-2 border-t border-[var(--border-subtle)] pt-3">
        <div className="flex items-center justify-between gap-2">
          <h4 className="text-xs font-semibold uppercase tracking-wide text-[var(--ink-secondary)]">
            Aliases &amp; Nicknames
          </h4>
          <span className="text-[11px] text-[var(--ink-muted)]">Highlighted automatically while drafting</span>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {(entity.aliases ?? []).length === 0 ? (
            <span className="text-xs italic text-[var(--ink-muted)]">No aliases recorded.</span>
          ) : (
            entity.aliases.map((item) => (
              <span
                key={item.id}
                data-testid={`codex-alias-chip-${item.id}`}
                className="inline-flex items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--surface-subtle)] px-2 py-0.5 text-xs text-[var(--ink-primary)]"
              >
                <span>{item.alias}</span>
                <button
                  type="button"
                  disabled={isMutatingThis || aliasBusy || !onRemoveAlias}
                  aria-label={`Remove alias ${item.alias}`}
                  onClick={() => void onRemoveAlias?.(entity.id, item.id)}
                  className="text-[var(--ink-muted)] hover:text-[var(--status-danger-ink)]"
                >
                  ×
                </button>
              </span>
            ))
          )}
        </div>
        <form onSubmit={(e) => void handleAliasSubmit(e)} className="flex flex-wrap gap-1.5">
          <input
            type="text"
            aria-label="New alias"
            data-testid="codex-alias-input"
            value={aliasInput}
            onChange={(e) => setAliasInput(e.target.value)}
            placeholder="Add alias or title (e.g. Captain Chen)"
            maxLength={120}
            className="min-w-0 flex-1 rounded border border-[var(--border-strong)] bg-[var(--surface-paper)] px-2 py-1 text-xs text-[var(--ink-primary)]"
          />
          <button
            type="submit"
            data-testid="codex-alias-add-btn"
            disabled={!aliasInput.trim() || aliasBusy || isMutatingThis}
            className="studio-secondary min-h-7 px-2.5 py-1 text-xs"
          >
            Add alias
          </button>
        </form>
      </section>

      {/* Attributes */}
      <section aria-label="Entity attributes" data-testid="codex-attributes-section" className="space-y-2 border-t border-[var(--border-subtle)] pt-3">
        <h4 className="text-xs font-semibold uppercase tracking-wide text-[var(--ink-secondary)]">
          Custom details
        </h4>
        {custom.length === 0 ? (
          <p className="text-xs italic text-[var(--ink-muted)]">No structured attributes yet.</p>
        ) : (
          <dl className="divide-y divide-[var(--border-subtle)] rounded border border-[var(--border-subtle)] bg-[var(--surface-paper)]">
            {custom.map((attr) => (
              <div
                key={attr.id}
                data-testid={`codex-attr-row-${attr.id}`}
                className="flex items-start justify-between gap-2 px-2.5 py-1.5 text-xs"
              >
                <div className="min-w-0 flex-1">
                  <dt className="font-semibold text-[var(--ink-secondary)]">{attr.attrKey}</dt>
                  <dd className="break-words text-[var(--ink-primary)]">{attr.attrValue || "—"}</dd>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    onClick={() => {
                      setAttrKeyInput(attr.attrKey);
                      setAttrValueInput(attr.attrValue);
                    }}
                    className="studio-secondary min-h-6 px-1.5 py-0 text-[11px]"
                  >
                    Edit
                  </button>
                  <button
                    type="button"
                    aria-label={`Remove attribute ${attr.attrKey}`}
                    disabled={isMutatingThis || attrBusy || !onRemoveAttribute}
                    onClick={() => void onRemoveAttribute?.(entity.id, attr.id)}
                    className="studio-secondary min-h-6 px-1.5 py-0 text-[11px]"
                  >
                    ×
                  </button>
                </div>
              </div>
            ))}
          </dl>
        )}
        <form onSubmit={(e) => void handleAttributeSubmit(e)} className="grid gap-1.5 sm:grid-cols-[1fr_1.4fr_auto]">
          <input
            type="text"
            aria-label="Attribute key"
            data-testid="codex-attr-key-input"
            value={attrKeyInput}
            onChange={(e) => setAttrKeyInput(e.target.value)}
            placeholder="Key (e.g. Motivation)"
            maxLength={120}
            className="rounded border border-[var(--border-strong)] bg-[var(--surface-paper)] px-2 py-1 text-xs text-[var(--ink-primary)]"
          />
          <input
            type="text"
            aria-label="Attribute value"
            data-testid="codex-attr-value-input"
            value={attrValueInput}
            onChange={(e) => setAttrValueInput(e.target.value)}
            placeholder="Value (e.g. Find the missing logbook)"
            maxLength={4000}
            className="rounded border border-[var(--border-strong)] bg-[var(--surface-paper)] px-2 py-1 text-xs text-[var(--ink-primary)]"
          />
          <button
            type="submit"
            data-testid="codex-attr-save-btn"
            disabled={!attrKeyInput.trim() || attrKeyInput.trim().startsWith("connection:") || attrBusy || isMutatingThis}
            className="studio-secondary min-h-7 px-2.5 py-1 text-xs"
          >
            Save
          </button>
        </form>
      </section>

      </details>
      <details className="story-extra">
        <summary>Canon and timeline</summary>
      {/* Chronological Canon Progression */}
      <section
        aria-label="Canonical timeline progression"
        data-testid="codex-progression-track"
        className="space-y-2.5 border-t border-[var(--border-subtle)] pt-3"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h4 className="text-xs font-semibold uppercase tracking-wide text-[var(--ink-secondary)]">
              Approved facts
            </h4>
            <p className="text-[11px] text-[var(--ink-muted)]">
              Chronological facts ordered by world time
            </p>
          </div>
          {tree && (
            <button
              type="button"
              data-testid="codex-quick-add-fact-btn"
              disabled={!csrfToken || isMutatingThis}
              onClick={() => setQuickFactOpen(true)}
              className="studio-primary min-h-7 px-2.5 py-1 text-xs"
            >
              + Quick-Add Fact
            </button>
          )}
        </div>

        {canonError && <p role="alert" className="text-xs text-[var(--status-danger-ink)]">{canonError}</p>}
        {canonLoading && entityTimeline.length === 0 && (
          <p className="text-xs text-[var(--ink-muted)]">Loading timeline…</p>
        )}
        {!canonLoading && entityTimeline.length === 0 && (
          <p className="text-xs italic text-[var(--ink-muted)]">
            No approved canon facts linked to {entity.authorLabel} yet.
          </p>
        )}

        <ol className="space-y-2">
          {entityTimeline.map((item) => {
            const { fact } = item;
            const summary = describeCanonFact(item, entityNameMap);
            const fromPoint = fact.worldFromId ? worldPointMap.get(fact.worldFromId) : null;
            const toPoint = fact.worldToId ? worldPointMap.get(fact.worldToId) : null;
            const intervalLabel =
              fact.temporalMode === "atemporal"
                ? "Timeless"
                : `${fromPoint ? `#${fromPoint.ordinal} ${fromPoint.label}` : "Unknown start"} → ${
                    toPoint ? `#${toPoint.ordinal} ${toPoint.label}` : "Open-ended"
                  }`;
            const badge = AUDIENCE_BADGE[fact.audience];

            return (
              <li
                key={item.versionId}
                data-testid={`codex-timeline-item-${item.logicalId}`}
                className="rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-paper)] p-2.5 text-xs"
              >
                <div className="flex flex-wrap items-center justify-between gap-1.5">
                  <span className="font-mono text-[11px] text-[var(--ink-secondary)]">
                    [{intervalLabel}]
                  </span>
                  <div className="flex flex-wrap items-center gap-1">
                    <span className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${badge.className}`}>
                      {badge.label}
                    </span>
                    {item.freshness === "stale" && (
                      <span className="rounded bg-[var(--status-warn-bg)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--status-warn-ink)]">
                        Stale
                      </span>
                    )}
                    {item.lifecycle === "retracted" && (
                      <span className="rounded bg-[var(--status-danger-bg)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--status-danger-ink)]">
                        Retracted
                      </span>
                    )}
                  </div>
                </div>
                <p className="mt-1 font-medium text-[var(--ink-primary)]">{summary.title}</p>
                <p className="text-[11px] text-[var(--ink-muted)]">{summary.subtitle}</p>
                {fact.evidence.map((span, idx) => (
                  <blockquote
                    key={idx}
                    className="mt-1.5 rounded border-l-2 border-[var(--accent-primary)] bg-[var(--surface-subtle)] px-2 py-1 text-[11px]"
                  >
                    <p className="italic text-[var(--ink-secondary)]">“{span.quote}”</p>
                    <div className="mt-1 flex flex-wrap items-center justify-between gap-2 text-[var(--ink-muted)]">
                      <span>{sceneTitleMap.get(span.sceneId) ?? "Scene evidence"}</span>
                      {onJumpToScene && (
                        <button
                          type="button"
                          data-testid="codex-jump-scene-btn"
                          onClick={() => onJumpToScene(span.sceneId)}
                          className="font-medium text-[var(--accent-ink)] underline-offset-2 hover:underline"
                        >
                          Open in Write
                        </button>
                      )}
                    </div>
                  </blockquote>
                ))}
              </li>
            );
          })}
        </ol>
      </section>

      </details>
      {quickFactOpen && tree && (
        <QuickFactDrawer
          entity={entity}
          entities={entities}
          tree={tree}
          worldTimePoints={worldTimePoints}
          existingFacts={catalogItems}
          defaultWorldPointId={selectedSceneWorldPointId}
          contextEpoch={Math.max(tree.contextEpoch, catalogEpoch)}
          csrfToken={csrfToken}
          onClose={() => setQuickFactOpen(false)}
          onCreated={(nextEpoch) => {
            setQuickFactOpen(false);
            setCatalogEpoch(nextEpoch);
            setCanonRefreshTick((t) => t + 1);
            onCanonChanged?.(nextEpoch);
          }}
        />
      )}
    </div>
  );
}
