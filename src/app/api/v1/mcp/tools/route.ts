import type { NextRequest } from "next/server";
import { getRuntimeDatabase } from "../../../../../db/runtime.ts";
import { AppServiceError, badRequest, payloadTooLarge } from "../../../../../domain/errors.ts";
import { jsonSuccess, readBoundedJsonObject } from "../../../../../security/local-request.ts";
import { requireMcpGrant } from "../../../../../security/mcp-access.ts";
import { callMcpTool } from "../../../../../services/mcp-service.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  try {
    const scope = requireMcpGrant(request.headers);
    const body = await readBoundedJsonObject(request, 600 * 1024);
    if (Object.keys(body).some(key => key !== "name" && key !== "arguments")) throw badRequest("Invalid MCP request.");
    const { sqlite } = await getRuntimeDatabase();
    const result = callMcpTool(sqlite, scope, body.name, body.arguments);
    if (Buffer.byteLength(JSON.stringify(result)) > 256 * 1024) throw payloadTooLarge(256 * 1024);
    return jsonSuccess(result);
  } catch (error) {
    const known = error instanceof AppServiceError;
    return jsonSuccess({ error: { code: known ? error.code : "INTERNAL_ERROR" } }, known ? error.status : 500);
  }
}
