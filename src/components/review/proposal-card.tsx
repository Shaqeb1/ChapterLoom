"use client";

import { useState } from "react";
import type { EntityDto, ProjectTreeDto, WorldTimePointDto } from "../../services/manuscript-service.ts";

export interface ProposalCandidateDto {
  id: string;
  proposalId: string;
  kind: string;
  payload: Record<string, unknown>;
  status: string;
  storedStatus: string;
  reviewNote: string;
  reviewedAt: string | null;
  reviewToken: string;
  blockers: string[];
  dependencyGroup: string[];
  previousCanon: Array<{
    versionId: string;
    value: unknown;
    worldFromId: string | null;
    worldToId: string | null;
  }>;
  intervalClosure: {
    versionId: string;
    worldFromId: string | null;
    oldEndId: string | null;
    newEndId: string;
  } | null;
  eligibleForGroupReview: boolean;
  approvalAvailable: boolean;
}

export interface ProposalHistoryDto {
  id: string;
  action: string;
  status: string;
  reviewNote: string;
  createdAt: string;
  payload: unknown;
}

function summarizeValue(val: unknown): string {
  if (val === null || val === undefined) return "—";
  if (typeof val === "string") return val;
  if (typeof val === "object") {
    const obj = val as Record<string, unknown>;
    if (typeof obj.text === "string") return obj.text;
    if (typeof obj.claim === "string") return obj.claim;
    return Object.entries(obj)
      .map(([k, v]) => `${k}: ${typeof v === "string" ? v : JSON.stringify(v)}`)
      .join(" · ");
  }
  return String(val);
}

