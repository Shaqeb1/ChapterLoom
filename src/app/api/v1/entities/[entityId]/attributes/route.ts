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

const ALLOWED_PUT_KEYS = new Set(["projectId", "attrKey", "attrValue", "sortOrder"]);

export async function PUT(
  request: NextRequest,
  context: { params: Promise<{ entityId: string }> },
) {
  try {
    verifyLocalMutationRequest(request);
    const { entityId } = await context.params;
    const body = await readBoundedJsonObject(request);
    for (const key of Object.keys(body)) {
      if (!ALLOWED_PUT_KEYS.has(key)) {
        throw badRequest(`Unsupported field "${key}" in entity attribute request.`);
      }
    }
    const conn = await getRuntimeDatabase();
    const service = createManuscriptService(conn.sqlite);
    const result = service.upsertEntityAttribute({
      entityId,
      projectId: body.projectId,
      attrKey: body.attrKey,
      attrValue: body.attrValue,
      sortOrder: body.sortOrder,
    });
    return jsonSuccess(result, 200);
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
    const attributeId = request.nextUrl.searchParams.get("attributeId");
    const projectId = request.nextUrl.searchParams.get("projectId") ?? undefined;
    if (!attributeId) {
      throw badRequest("Query parameter attributeId is required.");
    }
    const conn = await getRuntimeDatabase();
    const service = createManuscriptService(conn.sqlite);
    const result = service.removeEntityAttribute({ attributeId, entityId, projectId });
    return jsonSuccess(result, 200);
  } catch (error) {
    return jsonError(error);
  }
}
