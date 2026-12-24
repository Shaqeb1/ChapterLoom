import type { NextRequest } from "next/server";
import { getRuntimeDatabase } from "../../../../../../db/runtime.ts";
import { jsonError, jsonSuccess, verifyLocalAuthorReadRequest } from "../../../../../../security/local-request.ts";
import { createProposalReviewService } from "../../../../../../services/proposal-review-service.ts";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(request: NextRequest, context: { params: Promise<{ runId: string }> }) {
  try { verifyLocalAuthorReadRequest(request); const { runId } = await context.params; const { sqlite } = await getRuntimeDatabase(); const limit = request.nextUrl.searchParams.get("limit"), offset = request.nextUrl.searchParams.get("offset"); return jsonSuccess(createProposalReviewService(sqlite).inspect(runId, request.nextUrl.searchParams.get("projectId"), { ...(limit !== null && { limit: Number(limit) }), ...(offset !== null && { offset: Number(offset) }) })); }
  catch (error) { return jsonError(error); }
}
