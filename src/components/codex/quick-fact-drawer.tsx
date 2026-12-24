"use client";

import { useState, type FormEvent } from "react";
import type { CanonFact, CanonKind } from "../../domain/canon-command.ts";
import { listCanonPredicates } from "../../domain/canon-predicates.ts";
import type { readCanonCatalog } from "../../services/canon-catalog-service.ts";
import type { EntityDto, ProjectTreeDto, WorldTimePointDto } from "../../services/manuscript-service.ts";
import { CanonField, CanonSelect, canonJson, fieldClass, primaryButton, secondaryButton } from "../canon-controls.tsx";
import { StudioDialog } from "../studio-dialog.tsx";

type QuickTemplate = "proposition" | "state" | "relationship" | "name" | "event";
type CanonCatalogItem = ReturnType<typeof readCanonCatalog>["items"][number];

interface QuickFactDrawerProps {
  entity: EntityDto;
  entities: EntityDto[];
  tree: ProjectTreeDto;
  worldTimePoints: WorldTimePointDto[];
  existingFacts: CanonCatalogItem[];
  defaultWorldPointId: string | null;
  contextEpoch: number;
  csrfToken: string | null;
  onClose: () => void;
  onCreated: (contextEpoch: number) => void;
}

export function collectTreeBoundaryOptions(tree: ProjectTreeDto): {
  startBoundaryId: string;
  options: Array<{ id: string; label: string }>;
} {
  const fromProject =
    "projectStartBoundaryId" in tree.project && typeof tree.project.projectStartBoundaryId === "string"
      ? tree.project.projectStartBoundaryId
      : "";
  const fromTree =
    "projectStartBoundaryId" in tree && typeof tree.projectStartBoundaryId === "string"
      ? tree.projectStartBoundaryId
      : "";
  const startBoundaryId = fromProject || fromTree;
  const options: Array<{ id: string; label: string }> = startBoundaryId
    ? [{ id: startBoundaryId, label: "Before book begins (Story start)" }]
    : [];
  for (const book of tree.books) {
    for (const chapter of book.chapters) {
      for (const scene of chapter.scenes) {
        if (scene.entryBoundaryId) {
          options.push({
            id: scene.entryBoundaryId,
            label: `Before ${book.title} / ${chapter.title} / ${scene.title}`,
          });
        }
        if (scene.exitBoundaryId) {
          options.push({
            id: scene.exitBoundaryId,
            label: `After ${book.title} / ${chapter.title} / ${scene.title}`,
          });
        }
      }
    }
  }
  return { startBoundaryId: startBoundaryId || options[0]?.id || "", options };
}

function makeClientKey(): string {
  return `ui_${globalThis.crypto.randomUUID().replaceAll("-", "").slice(0, 20)}`;
}

