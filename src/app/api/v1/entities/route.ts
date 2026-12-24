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

const ALLOWED_CREATE_ENTITY_KEYS = new Set(["projectId", "kind", "authorLabel", "authorNotes"]);

export async function GET(request: NextRequest) {
  try {
    verifyLocalReadRequest(request);
    const search = request.nextUrl.searchParams;
    const projectId = search.get("projectId");
    const kind = search.get("kind") ?? undefined;
    if (!projectId) {
      throw badRequest("projectId query parameter is required.");
    }

    const conn = await getRuntimeDatabase();
    const service = createManuscriptService(conn.sqlite);
    const entities = service.listEntities({ projectId, kind });
    return jsonSuccess({ entities }, 200);
  } catch (error) {
    return jsonError(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    verifyLocalMutationRequest(request);
    const body = await readBoundedJsonObject(request);
    for (const key of Object.keys(body)) {
      if (!ALLOWED_CREATE_ENTITY_KEYS.has(key)) {
        throw badRequest(`Unsupported field "${key}" in entity creation request.`);
      }
    }

    const conn = await getRuntimeDatabase();
    const service = createManuscriptService(conn.sqlite);
    const created = service.createEntity({
      projectId: body.projectId,
      kind: body.kind,
      authorLabel: body.authorLabel,
      authorNotes: body.authorNotes,
    });
    return jsonSuccess(created, 201);
  } catch (error) {
    return jsonError(error);
  }
}
