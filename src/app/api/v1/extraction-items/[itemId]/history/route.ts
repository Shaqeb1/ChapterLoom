import type { NextRequest } from "next/server";
import { getRuntimeDatabase } from "../../../../../../db/runtime.ts";
import { jsonError, jsonSuccess, verifyLocalAuthorReadRequest } from "../../../../../../security/local-request.ts";
import { createProposalReviewService } from "../../../../../../services/proposal-review-service.ts";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(request: NextRequest, context: { params: Promise<{ itemId: string }> }) {
  try { verifyLocalAuthorReadRequest(request); const { itemId } = await context.params; const { sqlite } = await getRuntimeDatabase(); return jsonSuccess(createProposalReviewService(sqlite).history(itemId, request.nextUrl.searchParams.get("projectId"))); }
  catch (error) { return jsonError(error); }
}