export function ProposalCard({
  item,
  entities,
  worldPoints,
  tree,
  busy,
  projectId,
  snoozed,
  onToggleSnooze,
  getJson,
  onUpdate,
}: {
  item: ProposalCandidateDto;
  entities: EntityDto[];
  worldPoints: WorldTimePointDto[];
  tree: ProjectTreeDto;
  busy: boolean;
  projectId: string;
  snoozed: boolean;
  onToggleSnooze: (proposalId: string) => void;
  getJson: <T>(url: string, init?: RequestInit) => Promise<T>;
  onUpdate: (
    item: ProposalCandidateDto,
    action: "review" | "edit" | "reject",
    token: string,
    status: string,
    payload: unknown,
    note: string,
  ) => Promise<void>;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [base, setBase] = useState({ token: "", status: "" });
  const [note, setNote] = useState("");
  const [history, setHistory] = useState<ProposalHistoryDto[] | null>(null);
  const [localError, setLocalError] = useState("");

  const value = item.payload as {
    evidence?: Array<{ quote: string; start_utf16: number; end_utf16: number; revision_id: string }>;
    effective?: unknown;
    audience?: string;
    certainty?: string;
    depends_on?: string[];
    payload?: unknown;
    predicate?: string;
    kind?: string;
  };
  const text = JSON.stringify(item.payload);
  const names = entities.filter((entity) => text.includes(entity.id)).map((entity) => entity.authorLabel);
  const times = worldPoints
    .filter((point) => text.includes(point.id))
    .map((point) => `${point.label} (${point.ordinal})`);
  const startBoundary =
    tree.project.projectStartBoundaryId && text.includes(tree.project.projectStartBoundaryId)
      ? ["Project start"]
      : [];
  const boundaries = [
    ...startBoundary,
    ...tree.books.flatMap((b) =>
      b.chapters.flatMap((c) =>
        c.scenes.flatMap((s) =>
          [s.entryBoundaryId, s.exitBoundaryId]
            .filter((id) => id && text.includes(id))
            .map((id) => `${s.title}: ${id === s.entryBoundaryId ? "entry" : "exit"}`),
        ),
      ),
    ),
  ];
  const closed = ["rejected", "approved"].includes(item.status);
  const canEdit = !closed && item.status !== "stale" && !item.blockers.includes("Coverage incomplete") && !busy;
  const pointLabel = (id: string | null) =>
    id ? worldPoints.find((point) => point.id === id)?.label ?? id : "Open-ended";

  const proposedSummary = summarizeValue(value.payload);
  const previousSummary =
    item.previousCanon.length > 0
      ? item.previousCanon.map((prev) => summarizeValue(prev.value)).join(" | ")
      : null;

  async function act(action: "review" | "edit" | "reject") {
    setLocalError("");
    try {
      let payload: unknown;
      if (action === "edit") {
        try {
          payload = JSON.parse(draft);
        } catch {
          throw new Error("Edited proposal is not valid JSON.");
        }
      }
      await onUpdate(
        item,
        action,
        action === "edit" ? base.token : item.reviewToken,
        action === "edit" ? base.status : item.storedStatus,
        payload,
        note,
      );
      if (action === "edit") setEditing(false);
      setHistory(null);
    } catch (problem) {
      setLocalError(problem instanceof Error ? problem.message : "Review failed.");
    }
  }

  return (
    <article aria-label={`Proposal ${item.proposalId}`} className="studio-card space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="studio-detail-title">{item.proposalId}</h3>
          <span className="text-xs text-[var(--ink-muted)]">
            {item.kind} · {item.status}
            {item.eligibleForGroupReview ? " · ready for group review" : " · not eligible"}
          </span>
        </div>
        <div className="flex items-center gap-1.5 text-xs">
          <span className="studio-pill">Certainty: {value.certainty ?? "unknown"}</span>
          <span className="studio-pill">Audience: {value.audience ?? "unknown"}</span>
        </div>
      </div>

      {/* Diff-first Before / After Fact Card */}
      <div className="grid gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-subtle)] p-2.5 text-xs md:grid-cols-2">
        <div className="space-y-1">
          <div className="text-[11px] font-semibold uppercase tracking-wide text-[var(--ink-muted)]">
            Current Canon
          </div>
          <p className="whitespace-pre-wrap break-words text-[var(--ink-secondary)]">
            {previousSummary ?? "New fact (no prior canon entry)"}
          </p>
        </div>
        <div className="space-y-1">
          <div className="text-[11px] font-semibold uppercase tracking-wide text-[var(--accent-ink)]">
            Proposed Change
          </div>
          <p className="whitespace-pre-wrap break-words font-medium text-[var(--ink-primary)]">
            {proposedSummary}
          </p>
        </div>
      </div>

      {item.kind === "contradiction" && typeof item.payload.reason === "string" && item.payload.reason.trim() && (
        <p className="whitespace-pre-wrap break-words text-xs text-[var(--ink-secondary)]">
          Suggestion rationale: {item.payload.reason}
        </p>
      )}

      <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-[var(--ink-secondary)]">
        <span>Entities: {names.length ? names.join(", ") : "None resolved"}</span>
        <span>World points: {times.length ? times.join(", ") : "None specified"}</span>
        <span>Reveal: {boundaries.length ? boundaries.join(", ") : "See raw payload"}</span>
        <span>Dependencies: {item.dependencyGroup.length ? item.dependencyGroup.join(", ") : "None"}</span>
      </div>

      {item.intervalClosure && (
        <p className="text-xs text-[var(--ink-secondary)]">
          The preceding interval from {pointLabel(item.intervalClosure.worldFromId)} would end at{" "}
          {pointLabel(item.intervalClosure.newEndId)}. Current end: {pointLabel(item.intervalClosure.oldEndId)}.
        </p>
      )}

      {item.blockers.length > 0 && (
        <p className="text-xs text-[var(--status-danger-ink)]">Blocked: {item.blockers.join("; ")}</p>
      )}

      {/* Highlighted Source Prose Quotes */}
      {(value.evidence ?? []).map((e, index) => (
        <blockquote key={index} className="studio-evidence text-xs">
          <div className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-[var(--ink-muted)]">
            Source Prose Quote
          </div>
          <p className="whitespace-pre-wrap text-[var(--ink-primary)]">{e.quote}</p>
        </blockquote>
      ))}

      {/* Raw JSON & UTF-16 offsets tucked behind Inspect Raw Payload */}
      <details className="rounded border border-[var(--border-subtle)] bg-[var(--surface-subtle)] p-2 text-xs">
        <summary className="cursor-pointer font-medium text-[var(--ink-secondary)]">
          Inspect Raw Payload
        </summary>
        <div className="mt-2 space-y-2">
          {(value.evidence ?? []).length > 0 && (
            <div className="font-mono text-[11px] text-[var(--ink-muted)]">
              {(value.evidence ?? [])
                .map((e) => `rev ${e.revision_id} [${e.start_utf16}, ${e.end_utf16})`)
                .join(" · ")}
            </div>
          )}
          {item.previousCanon.length > 0 && (
            <pre className="max-h-36 overflow-auto whitespace-pre-wrap text-[11px]">
              {JSON.stringify({ previousCanon: item.previousCanon }, null, 2)}
            </pre>
          )}
          <pre className="max-h-56 overflow-auto whitespace-pre-wrap text-[11px]">
            {JSON.stringify(
              {
                change: value.payload,
                effective: value.effective,
                audience: value.audience,
                depends_on: value.depends_on,
              },
              null,
              2,
            )}
          </pre>
        </div>
      </details>

      <label className="block text-xs">
        <span className="text-[var(--ink-secondary)]">Review note</span>
        <input
          aria-label={`Review note ${item.proposalId}`}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          className="studio-field mt-1 w-full text-xs"
        />
      </label>

      {editing && (
        <div className="space-y-2">
          <label className="block text-xs">
            <span>Edit proposal JSON</span>
            <textarea
              aria-label={`Edit proposal ${item.proposalId}`}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              className="mt-1 block h-48 w-full rounded border p-2 font-mono text-xs"
            />
          </label>
          {base.token !== item.reviewToken && (
            <p role="alert" className="text-xs text-[var(--status-danger-ink)]">
              The proposal changed while you were editing. Your draft is preserved; refresh before saving.
            </p>
          )}
          <button
            type="button"
            disabled={!canEdit || base.token !== item.reviewToken}
            onClick={() => void act("edit")}
            className="rounded border px-2 py-1 text-xs disabled:opacity-40"
          >
            Save candidate edit
          </button>
          <button type="button" onClick={() => setEditing(false)} className="ml-2 text-xs underline">
            Cancel edit
          </button>
        </div>
      )}

      <div className="flex flex-wrap gap-2 text-xs">
        <button
          type="button"
          disabled={!canEdit}
          onClick={() => {
            setDraft(JSON.stringify(item.payload, null, 2));
            setBase({ token: item.reviewToken, status: item.storedStatus });
            setEditing(true);
          }}
          className="studio-secondary min-h-7 px-2.5 py-1 disabled:opacity-40"
        >
          Edit
        </button>
        <button
          type="button"
          disabled={!canEdit}
          onClick={() => void act("review")}
          className="studio-secondary min-h-7 px-2.5 py-1 disabled:opacity-40"
        >
          Mark reviewed
        </button>
        <button
          type="button"
          disabled={closed || busy}
          onClick={() => void act("reject")}
          className="studio-secondary min-h-7 px-2.5 py-1 disabled:opacity-40"
        >
          Reject
        </button>
        <button
          type="button"
          disabled={closed || busy}
          onClick={() => onToggleSnooze(item.proposalId)}
          className="studio-secondary min-h-7 px-2.5 py-1 disabled:opacity-40"
        >
          {snoozed ? "Unsnooze" : "Snooze"}
        </button>
        <button
          type="button"
          onClick={() =>
            void getJson<ProposalHistoryDto[]>(
              `/api/v1/extraction-items/${encodeURIComponent(item.id)}/history?projectId=${encodeURIComponent(projectId)}`,
            )
              .then(setHistory)
              .catch((problem) => setLocalError(problem.message))
          }
          className="studio-secondary min-h-7 px-2.5 py-1"
        >
          History
        </button>
      </div>

      {localError && <p role="alert" className="text-xs text-[var(--status-danger-ink)]">{localError}</p>}
      {history && (
        <ol aria-label={`History ${item.proposalId}`} className="space-y-1 text-xs">
          {history.map((entry) => (
            <li key={entry.id}>
              <details>
                <summary>
                  {entry.action} · {entry.status} · {entry.createdAt}
                </summary>
                <p>{entry.reviewNote}</p>
                <pre className="max-h-48 overflow-auto whitespace-pre-wrap text-xs">
                  {JSON.stringify(entry.payload, null, 2)}
                </pre>
              </details>
            </li>
          ))}
        </ol>
      )}
    </article>
  );
}
