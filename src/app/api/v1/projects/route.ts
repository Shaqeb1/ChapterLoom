import { type NextRequest } from "next/server";
import { getRuntimeDatabase } from "../../../../db/runtime.ts";
import { badRequest } from "../../../../domain/errors.ts";
import {
  jsonError,
  jsonSuccess,
  readBoundedJsonObject,
  verifyLocalMutationRequest,
  verifyLocalReadRequest,
} from "../../../../security/local-request.ts";
import { createManuscriptService } from "../../../../services/manuscript-service.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ALLOWED_CREATE_KEYS = new Set(["title", "genre"]);

export async function GET(request: NextRequest) {
  try {
    verifyLocalReadRequest(request);
    const conn = await getRuntimeDatabase();
    const service = createManuscriptService(conn.sqlite);
    const projects = service.listProjects();
    return jsonSuccess({ projects }, 200);
  } catch (error) {
    return jsonError(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    verifyLocalMutationRequest(request);
    const body = await readBoundedJsonObject(request);
    for (const key of Object.keys(body)) {
      if (!ALLOWED_CREATE_KEYS.has(key)) {
        throw badRequest(`Unsupported field "${key}" in request body.`);
      }
    }

    const conn = await getRuntimeDatabase();
    const service = createManuscriptService(conn.sqlite);
    const created = service.createProject({
      title: body.title,
      genre: body.genre,
    });
    return jsonSuccess(created, 201);
  } catch (error) {
    return jsonError(error);
  }
}
