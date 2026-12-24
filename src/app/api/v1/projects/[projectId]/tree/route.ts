import { type NextRequest } from "next/server";
import { getRuntimeDatabase } from "../../../../../../db/runtime.ts";
import {
  jsonError,
  jsonSuccess,
  verifyLocalReadRequest,
} from "../../../../../../security/local-request.ts";
import { createManuscriptService } from "../../../../../../services/manuscript-service.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ projectId: string }> },
) {
  try {
    verifyLocalReadRequest(request);
    const { projectId } = await context.params;
    const conn = await getRuntimeDatabase();
    const service = createManuscriptService(conn.sqlite);
    const tree = service.getProjectTree(projectId);
    return jsonSuccess(tree, 200);
  } catch (error) {
    return jsonError(error);
  }
}
