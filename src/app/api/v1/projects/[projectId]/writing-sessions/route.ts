import { type NextRequest } from "next/server";
import { getRuntimeDatabase } from "../../../../../../db/runtime.ts";
import {
  jsonError,
  jsonSuccess,
  readBoundedJsonObject,
  verifyLocalAuthorReadRequest,
  verifyLocalMutationRequest,
} from "../../../../../../security/local-request.ts";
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
    return jsonSuccess(createInsightsService(conn.sqlite).listWritingSessions(projectId));
  } catch (error) {
    return jsonError(error);
  }
}

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ projectId: string }> },
) {
  try {
    verifyLocalMutationRequest(request);
    const { projectId } = await context.params;
    const body = await readBoundedJsonObject(request, 8192);
    const conn = await getRuntimeDatabase();
    const created = createInsightsService(conn.sqlite).logWritingSession({
      projectId,
      sessionDate: body.sessionDate,
      wordsAdded: body.wordsAdded,
      wordsDeleted: body.wordsDeleted,
      durationSeconds: body.durationSeconds,
    });
    return jsonSuccess(created, 201);
  } catch (error) {
    return jsonError(error);
  }
}
