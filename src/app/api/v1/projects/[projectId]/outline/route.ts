import type { NextRequest } from "next/server";
import { getRuntimeDatabase } from "../../../../../../db/runtime.ts";
import { badRequest } from "../../../../../../domain/errors.ts";
import { jsonError, jsonSuccess, readBoundedJsonObject, verifyLocalMutationRequest } from "../../../../../../security/local-request.ts";
import { createManuscriptService } from "../../../../../../services/manuscript-service.ts";

export const runtime = "nodejs";

export async function POST(request: NextRequest, context: { params: Promise<{ projectId: string }> }) {
  try {
    verifyLocalMutationRequest(request);
    const { projectId } = await context.params;
    const body = await readBoundedJsonObject(request);
    if (Object.keys(body).some(key => !["bookId", "chapterId", "cards", "expectedContextEpoch"].includes(key))) {
      throw badRequest("Unexpected outline field.");
    }
    const { sqlite } = await getRuntimeDatabase();
    const tree = createManuscriptService(sqlite).appendOutline({
      projectId, bookId: body.bookId, chapterId: body.chapterId, cards: body.cards,
      expectedContextEpoch: body.expectedContextEpoch,
    });
    return jsonSuccess(tree, 201);
  } catch (error) {
    return jsonError(error);
  }
}
