import { type NextRequest } from "next/server";
import { badRequest } from "../../../../../domain/errors.ts";
import { getRuntimeDatabase } from "../../../../../db/runtime.ts";
import {
  jsonError,
  jsonSuccess,
  readBoundedJsonObject,
  verifyLocalMutationRequest,
} from "../../../../../security/local-request.ts";
import { createManuscriptService } from "../../../../../services/manuscript-service.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ pointId: string }> },
) {
  try {
    verifyLocalMutationRequest(request);
    const { pointId } = await context.params;
    const body = await readBoundedJsonObject(request);
    for (const key of Object.keys(body)) {
      if (
        key !== "projectId" &&
        key !== "expectedContextEpoch" &&
        key !== "ordinal" &&
        key !== "label" &&
        key !== "confirmCanonImpact"
      ) {
        throw badRequest(`Unsupported property "${key}" in world-time point update request.`);
      }
    }

    const conn = await getRuntimeDatabase();
    const service = createManuscriptService(conn.sqlite);
    const result = service.updateWorldTimePoint({
      pointId,
      projectId: body.projectId,
      expectedContextEpoch: body.expectedContextEpoch,
      ordinal: body.ordinal,
      label: body.label,
      confirmCanonImpact: body.confirmCanonImpact,
    });
    return jsonSuccess(result, 200);
  } catch (error) {
    return jsonError(error);
  }
}

export async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ pointId: string }> },
) {
  try {
    verifyLocalMutationRequest(request);
    const { pointId } = await context.params;
    const projectId = request.nextUrl.searchParams.get("projectId") ?? undefined;
    const rawEpoch = request.nextUrl.searchParams.get("expectedContextEpoch");
    let expectedContextEpoch: number | undefined;
    if (rawEpoch !== null) {
      const parsed = Number(rawEpoch);
      if (!Number.isInteger(parsed) || parsed < 0) {
        throw badRequest("expectedContextEpoch query parameter must be a non-negative integer.");
      }
      expectedContextEpoch = parsed;
    }

    const conn = await getRuntimeDatabase();
    const service = createManuscriptService(conn.sqlite);
    const result = service.deleteWorldTimePoint({
      pointId,
      projectId,
      expectedContextEpoch,
    });
    return jsonSuccess(result, 200);
  } catch (error) {
    return jsonError(error);
  }
}
