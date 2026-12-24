import { type NextRequest } from "next/server";
import { getRuntimeDatabase } from "../../../../../db/runtime.ts";
import { badRequest } from "../../../../../domain/errors.ts";
import {
  jsonError,
  jsonSuccess,
  readBoundedJsonObject,
  verifyLocalMutationRequest,
  verifyLocalReadRequest,
} from "../../../../../security/local-request.ts";
import { createManuscriptService } from "../../../../../services/manuscript-service.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ALLOWED_UPDATE_ENTITY_KEYS = new Set(["projectId", "kind", "authorLabel", "authorNotes"]);

export async function GET(request: NextRequest, context: { params: Promise<{ entityId: string }> }) {
  try {
    verifyLocalReadRequest(request);
    const { entityId } = await context.params;
    const projectId = request.nextUrl.searchParams.get("projectId");
    const { sqlite } = await getRuntimeDatabase();
    const scenes = createManuscriptService(sqlite).listEntityScenes({ projectId, entityId });
    return jsonSuccess({ scenes }, 200);
  } catch (error) {
    return jsonError(error);
  }
}

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ entityId: string }> },
) {
  try {
    verifyLocalMutationRequest(request);
    const { entityId } = await context.params;
    const body = await readBoundedJsonObject(request);
    for (const key of Object.keys(body)) {
      if (!ALLOWED_UPDATE_ENTITY_KEYS.has(key)) {
        throw badRequest(`Unsupported field "${key}" in entity update request.`);
      }
    }

    const conn = await getRuntimeDatabase();
    const service = createManuscriptService(conn.sqlite);
    const updated = service.updateEntity({
      entityId,
      projectId: body.projectId,
      kind: body.kind,
      authorLabel: body.authorLabel,
      authorNotes: body.authorNotes,
    });
    return jsonSuccess(updated, 200);
  } catch (error) {
    return jsonError(error);
  }
}

export async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ entityId: string }> },
) {
  try {
    verifyLocalMutationRequest(request);
    const { entityId } = await context.params;
    const projectId = request.nextUrl.searchParams.get("projectId") ?? undefined;
    const conn = await getRuntimeDatabase();
    const service = createManuscriptService(conn.sqlite);
    const result = service.removeEntity({ entityId, projectId });
    return jsonSuccess(result, 200);
  } catch (error) {
    return jsonError(error);
  }
}
