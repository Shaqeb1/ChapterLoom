"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { EntityDto, ProjectTreeDto, SceneDetailDto, WorldTimePointDto } from "../services/manuscript-service.ts";
import { ProposalCard, type ProposalCandidateDto } from "./review/proposal-card.tsx";

type Candidate = ProposalCandidateDto;
type Run = { id: string; sceneId: string; sourceRevisionId: string; status: string; contextEpoch: number };
type Inspection = { runId: string; sceneId: string; sourceRevisionId: string; sourceHash: string; contextEpoch: number; current: boolean; runStatus: string; total: number; offset: number; limit: number; items: Candidate[] };

export function ProposalInbox({
  tree,
  scene,
  entities,
  worldPoints,
  csrfToken,
  onBeforeScan,
  onCommitted,
}: {
  tree: ProjectTreeDto;
  scene: SceneDetailDto | null;
  entities: EntityDto[];
  worldPoints: WorldTimePointDto[];
  csrfToken: string | null;
  onBeforeScan?: () => Promise<void>;
  onCommitted: (projectId: string, epoch: number, revision: number) => void;
}) {
  const projectId = tree.project.id;
  const [scope, setScope] = useState<"scene" | "chapter">("scene");
  const [runs, setRuns] = useState<Run[]>([]);
  const [selectedRun, setSelectedRun] = useState("");
  const [activeCandidateId, setActiveCandidateId] = useState("");
  const [inspection, setInspection] = useState<Inspection | null>(null);
  const [currentEpoch, setCurrentEpoch] = useState(tree.contextEpoch);
  const [error, setError] = useState("");
  const [selected, setSelected] = useState<Candidate[]>([]);
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [offset, setOffset] = useState(0);
  const [jobOffset, setJobOffset] = useState(0);
  const [snoozedIds, setSnoozedIds] = useState<string[]>([]);
  const [showSnoozed, setShowSnoozed] = useState(false);
  const [scanProvider, setScanProvider] = useState<"ollama" | "codex-cli" | "openai-compatible">("ollama");
  const requestSequence = useRef(0);
  const pendingApproval = useRef<{ signature: string; key: string } | null>(null);
  const allScenes = tree.books.flatMap((book) => book.chapters.flatMap((chapter) => chapter.scenes));
  const scoped = new Set(allScenes.filter((item) => scope === "scene" ? item.id === scene?.scene.id : item.chapterId === scene?.scene.chapterId).map((item) => item.id));
  const available = runs.filter((run) => scoped.has(run.sceneId));
  const getJson = useCallback(async <T,>(url: string, init?: RequestInit): Promise<T> => {
    const res = await fetch(url, { cache: "no-store", ...init, headers: { "X-CSRF-Token": csrfToken ?? "", ...init?.headers } });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error?.message ?? `Request failed (${res.status}).`);
    return data as T;
  }, [csrfToken]);
  const refresh = useCallback(async (target = selectedRun) => {
    if (!csrfToken) return;
    const sequence = ++requestSequence.current;
    const [jobs, currentTree] = await Promise.all([
      getJson<Run[]>(`/api/v1/extractions?projectId=${encodeURIComponent(projectId)}&offset=${jobOffset}`),
      getJson<ProjectTreeDto>(`/api/v1/projects/${encodeURIComponent(projectId)}/tree`),
    ]);
    const detail = target ? await getJson<Inspection>(`/api/v1/extractions/${encodeURIComponent(target)}/review?projectId=${encodeURIComponent(projectId)}&offset=${offset}`) : null;
    if (sequence !== requestSequence.current) return;
    setRuns(jobs); setCurrentEpoch(currentTree.contextEpoch); setInspection(detail);
  }, [csrfToken, getJson, projectId, selectedRun, offset, jobOffset]);
  useEffect(() => { setSelectedRun(""); setSelected([]); setInspection(null); setOffset(0); setJobOffset(0); }, [scene?.scene.id, scope]);
  useEffect(() => { let active = true; void refresh().catch((problem) => { if (active) setError(problem.message); }); const timer = window.setInterval(() => { void refresh().catch(() => {}); }, 5000); return () => { active = false; requestSequence.current++; window.clearInterval(timer); }; }, [refresh]);
  async function update(item: Candidate, action: "review" | "edit" | "reject", token: string, status: string, payload: unknown, note: string) {
    setBusy(true); setError("");
    try {
      await getJson(`/api/v1/extraction-items/${encodeURIComponent(item.id)}/review`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ projectId, action, expectedContextEpoch: currentEpoch, expectedItemStatus: status, expectedReviewToken: token, idempotencyKey: `review_${crypto.randomUUID()}`, reviewNote: note, ...(action === "edit" ? { editedPayload: payload } : {}) }) });
      await refresh();
    } catch (problem) { await refresh().catch(() => {}); setError(problem instanceof Error ? problem.message : "Review failed."); throw problem; }
    finally { setBusy(false); }
  }
  const required = [...new Set(selected.flatMap(item => [item.proposalId, ...item.dependencyGroup]))].sort();
  const missing = required.filter(id => !selected.some(item => item.proposalId === id));
  const changed = selected.some(item => inspection?.items.some(current => current.id === item.id && current.reviewToken !== item.reviewToken));
  const canApprove = Boolean(inspection?.current && inspection.runId === selectedRun && inspection.contextEpoch === currentEpoch && selected.length &&
    selected.length <= 100 && !missing.length && !changed && selected.every(item => item.approvalAvailable));
  async function approve() {
    if (!inspection || !canApprove || busy) return;
    const body = {
      projectId, expectedContextEpoch: currentEpoch, sourceRevisionId: inspection.sourceRevisionId, sourceHash: inspection.sourceHash,
      items: selected.map(({ proposalId, reviewToken }) => ({ proposalId, reviewToken })),
    };
    const signature = JSON.stringify([inspection.runId, body]);
    if (pendingApproval.current?.signature !== signature) pendingApproval.current = { signature, key: `approval_${crypto.randomUUID()}` };
    setBusy(true); setError(""); setNotice("");
    try {
      const result = await getJson<{ contextEpoch: number; canonRevision: number; items: unknown[] }>(
        `/api/v1/extractions/${encodeURIComponent(inspection.runId)}/approve`, {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...body, idempotencyKey: pendingApproval.current.key }),
        });
      onCommitted(projectId, result.contextEpoch, result.canonRevision);
      setNotice(`Approved ${result.items.length} ${result.items.length === 1 ? "proposal" : "proposals"}.`);
      setSelected([]);
      pendingApproval.current = null;
      await refresh();
    } catch (problem) {
      await refresh().catch(() => {});
      setError(problem instanceof Error ? problem.message : "Approval failed.");
    } finally { setBusy(false); }
  }
  const currentInspection = inspection?.runId === selectedRun ? inspection : null;
  const allCandidates = currentInspection?.items ?? [];
  const candidates = showSnoozed
    ? allCandidates
    : allCandidates.filter((item) => !snoozedIds.includes(item.proposalId));
  const activeCandidate = candidates.find(item => item.id === activeCandidateId) ?? candidates[0];
  const snoozedSet = new Set(snoozedIds);
  const excludedBySnooze = new Set<string>();
  for (const candidate of allCandidates) {
    const group = [candidate.proposalId, ...candidate.dependencyGroup];
    if (group.some((id) => snoozedSet.has(id))) {
      for (const id of group) excludedBySnooze.add(id);
    }
  }
  const approvalAvailableIds = new Set(
    allCandidates.filter((item) => item.approvalAvailable).map((item) => item.proposalId),
  );
  const eligibleCandidates = allCandidates.filter((item) => {
    if (!item.approvalAvailable || excludedBySnooze.has(item.proposalId)) return false;
    return item.dependencyGroup.every(
      (depId) => !excludedBySnooze.has(depId) && approvalAvailableIds.has(depId),
    );
  });

  function toggleSnooze(proposalId: string) {
    setSnoozedIds((prev) =>
      prev.includes(proposalId) ? prev.filter((id) => id !== proposalId) : [...prev, proposalId],
    );
    setSelected((prev) => prev.filter((item) => item.proposalId !== proposalId));
  }

  async function bulkApproveEligible() {
    if (!inspection || eligibleCandidates.length === 0 || busy) return;
    if (!inspection.current || inspection.contextEpoch !== currentEpoch) {
      setError("Refresh inbox before bulk approving stale proposals.");
      return;
    }
    const eligibleByProposal = new Map(eligibleCandidates.map((item) => [item.proposalId, item]));
    const batch: Candidate[] = [];
    const seen = new Set<string>();
    for (const candidate of eligibleCandidates) {
      if (seen.has(candidate.proposalId)) continue;
      const groupIds = [candidate.proposalId, ...candidate.dependencyGroup].filter(
        (id, idx, arr) => arr.indexOf(id) === idx && !seen.has(id),
      );
      const groupItems = groupIds
        .map((id) => eligibleByProposal.get(id))
        .filter((x): x is Candidate => Boolean(x));
      if (groupItems.length !== groupIds.length) continue;
      if (batch.length + groupItems.length > 100) break;
      for (const entry of groupItems) {
        seen.add(entry.proposalId);
        batch.push(entry);
      }
    }
    if (batch.length === 0) return;
    const body = {
      projectId,
      expectedContextEpoch: currentEpoch,
      sourceRevisionId: inspection.sourceRevisionId,
      sourceHash: inspection.sourceHash,
      items: batch.map(({ proposalId, reviewToken }) => ({ proposalId, reviewToken })),
    };
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const result = await getJson<{ contextEpoch: number; canonRevision: number; items: unknown[] }>(
        `/api/v1/extractions/${encodeURIComponent(inspection.runId)}/approve`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...body, idempotencyKey: `bulk_approval_${crypto.randomUUID()}` }),
        },
      );
      onCommitted(projectId, result.contextEpoch, result.canonRevision);
      setNotice(`Bulk approved ${result.items.length} eligible ${result.items.length === 1 ? "proposal" : "proposals"}.`);
      setSelected([]);
      pendingApproval.current = null;
      await refresh();
    } catch (problem) {
      await refresh().catch(() => {});
      setError(problem instanceof Error ? problem.message : "Bulk approval failed.");
    } finally {
      setBusy(false);
    }
  }

  async function scanCurrentScene() {
    if (!scene || !csrfToken || busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      if (onBeforeScan) {
        await onBeforeScan();
      }
      const result = await getJson<{ runId: string }>("/api/v1/extractions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "scan",
          projectId,
          sceneId: scene.scene.id,
          providerId: scanProvider,
          mode: scene.scene.povEntityId ? "strict_pov" : "reader_safe",
          ...(scene.scene.povEntityId ? { povEntityId: scene.scene.povEntityId } : {}),
        }),
      });
      setSelectedRun(result.runId);
      setNotice("Scene scanned for candidate canon updates. Review proposals below before approving.");
      await refresh(result.runId);
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : "Automated scene scan failed.");
    } finally {
      setBusy(false);
    }
  }
  return <section aria-label="Proposal inbox" className="studio-library">
    <header className="studio-panel-head">
      <div><h2>Proposal inbox</h2><p>Check extraction evidence and approve dependent changes together.</p></div>
      <div className="flex flex-wrap items-center gap-2">
        {scene && (
          <div className="flex items-center gap-1.5">
            <select
              aria-label="Extraction scan provider"
              disabled={busy}
              value={scanProvider}
              onChange={(e) => setScanProvider(e.target.value as "ollama" | "codex-cli" | "openai-compatible")}
              className="studio-tool-select text-xs"
            >
              <option value="ollama">Ollama</option>
              <option value="codex-cli">Codex CLI</option>
              <option value="openai-compatible">OpenAI-Compatible</option>
            </select>
            <button
              type="button"
              disabled={busy || !csrfToken}
              onClick={() => void scanCurrentScene()}
              className="studio-primary min-h-7 px-2.5 py-1 text-xs"
            >
              Scan Scene for Updates
            </button>
          </div>
        )}
        <button type="button" className="studio-secondary" onClick={() => void refresh().catch(problem => setError(problem.message))}>Refresh inbox</button>
      </div>
    </header>
    <div className="studio-controls">
    <label className="block">Show jobs <select aria-label="Proposal scope" disabled={busy} value={scope} onChange={(e) => { setScope(e.target.value as "scene" | "chapter"); setSelectedRun(""); setSelected([]); }}><option value="scene">Current scene</option><option value="chapter">Current chapter</option></select></label>
    {!scene && <p>Select a scene to browse its extraction jobs.</p>}
    <label className="block">Extraction job <select aria-label="Extraction job" disabled={busy} value={selectedRun} onChange={(e) => { setSelectedRun(e.target.value); setSelected([]); setInspection(null); setOffset(0); }}><option value="">Choose a job</option>{available.map((run) => <option key={run.id} value={run.id}>{allScenes.find((s) => s.id === run.sceneId)?.title ?? "Scene"} · {run.status} · {run.sourceRevisionId}</option>)}</select></label>
    {(jobOffset > 0 || runs.length === 100) && <div><button type="button" disabled={jobOffset === 0} onClick={() => { setJobOffset(Math.max(0, jobOffset - 100)); setSelectedRun(""); }}>Newer jobs</button><span> · </span><button type="button" disabled={runs.length < 100} onClick={() => { setJobOffset(jobOffset + 100); setSelectedRun(""); }}>Older jobs</button></div>}
    </div>
    {!currentInspection && <p className="studio-empty" role="status">{selectedRun ? "Loading proposals…" : available.length ? "Choose an extraction job to review its proposals." : "No extraction jobs on this page for the selected scope."}</p>}
    {error && <p role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    {currentInspection && inspection && <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div>
          <p>Source revision: <span className="break-all">{inspection.sourceRevisionId}</span></p>
          <p>Job: {inspection.runStatus} · {inspection.current && inspection.contextEpoch === currentEpoch ? "Current source" : "Stale source or context"}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {snoozedIds.length > 0 && (
            <button
              type="button"
              onClick={() => setShowSnoozed((prev) => !prev)}
              className="studio-secondary min-h-7 px-2.5 py-1 text-xs"
            >
              {showSnoozed ? `Hide snoozed (${snoozedIds.length})` : `Show snoozed (${snoozedIds.length})`}
            </button>
          )}
          <button
            type="button"
            disabled={busy || eligibleCandidates.length === 0 || !inspection.current || inspection.contextEpoch !== currentEpoch}
            onClick={() => void bulkApproveEligible()}
            className="studio-primary min-h-7 px-2.5 py-1 text-xs"
          >
            Bulk Approve Eligible ({eligibleCandidates.length})
          </button>
        </div>
      </div>
      {inspection.items.length === 0 && <p>No proposals in this job yet.</p>}
      {inspection.total > inspection.limit && <div><button type="button" disabled={offset === 0 || busy} onClick={() => setOffset(Math.max(0, offset - inspection.limit))}>Previous page</button><span> {offset + 1}–{Math.min(offset + inspection.limit, inspection.total)} of {inspection.total} </span><button type="button" disabled={offset + inspection.limit >= inspection.total || busy} onClick={() => setOffset(offset + inspection.limit)}>Next page</button></div>}
      <div className="studio-split">
        <ul className="studio-list studio-index" aria-label="Proposals">
          {candidates.map(item => {
            const checked = selected.some(current => current.id === item.id);
            return <li key={item.id} className="studio-queue-row" data-testid={`proposal-row-${item.proposalId}`}>
              <button type="button" className="studio-record" aria-current={activeCandidate?.id === item.id ? "true" : undefined}
                onClick={() => setActiveCandidateId(item.id)}>
                <strong>{item.proposalId}</strong><small>{item.kind} · {item.status}</small>
              </button>
              <label><input type="checkbox" checked={checked} disabled={busy || (!checked && !item.approvalAvailable)}
                onChange={event => {
                  const include = event.target.checked;
                  setSelected(previous => include ? [...previous, item] : previous.filter(current => current.id !== item.id));
                }} /> Select for group</label>
            </li>;
          })}
        </ul>
        <div className="studio-detail">
          {candidates.map(item => <div key={item.id} hidden={item.id !== activeCandidate?.id}>
            <ProposalCard
              item={item}
              entities={entities}
              worldPoints={worldPoints}
              tree={tree}
              busy={busy}
              projectId={projectId}
              snoozed={snoozedIds.includes(item.proposalId)}
              onToggleSnooze={toggleSnooze}
              getJson={getJson}
              onUpdate={update}
            />
          </div>)}
        </div>
      </div>
      <div className="studio-card space-y-2">
      {required.length > 0 && <div className="space-y-2">
        <p>Selected dependency group: {required.join(", ")}.</p>
        {missing.length > 0 && <p>Select the required proposals as well: {missing.join(", ")}.</p>}
        {changed && <p>A selected proposal changed. Clear the selection and review it again.</p>}
        <button type="button" disabled={busy} onClick={() => setSelected([])} className="underline">Clear selection</button>
      </div>}
      <button type="button" disabled={busy || !canApprove} onClick={() => void approve()} className="studio-primary">Approve selected group</button>
      </div>
    </div>}
  </section>;
}
