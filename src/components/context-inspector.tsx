"use client";

import { useEffect, useRef, useState } from "react";
import { getCanonPredicate, listCanonPredicates } from "../domain/canon-predicates.ts";
import type { AuthorStateInspection, SceneStateMode, SceneStateProjection, StateProjection, WithheldReason } from "../domain/scene-state.ts";
import type { EntityDto, SceneTreeNodeDto } from "../services/manuscript-service.ts";
import { CanonSelect, canonJson, canonKindLabel, secondaryButton } from "./canon-controls.tsx";

type SafeResult = SceneStateProjection & { contextEpoch: number; sourceRevisionId: string; mode: SceneStateMode; boundary: "entry" | "exit" };
type AuthorResult = AuthorStateInspection & { contextEpoch: number; sourceRevisionId: string };
const reasonLabel: Record<WithheldReason, string> = {
  author_only: "Author-only audience", not_revealed: "Outside the reveal window", outside_world: "Outside the effective world time",
  pov_access: "Unavailable to this viewpoint", stale: "Stale canon or evidence", conflict: "Conflicting canon intervals",
  invalid_anchor: "Invalid or archived anchor", another_pov: "Knowledge belongs to another viewpoint",
  target_ineligible: "Claim or target is ineligible", retracted: "Retracted canon",
};

