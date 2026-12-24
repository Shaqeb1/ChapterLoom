"use client";

import { useEffect, useRef, useState } from "react";
import type { CanonFact, CanonKind } from "../domain/canon-command.ts";
import { getCanonPredicate, listCanonPredicates } from "../domain/canon-predicates.ts";
import type { CanonCatalogItem } from "../services/canon-catalog-service.ts";
import type { EntityDto } from "../services/manuscript-service.ts";
import { CanonEvidenceFields } from "./canon-evidence-fields.tsx";
import {
  CanonField, CanonSelect, canonKindLabel, canonKinds, fieldClass, primaryButton, secondaryButton, type CanonOption,
} from "./canon-controls.tsx";

type Draft = CanonCatalogItem["fact"];
const worldKinds: readonly CanonKind[] = ["state", "relationship", "event", "knowledge"];
const choices = (values: readonly string[]) => values.map((id) => ({ id, label: id.replaceAll("_", " ") }));

function describeFact(item: CanonCatalogItem): string {
  const { kind, predicate, value } = item.fact;
  return `${canonKindLabel[kind]} · ${predicate || kind}${Object.values(value).filter(Boolean).length ? ` · ${Object.values(value).filter(Boolean).join(" · ").slice(0, 100)}` : ""} · v${item.versionNo}`;
}

function blankFact(kind: CanonKind, revealBoundaryId: string, worldFromId: string | null): Draft {
  const predicate = kind === "state" || kind === "relationship" ? listCanonPredicates(kind)[0]
    : kind === "name" ? "display_name" : kind === "knowledge" ? "knows" : "";
  const value: Record<string, string> = kind === "proposition" ? { truth: "unknown" } : kind === "event" ? { description: "" } : {};
  return {
    kind, predicate, value, revealBoundaryId, worldFromId, worldToId: null, hideBoundaryId: null,
    audience: "restricted", temporalMode: worldKinds.includes(kind) ? "world" : "atemporal",
    subjectEntityId: null, objectEntityId: null, targetVersion: null, sourceRevisionId: null,
    evidence: [], dependencies: [], participants: kind === "event" ? [{ entityId: "", role: "participant" }] : [],
  };
}

