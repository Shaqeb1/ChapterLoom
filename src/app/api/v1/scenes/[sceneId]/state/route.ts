import { type NextRequest } from "next/server";
import { getRuntimeDatabase } from "../../../../../../db/runtime.ts";
import { jsonError, jsonSuccess, verifyLocalReadRequest } from "../../../../../../security/local-request.ts";
import { createSceneStateService, readSceneStateQuery } from "../../../../../../services/scene-state-service.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest, context: { params: Promise<{ sceneId: string }> }) {
  try {
    verifyLocalReadRequest(request);
    const { sceneId } = await context.params;
    const { sqlite } = await getRuntimeDatabase();
    const result = createSceneStateService(sqlite).resolve(readSceneStateQuery(sceneId, request.nextUrl.searchParams));
    return jsonSuccess(result);
  } catch (error) {
    return jsonError(error);
  }
}
