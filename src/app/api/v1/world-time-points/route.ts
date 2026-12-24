import { type NextRequest } from "next/server";
import { badRequest } from "../../../../domain/errors.ts";
import { getRuntimeDatabase } from "../../../../db/runtime.ts";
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

export async function GET(request: NextRequest) {
  try {
    verifyLocalReadRequest(request);
    const projectId = request.nextUrl.searchParams.get("projectId");
    const conn = await getRuntimeDatabase();
    const service = createManuscriptService(conn.sqlite);
    const worldTimePoints = service.listWorldTimePoints({ projectId });
    return jsonSuccess({ worldTimePoints }, 200);
  } catch (error) {
    return jsonError(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    verifyLocalMutationRequest(request);
    const body = await readBoundedJsonObject(request);
    for (const key of Object.keys(body)) {
      if (key !== "projectId" && key !== "ordinal" && key !== "label") {
        throw badRequest(`Unsupported property "${key}" in world-time point creation request.`);
      }
    }
    const conn = await getRuntimeDatabase();
    const service = createManuscriptService(conn.sqlite);
    const result = service.createWorldTimePoint({
      projectId: body.projectId,
      ordinal: body.ordinal,
      label: body.label,
    });
    return jsonSuccess(result, 201);
  } catch (error) {
    return jsonError(error);
  }
}
