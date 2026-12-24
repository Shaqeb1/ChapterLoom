import { type NextRequest } from "next/server";
import { getRuntimeDatabase } from "../../../../../../../db/runtime.ts";
import {
  jsonError,
  jsonSuccess,
  verifyLocalMutationRequest,
} from "../../../../../../../security/local-request.ts";
import { createManuscriptService } from "../../../../../../../services/manuscript-service.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ sceneId: string; entityId: string }> },
) {
  try {
    verifyLocalMutationRequest(request);
    const { sceneId, entityId } = await context.params;
    const projectId = request.nextUrl.searchParams.get("projectId") ?? undefined;
    const conn = await getRuntimeDatabase();
    const service = createManuscriptService(conn.sqlite);
    const result = service.detachEntityFromScene({
      sceneId,
      entityId,
      projectId,
    });
    return jsonSuccess(result, 200);
  } catch (error) {
    return jsonError(error);
  }
}
