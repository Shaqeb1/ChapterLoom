import { type NextRequest } from "next/server";
import { getRuntimeDatabase } from "../../../../../../db/runtime.ts";
import { badRequest } from "../../../../../../domain/errors.ts";
import {
  jsonError,
  jsonSuccess,
  verifyLocalReadRequest,
} from "../../../../../../security/local-request.ts";
import { createManuscriptService } from "../../../../../../services/manuscript-service.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function parseOptionalIntQuery(value: string | null, name: string): number | undefined {
  if (value === null) return undefined;
  if (!/^\d+$/.test(value)) {
    throw badRequest(`${name} must be a non-negative integer.`);
  }
  return Number(value);
}

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ sceneId: string }> },
) {
  try {
    verifyLocalReadRequest(request);
    const { sceneId } = await context.params;
    const search = request.nextUrl.searchParams;
    const projectId = search.get("projectId") ?? undefined;
    const limit = parseOptionalIntQuery(search.get("limit"), "limit");
    const offset = parseOptionalIntQuery(search.get("offset"), "offset");

    const conn = await getRuntimeDatabase();
    const service = createManuscriptService(conn.sqlite);
    const result = service.listSceneRevisions({ sceneId, projectId, limit, offset });
    return jsonSuccess(result, 200);
  } catch (error) {
    return jsonError(error);
  }
}
