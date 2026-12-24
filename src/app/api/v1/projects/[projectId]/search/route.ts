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

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ projectId: string }> },
) {
  try {
    verifyLocalMutationRequest(request);
    const { projectId } = await context.params;
    const body = await readBoundedJsonObject(request, 4 * 1024);
    if (Object.keys(body).some((key) => key !== "query")) {
      throw badRequest('Manuscript search accepts only the "query" field.');
    }

    const conn = await getRuntimeDatabase();
    const service = createManuscriptService(conn.sqlite);
    return jsonSuccess(service.searchManuscript(projectId, body.query));
  } catch (error) {
    return jsonError(error);
  }
}
