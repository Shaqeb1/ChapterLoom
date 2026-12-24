import type { NextRequest } from "next/server";
import { getRuntimeDatabase } from "../../../../../../../db/runtime.ts";
import { jsonError, jsonSuccess, readBoundedJsonObject, verifyLocalMutationRequest } from "../../../../../../../security/local-request.ts";
import { createClipboardService } from "../../../../../../../services/clipboard-service.ts";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function POST(request: NextRequest, context: { params: Promise<{ requestId: string }> }) {
  try {
    verifyLocalMutationRequest(request);
    const input = await readBoundedJsonObject(request, 512 * 1024);
    const { requestId } = await context.params;
    const { sqlite } = await getRuntimeDatabase();
    return jsonSuccess(createClipboardService(sqlite).importResponse(requestId, input));
  } catch (error) { return jsonError(error); }
}