export function CanonFactForm({ item, projectId, startBoundary, defaultWorldPoint, selectedSceneId, scenes,
  boundaryOptions, worldOptions, entities, items, onSave, onClose }: {
  item: CanonCatalogItem | null; projectId: string; startBoundary: string; defaultWorldPoint: string | null;
  selectedSceneId: string | null; scenes: CanonOption[]; boundaryOptions: CanonOption[]; worldOptions: CanonOption[];
  entities: EntityDto[]; items: CanonCatalogItem[]; onSave: (fact: CanonFact) => Promise<void>; onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [draft, setDraft] = useState<Draft>(() => item
    ? { ...item.fact, dependencies: item.fact.dependencies.filter((id) => id !== item.fact.targetVersion) }
    : blankFact("state", startBoundary, defaultWorldPoint));
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  useEffect(() => { dialog.current?.showModal(); }, []);

  const { kind, predicate } = draft;
  const policy = getCanonPredicate(kind, predicate);
  const subjectRequired = kind === "state" || kind === "relationship" || kind === "knowledge" || kind === "name";
  const entityOptions = (requiredKind?: EntityDto["kind"]) => entities.filter((entity) => !requiredKind || entity.kind === requiredKind)
    .map((entity) => ({ id: entity.id, label: entity.authorLabel }));
  const activeItems = items.filter((fact) => fact.lifecycle === "active" && fact.freshness === "valid" && fact.versionId !== item?.versionId);
  const targetOptions = activeItems.filter(({ fact }) => fact.kind !== "knowledge").map((fact) => ({ id: fact.versionId, label: describeFact(fact) }));
  const dependencyOptions = activeItems.map((fact) => ({ id: fact.versionId, label: describeFact(fact) }));
  const predicates = kind === "state" || kind === "relationship" ? listCanonPredicates(kind)
    : kind === "name" ? ["display_name", "alias"] : kind === "knowledge" ? ["knows", "believes", "suspects", "disbelieves"] : null;

  const patch = (change: Partial<Draft>) => setDraft((previous) => ({ ...previous, ...change }));
  function input(label: string, key: string, options: { required?: boolean; multiline?: boolean } = {}) {
    const props = {
      className: fieldClass, value: draft.value[key] ?? "", required: options.required,
      onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => patch({ value: { ...draft.value, [key]: event.target.value } }),
    };
    return <CanonField label={label}>{options.multiline ? <textarea {...props} rows={3} /> : <input {...props} />}</CanonField>;
  }

  async function save() {
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      const value = { ...draft.value };
      if (policy?.payload === "membership" && !value.role?.trim()) delete value.role;
      await onSave({
        ...draft, value,
        worldFromId: draft.temporalMode === "world" ? draft.worldFromId : null,
        worldToId: draft.temporalMode === "world" ? draft.worldToId : null,
        evidence: draft.evidence.map(({ sceneId: _sceneId, current: _current, ...span }) => span),
      });
      onClose();
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : "Could not save canon.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <dialog ref={dialog} aria-labelledby="canon-form-title" onCancel={(event) => {
      event.preventDefault();
      if (!saving) onClose();
    }} className="m-auto w-[calc(100%-1.5rem)] max-w-2xl rounded-xl border border-[var(--border-strong)] bg-[var(--surface-elevated)] text-[var(--ink-primary)] shadow-xl backdrop:bg-black/40">
      <form onSubmit={(event) => { event.preventDefault(); void save(); }}>
        <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-4 py-3 sm:px-6">
          <h2 id="canon-form-title" className="font-serif text-xl font-semibold">{item ? "Edit canon fact" : "New canon fact"}</h2>
          {item && <span className="text-xs text-[var(--ink-muted)]">Version {item.versionNo} · {item.freshness}</span>}
        </div>
        <fieldset disabled={saving} className="max-h-[65dvh] space-y-4 overflow-auto px-4 py-4 sm:px-6">
          <div className="grid gap-3 sm:grid-cols-2">
            <CanonSelect label="Canon kind" value={kind} options={canonKinds.map((id) => ({ id, label: canonKindLabel[id] }))}
              disabled={item !== null} onChange={(id) => setDraft(blankFact(id as CanonKind, startBoundary, defaultWorldPoint))} />
            {predicates ? <CanonSelect label="Predicate" value={predicate} options={choices(predicates)} onChange={(id) => patch({
              predicate: id, ...(kind === "relationship" && { objectEntityId: null, value: {} }),
            })} /> : (kind === "lore" || kind === "style") && (
              <CanonField label="Rule category"><input className={fieldClass} required maxLength={120} value={predicate} onChange={(event) => patch({ predicate: event.target.value })} /></CanonField>
            )}
            {(subjectRequired || kind !== "style") && (
              <CanonSelect label={kind === "knowledge" ? "Knower" : "Subject"} value={draft.subjectEntityId ?? ""}
                options={entityOptions(kind === "knowledge" ? "character" : policy?.subjectKind)}
                empty={subjectRequired ? "Choose an entity" : "No subject"} required={subjectRequired} onChange={(id) => patch({ subjectEntityId: id || null })} />
            )}
            {kind === "relationship" && <CanonSelect label="Object" value={draft.objectEntityId ?? ""} options={entityOptions(policy?.objectKind)}
              empty="Choose an entity" required onChange={(id) => patch({ objectEntityId: id || null })} />}
            {kind === "knowledge" && <CanonSelect label="Target canon version" value={draft.targetVersion ?? ""} options={targetOptions}
              empty="Choose a canon version" required onChange={(id) => patch({ targetVersion: id || null })} />}
          </div>

          {policy?.payload === "value" && input("Value", "value", { required: true })}
          {policy?.payload === "membership" && input("Membership role", "role")}
          {kind === "name" && input("Name or alias", "text", { required: true })}
          {(kind === "lore" || kind === "style") && input("Rule text", "text", { required: true, multiline: true })}
          {kind === "knowledge" && input("Author note", "note", { multiline: true })}
          {kind === "proposition" && <div className="space-y-3">
            {input("Claim wording", "claim", { required: true, multiline: true })}
            <CanonSelect label="Objective truth" value={draft.value.truth} options={choices(["true", "false", "unknown"])} onChange={(truth) => patch({ value: { ...draft.value, truth } })} />
          </div>}
          {kind === "event" && <div className="space-y-3">
            {input("Event title", "title", { required: true })}
            {input("Event description", "description", { multiline: true })}
            <fieldset className="space-y-2 rounded border border-[var(--border-subtle)] p-2">
              <legend className="px-1 text-xs font-semibold">Event participants</legend>
              {draft.participants.map((participant, index) => (
                <div className="grid items-end gap-2 sm:grid-cols-[1fr_1fr_auto]" key={index}>
                  <CanonSelect label={`Participant ${index + 1}`} value={participant.entityId} options={entityOptions()} empty="Choose an entity" required
                    onChange={(entityId) => patch({ participants: draft.participants.map((row, at) => at === index ? { ...row, entityId } : row) })} />
                  <CanonField label={`Role ${index + 1}`}><input className={fieldClass} required value={participant.role}
                    onChange={(event) => patch({ participants: draft.participants.map((row, at) => at === index ? { ...row, role: event.target.value } : row) })} /></CanonField>
                  {draft.participants.length > 1 && <button type="button" className={secondaryButton}
                    onClick={() => patch({ participants: draft.participants.filter((_, at) => at !== index) })}>Remove {index + 1}</button>}
                </div>
              ))}
              <button type="button" className={secondaryButton} onClick={() => patch({ participants: [...draft.participants, { entityId: "", role: "participant" }] })}>Add participant</button>
            </fieldset>
          </div>}

          <fieldset className="grid gap-3 rounded-lg border border-[var(--border-subtle)] p-3 sm:grid-cols-2">
            <legend className="px-1.5 text-sm font-semibold">Timing and visibility</legend>
            <CanonSelect label="Audience" value={draft.audience} options={[{ id: "public", label: "Public · common knowledge" }, { id: "restricted", label: "Restricted" }, { id: "author", label: "Author only" }]}
              onChange={(audience) => patch({ audience: audience as Draft["audience"] })} />
            {draft.temporalMode === "world" && <>
              <CanonSelect label="World start" value={draft.worldFromId ?? ""} options={worldOptions} empty="Choose a world point" required onChange={(id) => patch({ worldFromId: id || null })} />
              <CanonSelect label="World end (exclusive)" value={draft.worldToId ?? ""} options={worldOptions} empty="Open-ended" onChange={(id) => patch({ worldToId: id || null })} />
            </>}
            <CanonSelect label="Reveal boundary" value={draft.revealBoundaryId} options={boundaryOptions} required onChange={(revealBoundaryId) => patch({ revealBoundaryId })} />
          </fieldset>

          <details
            data-testid="canon-fact-advanced"
            open={Boolean(draft.hideBoundaryId || draft.dependencies.length > 0 || (draft.temporalMode === "atemporal" && !worldKinds.includes(kind)))}
            className="rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-subtle)] p-3"
          >
            <summary className="cursor-pointer text-xs font-semibold text-[var(--ink-secondary)]">
              Advanced timing &amp; dependencies
              {draft.dependencies.length > 0 ? ` (${draft.dependencies.length})` : ""}
            </summary>
            <div className="mt-3 grid gap-3 sm:grid-cols-2">
              <CanonSelect label="Effective time" value={draft.temporalMode} options={choices(["world", "atemporal"])} disabled={worldKinds.includes(kind)}
                onChange={(time) => patch({ temporalMode: time as Draft["temporalMode"], worldFromId: defaultWorldPoint, worldToId: null })} />
              <CanonSelect label="Hide boundary (exclusive)" value={draft.hideBoundaryId ?? ""} options={boundaryOptions} empty="Always revealed afterward" onChange={(id) => patch({ hideBoundaryId: id || null })} />
              {(dependencyOptions.length > 0 || draft.dependencies.length > 0) && (
                <div className="sm:col-span-2">
                  <CanonField label="Additional exact-version dependencies">
                    <select className={fieldClass} multiple size={4} value={draft.dependencies} onChange={(event) => patch({
                      dependencies: Array.from(event.target.selectedOptions, (option) => option.value),
                    })}>
                      {dependencyOptions.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
                      {draft.dependencies.filter((id) => !dependencyOptions.some((option) => option.id === id)).map((id) => <option key={id} value={id}>Unavailable ({id})</option>)}
                    </select>
                  </CanonField>
                </div>
              )}
            </div>
          </details>

          <CanonEvidenceFields projectId={projectId} scenes={scenes} selectedSceneId={selectedSceneId} evidence={draft.evidence}
            sourceRevisionId={draft.sourceRevisionId} onChange={(evidence, sourceRevisionId) => patch({ evidence, sourceRevisionId })} />
        </fieldset>
        {error && <p role="alert" className="mx-4 mb-2 rounded bg-[var(--status-danger-bg)] p-2 text-sm text-[var(--status-danger-ink)]">{error}</p>}
        <div className="flex justify-end gap-2 border-t border-[var(--border-subtle)] px-4 py-3 sm:px-6">
          <button type="button" className={secondaryButton} onClick={onClose} disabled={saving}>Cancel</button>
          <button type="submit" className={primaryButton} disabled={saving}>{saving ? "Saving…" : item ? "Save new version" : "Create canon fact"}</button>
        </div>
      </form>
    </dialog>
  );
}
