import type { NextRequest } from "next/server";
import { getRuntimeDatabase } from "../../../../../db/runtime.ts";
import { badRequest, notFound } from "../../../../../domain/errors.ts";
import { assertValidOpaqueId } from "../../../../../domain/ids.ts";
import { createManuscriptRepository } from "../../../../../repositories/manuscript-repository.ts";
import { jsonError, jsonSuccess, readBoundedJsonObject, verifyLocalAuthorReadRequest, verifyLocalMutationRequest } from "../../../../../security/local-request.ts";
import { issueMcpGrant, listMcpGrants, revokeMcpGrant } from "../../../../../security/mcp-access.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    verifyLocalAuthorReadRequest(request);
    const projectId = assertValidOpaqueId(request.nextUrl.searchParams.get("projectId"), "projectId");
    return jsonSuccess(listMcpGrants(projectId));
  } catch (error) { return jsonError(error); }
}

export async function POST(request: NextRequest) {
  try {
    verifyLocalMutationRequest(request);
    const { projectId: project, action, ...input } = await readBoundedJsonObject(request, 4096);
    const projectId = assertValidOpaqueId(project, "projectId");
    if (action === "revoke" && Object.keys(input).length === 1) {
      revokeMcpGrant(projectId, assertValidOpaqueId(input.id, "id"));
      return jsonSuccess({ revoked: true });
    }
    if (action !== "issue" || Object.keys(input).length !== 2 || typeof input.readerSafe !== "boolean" || typeof input.submit !== "boolean") {
      throw badRequest("Choose project access for the MCP credential.");
    }
    const { sqlite } = await getRuntimeDatabase();
    if (!createManuscriptRepository(sqlite).getActiveProject(projectId)) throw notFound("Project was not found.");
    return jsonSuccess(issueMcpGrant(projectId, input.readerSafe, input.submit), 201);
  } catch (error) { return jsonError(error); }
}
