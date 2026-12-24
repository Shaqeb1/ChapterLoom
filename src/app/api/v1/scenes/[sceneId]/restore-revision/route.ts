import { type NextRequest } from "next/server";
import { getRuntimeDatabase } from "../../../../../../db/runtime.ts";
import { badRequest } from "../../../../../../domain/errors.ts";
import {
  jsonError,
  jsonSuccess,
  readBoundedJsonObject,
  verifyLocalMutationRequest,
} from "../../../../../../security/local-request.ts";
import { createManuscriptService } from "../../../../../../services/manuscript-service.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ALLOWED_RESTORE_KEYS = new Set([
  "revisionId",
  "baseRevisionId",
  "projectId",
  "clientMutationId",
]);

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ sceneId: string }> },
) {
  try {
    verifyLocalMutationRequest(request);
    const { sceneId } = await context.params;
    const body = await readBoundedJsonObject(request);
    for (const key of Object.keys(body)) {
      if (!ALLOWED_RESTORE_KEYS.has(key)) {
        throw badRequest(`Unsupported field "${key}" in restore-revision request.`);
      }
    }

    const conn = await getRuntimeDatabase();
    const service = createManuscriptService(conn.sqlite);
    const result = service.restoreSceneRevision({
      sceneId,
      revisionId: body.revisionId,
      baseRevisionId: body.baseRevisionId,
      projectId: body.projectId,
      clientMutationId: body.clientMutationId,
    });
    return jsonSuccess(result, 201);
  } catch (error) {
    return jsonError(error);
  }
}
