import { type NextRequest } from "next/server";
import { getRuntimeDatabase } from "../../../../db/runtime.ts";
import { badRequest } from "../../../../domain/errors.ts";
import {
  jsonError,
  jsonSuccess,
  readBoundedJsonObject,
  verifyLocalMutationRequest,
} from "../../../../security/local-request.ts";
import { createManuscriptService } from "../../../../services/manuscript-service.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ALLOWED_SCENE_KEYS = new Set(["chapterId", "title", "projectId", "bookId"]);

export async function POST(request: NextRequest) {
  try {
    verifyLocalMutationRequest(request);
    const body = await readBoundedJsonObject(request);
    for (const key of Object.keys(body)) {
      if (!ALLOWED_SCENE_KEYS.has(key)) {
        throw badRequest(`Unsupported field "${key}" in scene request.`);
      }
    }

    const conn = await getRuntimeDatabase();
    const service = createManuscriptService(conn.sqlite);
    const created = service.createScene({
      chapterId: body.chapterId,
      title: body.title,
      projectId: body.projectId,
      bookId: body.bookId,
    });
    return jsonSuccess(created, 201);
  } catch (error) {
    return jsonError(error);
  }
}
