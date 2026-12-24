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

const ALLOWED_ARCHIVE_KEYS = new Set(["expectedContextEpoch", "projectId"]);

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ sceneId: string }> },
) {
  try {
    verifyLocalMutationRequest(request);
    const { sceneId } = await context.params;
    const body = await readBoundedJsonObject(request);
    for (const key of Object.keys(body)) {
      if (!ALLOWED_ARCHIVE_KEYS.has(key)) {
        throw badRequest(`Unsupported field "${key}" in archive request.`);
      }
    }

    const conn = await getRuntimeDatabase();
    const service = createManuscriptService(conn.sqlite);
    const result = service.archiveScene({
      sceneId,
      expectedContextEpoch: body.expectedContextEpoch,
      projectId: body.projectId,
    });
    return jsonSuccess(result, 200);
  } catch (error) {
    return jsonError(error);
  }
}
