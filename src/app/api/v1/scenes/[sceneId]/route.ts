import { type NextRequest } from "next/server";
import { getRuntimeDatabase } from "../../../../../db/runtime.ts";
import {
  jsonError,
  jsonSuccess,
  verifyLocalReadRequest,
} from "../../../../../security/local-request.ts";
import { createManuscriptService } from "../../../../../services/manuscript-service.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ sceneId: string }> },
) {
  try {
    verifyLocalReadRequest(request);
    const { sceneId } = await context.params;
    const expectedProjectId = request.nextUrl.searchParams.get("projectId") ?? undefined;
    const includeArchived = request.nextUrl.searchParams.get("includeArchived") === "1";
    const conn = await getRuntimeDatabase();
    const service = createManuscriptService(conn.sqlite);
    const sceneDetail = service.getScene(sceneId, expectedProjectId, { includeArchived });
    return jsonSuccess(sceneDetail, 200);
  } catch (error) {
    return jsonError(error);
  }
}
