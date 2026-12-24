import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";
import { NextRequest } from "next/server";
import { expect, it, vi } from "vitest";
import { POST } from "../src/app/api/v1/mcp/tools/route.ts";
import { closeRuntimeDatabase, getRuntimeDatabase } from "../src/db/runtime.ts";
import { issueMcpGrant, revokeMcpGrant } from "../src/security/mcp-access.ts";
import { createExtractionService } from "../src/services/extraction-service.ts";
import { createManuscriptService } from "../src/services/manuscript-service.ts";

it("uses STDIO with scoped loopback tools and imports idempotent pending proposals through the application", async () => {
  const dir = mkdtempSync(join(tmpdir(), "novel-mcp-"));
  const clients: Client[] = [];
  const server = createServer(async (incoming, outgoing) => {
    const chunks: Buffer[] = [];
    for await (const part of incoming) chunks.push(part);
    const response = await POST(new NextRequest(`http://${incoming.headers.host}${incoming.url}`, {
      method: "POST", headers: incoming.headers as Record<string, string>, body: Buffer.concat(chunks).toString("utf8"),
    }));
    outgoing.writeHead(response.status, Object.fromEntries(response.headers));
    outgoing.end(await response.text());
  });
  try {
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const port = String((server.address() as { port: number }).port);
    vi.stubEnv("NOVEL_STUDIO_PORT", port);
    vi.stubEnv("NOVEL_STUDIO_DATA_DIR", dir);
    const { sqlite } = await getRuntimeDatabase(dir);
    const manuscript = createManuscriptService(sqlite);
    const created = manuscript.createProject({ title: "PRIVATE_TITLE" });
    const outsider = manuscript.createProject({ title: "OUTSIDE_SCOPE" });
    const projectId = created.project.id;
    const sceneId = created.scene.id;
    const character = manuscript.createEntity({ projectId, kind: "character", authorLabel: "PRIVATE_IDENTITY", authorNotes: "PRIVATE_NOTE" }).entity;
    const point = manuscript.createWorldTimePoint({ projectId, label: "PRIVATE_DATE", ordinal: 1 }).worldTimePoint.id;
    const epoch = () => manuscript.getProjectTree(projectId).contextEpoch;
    manuscript.updateSceneMetadata({ sceneId, worldEntryId: point, worldExitId: point, expectedContextEpoch: epoch() });
    const revision = manuscript.saveSceneDocument({
      projectId, sceneId, baseRevisionId: created.initialRevision.id, clientMutationId: "seed-mcp",
      document: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "The lamps went dark." }] }] },
    });
    const extraction = createExtractionService(sqlite);
    const run = extraction.create({
      projectId, sceneIds: [sceneId], expectedRevisionIds: { [sceneId]: revision.revisionId },
      expectedContextEpoch: epoch(), idempotencyKey: "mcp-extraction",
    }).runs[0];
    const prepared = extraction.prepareChunk(run.runId, { chunkIndex: 0, mode: "reader_safe" });
    const grant = issueMcpGrant(projectId, false, false);
    const submitGrant = issueMcpGrant(projectId, true, true);
    async function connect(token: string) {
      const client = new Client({ name: "novel-studio-test", version: "1.0.0" });
      clients.push(client);
      await client.connect(new StdioClientTransport({
        command: process.execPath, args: ["mcp-server/index.ts"], cwd: process.cwd(),
        env: { NOVEL_STUDIO_MCP_TOKEN: token, NOVEL_STUDIO_PORT: port }, stderr: "pipe",
      }));
      return client;
    }
    const reader = await connect(grant.token);
    async function call(client: Client, name: string, args: Record<string, unknown>) {
      const result = await client.callTool({ name, arguments: args }, CallToolResultSchema);
      const content = CallToolResultSchema.parse(result).content[0];
      if (content.type !== "text") throw new Error("Expected a text tool response.");
      return content.text;
    }
    const tools = (await reader.listTools()).tools;
    expect(tools.map(tool => tool.name)).toEqual(["list_scenes", "get_scene_context", "get_character_state_at_scene", "search_prior_scenes", "submit_canon_proposals"]);
    expect(tools.at(-1)?.annotations?.readOnlyHint).toBe(false);
    expect(await call(reader, "approve_canon", { projectId })).toBe("TOOL_UNAVAILABLE");
    expect(await call(reader, "list_scenes", { projectId: outsider.project.id })).toBe("FORBIDDEN");
    expect(await call(reader, "list_scenes", { projectId })).toContain("Scene 1");
    const context = { projectId, sceneId, boundary: "entry", mode: "strict_pov", povEntityId: character.id,
      expectedContextEpoch: epoch(), userInstruction: "Continue the scene.", task: "draft" };
    const text = await call(reader, "get_scene_context", context);
    expect(text).toContain("Continue the scene.");
    expect(text).not.toContain("PRIVATE_");
    expect(text).not.toContain("The lamps went dark.");
    expect(await call(reader, "get_scene_context", { ...context, mode: "author_planning" })).toBe("BAD_REQUEST");
    expect(await call(reader, "get_scene_context", { ...context, mode: "reader_safe" })).toBe("FORBIDDEN");
    expect(await call(reader, "get_scene_context", { ...context, sceneId: outsider.scene.id })).toBe("CROSS_PROJECT_REFERENCE");
    expect(await call(reader, "search_prior_scenes", {
      projectId, sceneId, boundary: "entry", mode: "strict_pov", povEntityId: character.id, query: "lamps", expectedContextEpoch: epoch(),
    })).toContain('"passages":[]');
    const proposal = {
      projectId, runId: run.runId, idempotencyKey: "mcp-submit",
      output: { schema_version: 1, source: prepared.source, coverage: [prepared.coverage], items: [{
        proposal_id: "p1", kind: "lore", certainty: "explicit", reason: "", depends_on: [], audience: "restricted",
        evidence: [{ revision_id: prepared.source.revision_id, sha256: prepared.source.sha256, start_utf16: 0, end_utf16: 3, quote: "The" }],
        effective: { source_boundary: "entry", temporal_mode: "atemporal", world_from_id: null, world_to_id: null,
          reveal_boundary_id: created.project.projectStartBoundaryId, hide_boundary_id: null },
        payload: { subject: null, claim: "The lamps went dark." },
      }] },
    };
    expect(await call(reader, "submit_canon_proposals", proposal)).toBe("FORBIDDEN");
    const writer = await connect(submitGrant.token);
    const result = await call(writer, "submit_canon_proposals", proposal);
    expect(result).toContain('"imported":1');
    expect(await call(writer, "submit_canon_proposals", proposal)).toBe(result);
    expect(await call(writer, "submit_canon_proposals", { ...proposal, output: { ...proposal.output, items: [] } })).toBe("IDEMPOTENCY_CONFLICT");
    expect(extraction.listItems(run.runId)).toEqual([expect.objectContaining({ status: "pending" })]);
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM canon_heads").get()).toEqual({ n: 0 });
    revokeMcpGrant(projectId, grant.id);
    expect(await call(reader, "list_scenes", { projectId })).toBe("UNAUTHORIZED");
    const now = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(now + 61 * 60_000);
    try { expect(await call(writer, "list_scenes", { projectId })).toBe("UNAUTHORIZED"); }
    finally { clock.mockRestore(); }
    await new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); });
    expect(await call(writer, "list_scenes", { projectId })).toBe("SERVICE_UNAVAILABLE");
  } finally {
    await Promise.all(clients.map(client => client.close()));
    if (server.listening) await new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); });
    closeRuntimeDatabase(dir);
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  }
}, 15_000);
