import type { NextRequest } from "next/server";
import { getRuntimeDatabase } from "../../../../../../db/runtime.ts";
import { jsonError, jsonSuccess, readBoundedJsonObject, verifyLocalMutationRequest } from "../../../../../../security/local-request.ts";
import { createProposalReviewService } from "../../../../../../services/proposal-review-service.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest, context: { params: Promise<{ runId: string }> }) {
  try {
    verifyLocalMutationRequest(request);
    const { runId } = await context.params;
    const input = await readBoundedJsonObject(request);
    const { sqlite } = await getRuntimeDatabase();
    return jsonSuccess(createProposalReviewService(sqlite).approve(runId, input));
  } catch (error) {
    return jsonError(error);
  }
}
