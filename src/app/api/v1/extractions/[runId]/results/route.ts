import type { NextRequest } from "next/server";
import { getRuntimeDatabase } from "../../../../../../db/runtime.ts";
import { jsonError, jsonSuccess, readBoundedJsonObject, verifyLocalMutationRequest } from "../../../../../../security/local-request.ts";
import { createExtractionService } from "../../../../../../services/extraction-service.ts";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function POST(request: NextRequest, context: { params: Promise<{ runId: string }> }) {
  try { verifyLocalMutationRequest(request); const body = await readBoundedJsonObject(request, 512 * 1024); const { runId } = await context.params; const { sqlite } = await getRuntimeDatabase(); return jsonSuccess(createExtractionService(sqlite).importResult(runId, body)); }
  catch (error) { return jsonError(error); }
}
