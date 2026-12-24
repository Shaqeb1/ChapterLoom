import { type NextRequest } from "next/server";
import { badRequest } from "../../../../../../domain/errors.ts";
import { getRuntimeDatabase } from "../../../../../../db/runtime.ts";
import {
  jsonError,
  jsonSuccess,
  readBoundedJsonObject,
  verifyLocalMutationRequest,
} from "../../../../../../security/local-request.ts";
import { createManuscriptService } from "../../../../../../services/manuscript-service.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ sceneId: string }> },
) {
  try {
    verifyLocalMutationRequest(request);
    const { sceneId } = await context.params;
    const body = await readBoundedJsonObject(request);
    for (const key of Object.keys(body)) {
      if (
        key !== "projectId" &&
        key !== "expectedContextEpoch" &&
        key !== "title" &&
        key !== "authorBeats" &&
        key !== "povEntityId" &&
        key !== "status" &&
        key !== "colorTag" &&
        key !== "synopsis" &&
        key !== "worldEntryId" &&
        key !== "worldExitId"
      ) {
        throw badRequest(`Unsupported property "${key}" in scene metadata request.`);
      }
    }

    const conn = await getRuntimeDatabase();
    const service = createManuscriptService(conn.sqlite);
    const result = service.updateSceneMetadata({
      sceneId,
      projectId: body.projectId,
      expectedContextEpoch: body.expectedContextEpoch,
      title: body.title,
      authorBeats: body.authorBeats,
      povEntityId: body.povEntityId,
      status: body.status,
      colorTag: body.colorTag,
      synopsis: body.synopsis,
      worldEntryId: body.worldEntryId,
      worldExitId: body.worldExitId,
    });
    return jsonSuccess(result, 200);
  } catch (error) {
    return jsonError(error);
  }
}
