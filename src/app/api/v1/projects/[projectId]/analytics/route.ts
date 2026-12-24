import { type NextRequest } from "next/server";
import { getRuntimeDatabase } from "../../../../../../db/runtime.ts";
import { jsonError, jsonSuccess, verifyLocalAuthorReadRequest } from "../../../../../../security/local-request.ts";
import { createInsightsService } from "../../../../../../services/insights-service.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ projectId: string }> },
) {
  try {
    verifyLocalAuthorReadRequest(request);
    const { projectId } = await context.params;
    const conn = await getRuntimeDatabase();
    return jsonSuccess(createInsightsService(conn.sqlite).getProjectAnalytics(projectId));
  } catch (error) {
    return jsonError(error);
  }
}
