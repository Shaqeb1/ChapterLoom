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

const ALLOWED_POST_KEYS = new Set(["projectId", "alias"]);

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ entityId: string }> },
) {
  try {
    verifyLocalMutationRequest(request);
    const { entityId } = await context.params;
    const body = await readBoundedJsonObject(request);
    for (const key of Object.keys(body)) {
      if (!ALLOWED_POST_KEYS.has(key)) {
        throw badRequest(`Unsupported field "${key}" in entity alias request.`);
      }
    }
    const conn = await getRuntimeDatabase();
    const service = createManuscriptService(conn.sqlite);
    const result = service.addEntityAlias({
      entityId,
      projectId: body.projectId,
      alias: body.alias,
    });
    return jsonSuccess(result, 201);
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
    const aliasId = request.nextUrl.searchParams.get("aliasId");
    const projectId = request.nextUrl.searchParams.get("projectId") ?? undefined;
    if (!aliasId) {
      throw badRequest("Query parameter aliasId is required.");
    }
    const conn = await getRuntimeDatabase();
    const service = createManuscriptService(conn.sqlite);
    const result = service.removeEntityAlias({ aliasId, entityId, projectId });
    return jsonSuccess(result, 200);
  } catch (error) {
    return jsonError(error);
  }
}