export function QuickFactDrawer({
  entity,
  entities,
  tree,
  worldTimePoints,
  existingFacts,
  defaultWorldPointId,
  contextEpoch,
  csrfToken,
  onClose,
  onCreated,
}: QuickFactDrawerProps) {
  const { startBoundaryId, options: boundaryOptions } = collectTreeBoundaryOptions(tree);
  const orderedWorldPoints = [...worldTimePoints].sort((a, b) => a.ordinal - b.ordinal);
  const initialWorldId = defaultWorldPointId ?? orderedWorldPoints[0]?.id ?? "";

  const [template, setTemplate] = useState<QuickTemplate>("proposition");
  const [audience, setAudience] = useState<"public" | "restricted" | "author">("public");
  const [temporalMode, setTemporalMode] = useState<"world" | "atemporal">("world");
  const [worldFromId, setWorldFromId] = useState(initialWorldId);
  const [worldToId, setWorldToId] = useState("");
  const [revealBoundaryId, setRevealBoundaryId] = useState(startBoundaryId);
  const [hideBoundaryId, setHideBoundaryId] = useState("");
  const [dependencies, setDependencies] = useState<string[]>([]);

  // Template inputs
  const [claim, setClaim] = useState("");
  const [truth, setTruth] = useState<"true" | "false" | "unknown">("true");
  const [stateValue, setStateValue] = useState("");
  const [relPredicate, setRelPredicate] = useState<string>(listCanonPredicates("relationship")[0] ?? "location");
  const [objectEntityId, setObjectEntityId] = useState("");
  const [relTextValue, setRelTextValue] = useState("");
  const [namePredicate, setNamePredicate] = useState<"alias" | "display_name">("alias");
  const [nameText, setNameText] = useState("");
  const [eventTitle, setEventTitle] = useState("");
  const [eventDescription, setEventDescription] = useState("");
  const [eventRole, setEventRole] = useState("participant");

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const relationshipCandidates = entities.filter((candidate) => {
    if (candidate.archived || candidate.id === entity.id) return false;
    if (relPredicate === "location") return candidate.kind === "location";
    if (relPredicate === "owns") return candidate.kind === "item";
    return true;
  });

  const worldOptions = orderedWorldPoints.map((pt) => ({ id: pt.id, label: `#${pt.ordinal} ${pt.label}` }));

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (!csrfToken) {
      setError("Author session token is still loading.");
      return;
    }

    const effectiveTemporalMode: "world" | "atemporal" =
      template === "name" || template === "proposition" ? temporalMode : "world";
    if (effectiveTemporalMode === "world" && !worldFromId) {
      setError("Select or create a world-time point before recording a timeline fact.");
      return;
    }

    let kind: CanonKind = template;
    let predicate = "";
    let subjectEntityId: string | null = entity.id;
    let targetObjectId: string | null = null;
    let value: Record<string, string> = {};
    let participants: Array<{ entityId: string; role: string }> = [];

    if (template === "proposition") {
      kind = "proposition";
      predicate = "";
      value = { claim: claim.trim(), truth };
    } else if (template === "state") {
      kind = "state";
      predicate = "hand_injury";
      value = { value: stateValue.trim() };
    } else if (template === "relationship") {
      kind = "relationship";
      predicate = relPredicate;
      targetObjectId = objectEntityId;
      if (relPredicate === "trust_level") {
        value = { value: relTextValue.trim() };
      } else if (relPredicate === "member_of") {
        value = relTextValue.trim() ? { role: relTextValue.trim() } : {};
      } else {
        value = {};
      }
    } else if (template === "name") {
      kind = "name";
      predicate = namePredicate;
      value = { text: nameText.trim() };
    } else {
      kind = "event";
      predicate = "";
      subjectEntityId = null;
      value = { title: eventTitle.trim(), description: eventDescription.trim() };
      participants = [{ entityId: entity.id, role: eventRole.trim() || "participant" }];
    }

    const fact: CanonFact = {
      kind,
      predicate,
      subjectEntityId,
      objectEntityId: targetObjectId,
      targetVersion: null,
      value,
      temporalMode: effectiveTemporalMode,
      worldFromId: effectiveTemporalMode === "world" ? worldFromId : null,
      worldToId: effectiveTemporalMode === "world" && worldToId ? worldToId : null,
      revealBoundaryId,
      hideBoundaryId: hideBoundaryId || null,
      audience,
      sourceRevisionId: null,
      evidence: [],
      dependencies,
      participants,
    };

    setSaving(true);
    setError(null);
    try {
      const response = await fetch("/api/v1/canon/commits", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-CSRF-Token": csrfToken },
        body: JSON.stringify({
          projectId: tree.project.id,
          expectedContextEpoch: contextEpoch,
          idempotencyKey: makeClientKey(),
          message: `Codex fact for ${entity.authorLabel}`,
          operations: [{ op: "create", fact }],
        }),
      });
      const result = await canonJson<{ contextEpoch: number }>(response);
      onCreated(result.contextEpoch);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save canon fact.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <StudioDialog title={`Quick-Add Canon Fact · ${entity.authorLabel}`} onClose={onClose}>
      <form
        data-testid="quick-fact-drawer"
        onSubmit={(e) => void handleSubmit(e)}
        className="space-y-4 text-sm"
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <CanonSelect
            label="Fact Type"
            value={template}
            options={[
              { id: "proposition", label: "Claim / Story Fact" },
              ...(entity.kind === "character" ? [{ id: "state", label: "Character Condition (Hand Injury)" }] : []),
              { id: "relationship", label: "Relationship / Location / Possession" },
              { id: "name", label: "Name / Title Change" },
              { id: "event", label: "Timeline Event" },
            ]}
            onChange={(value) => {
              setTemplate(value as QuickTemplate);
              if (value === "state" || value === "relationship" || value === "event") {
                setTemporalMode("world");
              }
            }}
          />

          <CanonSelect
            label="Reader Visibility"
            value={audience}
            options={[
              { id: "public", label: "Reader Knows (Public)" },
              { id: "restricted", label: "POV / Restricted" },
              { id: "author", label: "Hidden (Author Only)" },
            ]}
            onChange={(value) => setAudience(value as "public" | "restricted" | "author")}
          />
        </div>

        {template === "proposition" && (
          <div className="space-y-3">
            <CanonField label="What becomes true in canon?">
              <textarea
                rows={2}
                required
                data-testid="quick-fact-claim-input"
                placeholder={`e.g. ${entity.authorLabel} holds the brass harbor key.`}
                value={claim}
                onChange={(e) => setClaim(e.target.value)}
                className={fieldClass}
              />
            </CanonField>
            <CanonSelect
              label="Objective Truth"
              value={truth}
              options={[
                { id: "true", label: "True" },
                { id: "false", label: "False / Red Herring" },
                { id: "unknown", label: "Unknown" },
              ]}
              onChange={(value) => setTruth(value as "true" | "false" | "unknown")}
            />
          </div>
        )}

        {template === "state" && (
          <CanonField label="Hand Injury State">
            <input
              type="text"
              required
              data-testid="quick-fact-state-input"
              placeholder="e.g. Sprained right wrist in sling"
              value={stateValue}
              onChange={(e) => setStateValue(e.target.value)}
              className={fieldClass}
            />
          </CanonField>
        )}

        {template === "relationship" && (
          <div className="space-y-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <CanonSelect
                label="Relation"
                value={relPredicate}
                options={[
                  { id: "location", label: "Is at Location" },
                  { id: "owns", label: "Owns Item" },
                  { id: "trust_level", label: "Trusts / Relationship Level" },
                  { id: "member_of", label: "Member Of" },
                ]}
                onChange={(val) => {
                  setRelPredicate(val);
                  setObjectEntityId("");
                }}
              />
              <CanonSelect
                label="Target Entity"
                value={objectEntityId}
                options={relationshipCandidates.map((item) => ({
                  id: item.id,
                  label: `${item.authorLabel} (${item.kind})`,
                }))}
                empty="Choose target entity"
                required
                onChange={setObjectEntityId}
              />
            </div>
            {(relPredicate === "trust_level" || relPredicate === "member_of") && (
              <CanonField label={relPredicate === "trust_level" ? "Trust / Bond Value" : "Role (Optional)"}>
                <input
                  type="text"
                  required={relPredicate === "trust_level"}
                  value={relTextValue}
                  onChange={(e) => setRelTextValue(e.target.value)}
                  placeholder={relPredicate === "trust_level" ? "e.g. guarded, allied" : "e.g. quartermaster"}
                  className={fieldClass}
                />
              </CanonField>
            )}
          </div>
        )}

        {template === "name" && (
          <div className="grid gap-3 sm:grid-cols-2">
            <CanonSelect
              label="Naming Kind"
              value={namePredicate}
              options={[
                { id: "alias", label: "In-Story Alias" },
                { id: "display_name", label: "Display Name" },
              ]}
              onChange={(val) => setNamePredicate(val as "alias" | "display_name")}
            />
            <CanonField label="Name / Alias Text">
              <input
                type="text"
                required
                value={nameText}
                onChange={(e) => setNameText(e.target.value)}
                placeholder="e.g. The Wren"
                className={fieldClass}
              />
            </CanonField>
          </div>
        )}

        {template === "event" && (
          <div className="space-y-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <CanonField label="Event Title">
                <input
                  type="text"
                  required
                  value={eventTitle}
                  onChange={(e) => setEventTitle(e.target.value)}
                  placeholder="e.g. Harbor Ambush"
                  className={fieldClass}
                />
              </CanonField>
              <CanonField label={`${entity.authorLabel}'s Role`}>
                <input
                  type="text"
                  required
                  value={eventRole}
                  onChange={(e) => setEventRole(e.target.value)}
                  placeholder="participant"
                  className={fieldClass}
                />
              </CanonField>
            </div>
            <CanonField label="Description">
              <textarea
                rows={2}
                value={eventDescription}
                onChange={(e) => setEventDescription(e.target.value)}
                className={fieldClass}
              />
            </CanonField>
          </div>
        )}

        {(template !== "name" && template !== "proposition") || temporalMode === "world" ? (
          <CanonSelect
            label="World Time Start"
            value={worldFromId}
            options={worldOptions}
            empty={worldOptions.length === 0 ? "No world points defined yet" : "Choose world time"}
            required
            onChange={setWorldFromId}
          />
        ) : null}

        <details data-testid="quick-fact-advanced" className="rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-subtle)] p-3">
          <summary className="cursor-pointer text-xs font-semibold text-[var(--ink-secondary)]">
            Advanced timing, reveal boundaries & dependencies
          </summary>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            {(template === "proposition" || template === "name") && (
              <CanonSelect
                label="Temporal Scope"
                value={temporalMode}
                options={[
                  { id: "world", label: "World Interval" },
                  { id: "atemporal", label: "Timeless / Atemporal" },
                ]}
                onChange={(val) => setTemporalMode(val as "world" | "atemporal")}
              />
            )}
            {temporalMode === "world" && (
              <CanonSelect
                label="World End (Exclusive)"
                value={worldToId}
                options={worldOptions}
                empty="Open-ended"
                onChange={setWorldToId}
              />
            )}
            <CanonSelect
              label="Reveal Boundary"
              value={revealBoundaryId}
              options={boundaryOptions}
              required
              onChange={setRevealBoundaryId}
            />
            <CanonSelect
              label="Hide Boundary (Exclusive)"
              value={hideBoundaryId}
              options={boundaryOptions}
              empty="Never hidden afterward"
              onChange={setHideBoundaryId}
            />
            {existingFacts.length > 0 && (
              <div className="sm:col-span-2">
                <CanonField label="Dependent Fact Versions (Optional)">
                  <select
                    multiple
                    size={3}
                    value={dependencies}
                    onChange={(e) =>
                      setDependencies(Array.from(e.target.selectedOptions, (opt) => opt.value))
                    }
                    className={fieldClass}
                  >
                    {existingFacts.map((fact) => (
                      <option key={fact.versionId} value={fact.versionId}>
                        v{fact.versionNo} · {fact.fact.kind} ({fact.versionId.slice(0, 10)})
                      </option>
                    ))}
                  </select>
                </CanonField>
              </div>
            )}
          </div>
        </details>

        {error && (
          <p role="alert" className="rounded bg-[var(--status-danger-bg)] p-2 text-xs text-[var(--status-danger-ink)]">
            {error}
          </p>
        )}

        <div className="flex justify-end gap-2 border-t border-[var(--border-subtle)] pt-3">
          <button type="button" className={secondaryButton} disabled={saving} onClick={onClose}>
            Cancel
          </button>
          <button
            type="submit"
            data-testid="quick-fact-submit"
            className={primaryButton}
            disabled={saving || !csrfToken}
          >
            {saving ? "Saving…" : "Save to Canon"}
          </button>
        </div>
      </form>
    </StudioDialog>
  );
}