export function ContextInspector({ projectId, scene, revisionId, entities, epoch, csrfToken }: {
  projectId: string; scene: SceneTreeNodeDto; revisionId: string; entities: EntityDto[]; epoch: number; csrfToken: string | null;
}) {
  const [boundary, setBoundary] = useState<"entry" | "exit">("entry");
  const [mode, setMode] = useState<SceneStateMode>("strict_pov");
  const [povOverride, setPovOverride] = useState<string | null>(null);
  const pov = povOverride ?? scene.povEntityId ?? "";
  const [slot, setSlot] = useState("");
  const [subject, setSubject] = useState("");
  const [object, setObject] = useState("");
  const [safe, setSafe] = useState<SafeResult | null>(null);
  const [author, setAuthor] = useState<AuthorResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [authorError, setAuthorError] = useState<string | null>(null);
  const [loading, setLoading] = useState<"safe" | "author" | null>(null);
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);

  const [slotKind, slotPredicate] = slot.split(":");
  const policy = getCanonPredicate(slotKind, slotPredicate);
  const options = (kind?: EntityDto["kind"]) => entities.filter((entity) => !kind || entity.kind === kind)
    .map((entity) => ({ id: entity.id, label: entity.authorLabel }));
  const worldPoint = boundary === "entry" ? scene.worldEntryLabel : scene.worldExitLabel;
  const hasPointOfView = options("character").some(entity => entity.id === pov);
  const current = safe && safe.contextEpoch >= epoch && safe.sourceRevisionId === revisionId && safe.mode === mode && safe.boundary === boundary ? safe : null;
  const privateView = current && author?.contextEpoch === current.contextEpoch && author.sourceRevisionId === current.sourceRevisionId ? author : null;
  const canInspect = Boolean(csrfToken && worldPoint && (mode === "reader_safe" || hasPointOfView) &&
    (!policy || ((policy.slot === "object" || subject) && (policy.slot === "subject" || object))));

  function reset() {
    pending.current?.abort();
    setSafe(null);
    setAuthor(null);
    setError(null);
    setAuthorError(null);
    setLoading(null);
  }

  async function inspect(source: "safe" | "author") {
    if (!canInspect || !csrfToken) return;
    pending.current?.abort();
    const request = new AbortController();
    pending.current = request;
    setLoading(source);
    setAuthor(null);
    setAuthorError(null);
    if (source === "safe") { setSafe(null); setError(null); }

    const query = new URLSearchParams({ projectId, boundary, mode });
    if (mode === "strict_pov") query.set("povEntityId", pov);
    if (policy) {
      query.set("slotKind", slotKind);
      query.set("slotPredicate", slotPredicate);
      if (subject) query.set("slotSubjectEntityId", subject);
      if (object) query.set("slotObjectEntityId", object);
    }
    try {
      const endpoint = source === "safe" ? "state" : "author-inspection";
      const response = await fetch(`/api/v1/scenes/${encodeURIComponent(scene.id)}/${endpoint}?${query}`, {
        cache: "no-store", signal: request.signal,
        ...(source === "author" && { headers: { "X-CSRF-Token": csrfToken } }),
      });
      if (source === "author") {
        const result = await canonJson<AuthorResult>(response);
        if (!request.signal.aborted) {
          if (!current || result.contextEpoch !== current.contextEpoch || result.sourceRevisionId !== current.sourceRevisionId) {
            setAuthorError("The context changed. Inspect the scene again before showing withheld facts.");
          } else setAuthor(result);
        }
      } else {
        const result = await canonJson<SafeResult>(response);
        if (!request.signal.aborted) setSafe(result);
      }
    } catch (problem) {
      if (!request.signal.aborted) (source === "author" ? setAuthorError : setError)(problem instanceof Error ? problem.message : "Could not inspect the scene.");
    } finally {
      if (!request.signal.aborted) setLoading(null);
    }
  }

  const names = new Map(current?.facts.flatMap((fact) => fact.kind === "name" && fact.predicate === "display_name" && fact.subjectRef
    ? [[fact.subjectRef, fact.value.text] as const] : []) ?? []);
  const display = (ref: string | null) => ref ? names.get(ref) ?? `Entity ${ref.slice(-6)}` : null;
  function face(fact: StateProjection) {
    return <>
      <span className="text-xs font-semibold text-[var(--ink-secondary)]">{[canonKindLabel[fact.kind], fact.predicate?.replaceAll("_", " "), display(fact.subjectRef), display(fact.objectRef)].filter(Boolean).join(" · ")}</span>
      {Object.values(fact.value).map((value, index) => <span key={index} className="block whitespace-pre-wrap break-words">{value}</span>)}
      <span className="block text-xs text-[var(--ink-muted)]">Source version <code className="[overflow-wrap:anywhere]">{fact.sourceVersionId}</code></span>
    </>;
  }

  return (
    <aside aria-label="Context inspector" className="studio-library studio-scene-tool">
      <header className="studio-panel-head"><div><h2>Context inspector</h2><p>{scene.title}</p></div></header>
      <form className="studio-tool-fields" onSubmit={(event) => { event.preventDefault(); void inspect("safe"); }}>
        <div role="group" aria-label="Scene boundary" className="studio-filters studio-boundaries">
          {(["entry", "exit"] as const).map((edge) => <button type="button" key={edge} aria-pressed={boundary === edge}
            onClick={() => { if (boundary !== edge) { reset(); setBoundary(edge); } }}>{edge === "entry" ? "Before scene" : "After scene"}</button>)}
        </div>
        <CanonSelect label="Context mode" value={mode} options={[{ id: "strict_pov", label: "Strict POV" }, { id: "reader_safe", label: "Reader safe" }]}
          onChange={(value) => { reset(); setMode(value as SceneStateMode); }} />
        <CanonSelect label="Point of view" value={pov} options={options("character")} empty="Choose a viewpoint" disabled={mode !== "strict_pov"}
          required={mode === "strict_pov"} onChange={(value) => { reset(); setPovOverride(value); }} />
        <p className="studio-scope-note">{worldPoint ? `World time · ${worldPoint}` : "Open Scene details in Write to set the time for this boundary."}</p>
        {mode === "strict_pov" && !hasPointOfView && <p className="studio-scope-note">Choose a viewpoint for Strict POV.</p>}
        <details>
          <summary className="cursor-pointer text-xs font-semibold">Check a state slot</summary>
          <div className="mt-2 space-y-2">
            <CanonSelect label="State slot" value={slot} empty="All eligible facts" options={(["state", "relationship"] as const).flatMap((kind) =>
              listCanonPredicates(kind).map((predicate) => ({ id: `${kind}:${predicate}`, label: predicate.replaceAll("_", " ") })))}
            onChange={(value) => { reset(); setSlot(value); setSubject(""); setObject(""); }} />
            {policy && policy.slot !== "object" && <CanonSelect label="Slot subject" value={subject} options={options(policy.subjectKind)} empty="Choose a subject" required
              onChange={(value) => { reset(); setSubject(value); }} />}
            {policy && policy.slot !== "subject" && <CanonSelect label="Slot object" value={object} options={options(policy.objectKind)} empty="Choose an object" required
              onChange={(value) => { reset(); setObject(value); }} />}
          </div>
        </details>
        <button type="submit" className="studio-primary" disabled={!canInspect || loading !== null}>{loading === "safe" ? "Inspecting…" : "Inspect context"}</button>
      </form>
      {error && <p role="alert" className="text-sm text-[var(--status-danger-ink)]">{error}</p>}
      {safe && !current && <p role="status" className="text-xs text-[var(--ink-muted)]">{safe.sourceRevisionId !== revisionId && safe.contextEpoch >= epoch
        ? "The saved scene changed. Reload the scene to inspect the latest revision."
        : "The context changed. Inspect this scene again."}</p>}
      {current && (
        <section aria-label="Eligible context" className="studio-tool-fields studio-tool-divider">
          <h3 className="text-sm font-semibold">Eligible context</h3>
          {current.slot && <p role="status" className="text-sm">{current.slot.status === "unknown" ? "Not established at this point" : `Resolved slot: ${Object.values(current.slot.fact.value).join(" · ") || "available"}`}</p>}
          {current.facts.length === 0 && current.knowledge.length === 0 && <p className="text-xs text-[var(--ink-muted)]">No eligible facts at this boundary.</p>}
          <ul className="space-y-1.5">{current.facts.map((fact) => <li key={fact.sourceVersionId} className="studio-card">{face(fact)}</li>)}</ul>
          {current.knowledge.length > 0 && <div className="space-y-2">
            <h4 className="text-xs font-semibold">POV knowledge and beliefs</h4>
            <ul className="space-y-1.5">{current.knowledge.map((record) => <li key={record.sourceVersionId} className="rounded border border-[var(--border-subtle)] bg-[var(--surface-paper)] p-2 text-sm text-[var(--ink-primary)]">
              <span className="block font-medium capitalize">{record.stance}</span>{face(record.target)}
              <span className="block text-xs text-[var(--ink-muted)]">Knowledge version <code className="[overflow-wrap:anywhere]">{record.sourceVersionId}</code></span>
            </li>)}</ul>
          </div>}
        </section>
      )}
      {current && <section aria-label="Author-only inspection" className="studio-tool-fields studio-withheld">
        <h3 className="text-xs font-semibold text-[var(--status-warn-ink)]">Author-only inspection</h3>
        {privateView ? <>
          <button type="button" className={secondaryButton} onClick={() => setAuthor(null)}>Hide withheld facts</button>
          {privateView.slot && <p className="text-xs font-semibold">Slot status: {privateView.slot.status.replaceAll("_", " ")}</p>}
          {privateView.withheld.length === 0 ? <p className="text-xs">No withheld facts at this boundary.</p> : <ul className="max-h-72 space-y-1 overflow-auto">
            {privateView.withheld.map((fact) => <li key={fact.versionId} className="rounded border border-[var(--status-warn-dot)] bg-[var(--surface-paper)] p-2 text-xs text-[var(--ink-primary)] [overflow-wrap:anywhere]">
              <p className="font-semibold">{reasonLabel[fact.reason]}</p>
              <p>{[canonKindLabel[fact.kind], fact.predicate, ...Object.values(fact.value)].filter(Boolean).join(" · ")}</p>
              <code>{fact.versionId}</code>
            </li>)}
          </ul>}
        </> : <button type="button" className={secondaryButton} disabled={loading !== null} onClick={() => void inspect("author")}>
          {loading === "author" ? "Loading withheld facts…" : "Show withheld facts"}</button>}
        {authorError && <p role="alert" className="text-xs text-[var(--status-danger-ink)]">{authorError}</p>}
      </section>}
    </aside>
  );
}
