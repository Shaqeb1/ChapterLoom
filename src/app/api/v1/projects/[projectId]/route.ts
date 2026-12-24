import type { NextRequest } from "next/server";
import { getRuntimeDatabase } from "../../../../../db/runtime.ts";
import { badRequest } from "../../../../../domain/errors.ts";
import { jsonError, jsonSuccess, readBoundedJsonObject, verifyLocalMutationRequest } from "../../../../../security/local-request.ts";
import { createManuscriptService } from "../../../../../services/manuscript-service.ts";

export const runtime = "nodejs";

export async function PATCH(request: NextRequest, context: { params: Promise<{ projectId: string }> }) {
  try {
    verifyLocalMutationRequest(request);
    const { projectId } = await context.params;
    const body = await readBoundedJsonObject(request);
    if (Object.keys(body).some(key => !["title", "genre", "expectedContextEpoch"].includes(key))) {
      throw badRequest("Unsupported project field.");
    }
    const { sqlite } = await getRuntimeDatabase();
    const project = createManuscriptService(sqlite).updateProjectDetails({
      projectId, title: body.title, genre: body.genre, expectedContextEpoch: body.expectedContextEpoch,
    });
    return jsonSuccess({ project }, 200);
  } catch (error) {
    return jsonError(error);
  }
}
