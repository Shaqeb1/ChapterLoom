"use client";

import { useState } from "react";

type Grant = { id: string; readerSafe: boolean; submit: boolean; expiresAt: number };

export function McpGrantsPanel({ projectId, csrfToken }: { projectId: string; csrfToken: string | null }) {
  const [readerSafe, setReaderSafe] = useState(false);
  const [submit, setSubmit] = useState(false);
  const [grants, setGrants] = useState<Grant[]>([]);
  const [credential, setCredential] = useState<(Grant & { token: string }) | null>(null);
  const [error, setError] = useState("");
  const [working, setWorking] = useState(false);

  async function request(action?: object) {
    setWorking(true); setError("");
    try {
      const headers = { "X-CSRF-Token": csrfToken ?? "", "Content-Type": "application/json" };
      if (action) {
        const result = await fetch("/api/v1/mcp/grants", { method: "POST", headers, body: JSON.stringify({ ...action, projectId }) });
        const data = await result.json();
        if (!result.ok) throw new Error(data.error?.message ?? "Could not change the MCP grant.");
        setCredential(data.token ? data : null);
      }
      const result = await fetch(`/api/v1/mcp/grants?projectId=${encodeURIComponent(projectId)}`, { headers, cache: "no-store" });
      if (!result.ok) throw new Error("Could not load MCP grants.");
      setGrants(await result.json());
    } catch (problem) { setError(problem instanceof Error ? problem.message : "MCP grants unavailable."); }
    finally { setWorking(false); }
  }

  return <details className="studio-card studio-tool-fields" onToggle={event => {
    if (event.currentTarget.open && csrfToken) void request();
    else setCredential(null);
  }}>
    <summary className="cursor-pointer font-semibold">MCP access</summary>
    <p className="text-xs">Grant a local MCP client access to this project for one hour. Strict POV access is included.</p>
    <label className="studio-check"><input type="checkbox" checked={readerSafe} onChange={event => setReaderSafe(event.target.checked)} /> Allow reader-safe context</label>
    <label className="studio-check"><input type="checkbox" checked={submit} onChange={event => setSubmit(event.target.checked)} /> Allow pending proposal submissions</label>
    <button type="button" disabled={working || !csrfToken} onClick={() => void request({ action: "issue", readerSafe, submit })}
      className="studio-primary">Issue MCP credential</button>
    {credential && <label className="block text-xs">Set NOVEL_STUDIO_MCP_TOKEN for your MCP client
      <input readOnly value={credential.token} onFocus={event => event.target.select()} className="block w-full rounded border p-1 font-mono" />
    </label>}
    {grants.map(grant => <div key={grant.id} className="flex flex-wrap items-center gap-2 text-xs">
      <span>{grant.readerSafe ? "Strict POV and reader-safe" : "Strict POV"}{grant.submit ? " · proposals" : ""} · expires {new Date(grant.expiresAt).toLocaleTimeString()}</span>
      <button type="button" disabled={working || !csrfToken} onClick={() => void request({ action: "revoke", id: grant.id })}
        className="studio-secondary">Revoke</button>
    </div>)}
    {error && <p role="alert">{error}</p>}
  </details>;
}
