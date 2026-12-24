import type { NextRequest } from "next/server";
import { getRuntimeDatabase } from "../../../../../../db/runtime.ts";
import { jsonError, jsonSuccess, readBoundedJsonObject, verifyLocalMutationRequest } from "../../../../../../security/local-request.ts";
import { createProposalReviewService } from "../../../../../../services/proposal-review-service.ts";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function POST(request: NextRequest, context: { params: Promise<{ itemId: string }> }) {
  try { verifyLocalMutationRequest(request); const body = await readBoundedJsonObject(request, 256 * 1024); const { itemId } = await context.params; const { sqlite } = await getRuntimeDatabase(); return jsonSuccess(createProposalReviewService(sqlite).review(itemId, body)); }
  catch (error) { return jsonError(error); }
}
