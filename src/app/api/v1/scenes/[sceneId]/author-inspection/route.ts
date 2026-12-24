import { type NextRequest } from "next/server";
import { getRuntimeDatabase } from "../../../../../../db/runtime.ts";
import { jsonError, jsonSuccess, verifyLocalAuthorReadRequest } from "../../../../../../security/local-request.ts";
import { createSceneStateService, readSceneStateQuery } from "../../../../../../services/scene-state-service.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest, context: { params: Promise<{ sceneId: string }> }) {
  try {
    verifyLocalAuthorReadRequest(request);
    const { sceneId } = await context.params;
    const { sqlite } = await getRuntimeDatabase();
    return jsonSuccess(createSceneStateService(sqlite).inspect(readSceneStateQuery(sceneId, request.nextUrl.searchParams)));
  } catch (error) {
    return jsonError(error);
  }
}
