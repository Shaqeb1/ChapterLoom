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

const MAX_DOCUMENT_BODY_BYTES = 2 * 1024 * 1024;
const ALLOWED_DOCUMENT_SAVE_KEYS = new Set([
  "baseRevisionId",
  "clientMutationId",
  "document",
  "projectId",
  "reason",
]);

export async function PUT(
  request: NextRequest,
  context: { params: Promise<{ sceneId: string }> },
) {
  try {
    verifyLocalMutationRequest(request);
    const { sceneId } = await context.params;
    const body = await readBoundedJsonObject(request, MAX_DOCUMENT_BODY_BYTES);
    for (const key of Object.keys(body)) {
      if (!ALLOWED_DOCUMENT_SAVE_KEYS.has(key)) {
        throw badRequest(`Unsupported field "${key}" in document save request.`);
      }
    }

    const conn = await getRuntimeDatabase();
    const service = createManuscriptService(conn.sqlite);
    const result = service.saveSceneDocument({
      sceneId,
      baseRevisionId: body.baseRevisionId,
      clientMutationId: body.clientMutationId,
      document: body.document,
      projectId: body.projectId,
      reason: body.reason,
    });
    return jsonSuccess(result, 200);
  } catch (error) {
    return jsonError(error);
  }
}
