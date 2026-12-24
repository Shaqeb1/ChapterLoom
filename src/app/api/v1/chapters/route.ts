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

const ALLOWED_CHAPTER_KEYS = new Set(["bookId", "title", "projectId"]);

export async function POST(request: NextRequest) {
  try {
    verifyLocalMutationRequest(request);
    const body = await readBoundedJsonObject(request);
    for (const key of Object.keys(body)) {
      if (!ALLOWED_CHAPTER_KEYS.has(key)) {
        throw badRequest(`Unsupported field "${key}" in chapter request.`);
      }
    }

    const conn = await getRuntimeDatabase();
    const service = createManuscriptService(conn.sqlite);
    const created = service.createChapter({
      bookId: body.bookId,
      title: body.title,
      projectId: body.projectId,
    });
    return jsonSuccess(created, 201);
  } catch (error) {
    return jsonError(error);
  }
}
