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

const ALLOWED_REORDER_KEYS = new Set(["expectedContextEpoch", "moves"]);
const ALLOWED_MOVE_KEYS = new Set(["id", "parentId", "position"]);

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ projectId: string }> },
) {
  try {
    verifyLocalMutationRequest(request);
    const { projectId } = await context.params;
    const body = await readBoundedJsonObject(request);
    for (const key of Object.keys(body)) {
      if (!ALLOWED_REORDER_KEYS.has(key)) {
        throw badRequest(`Unsupported field "${key}" in reorder request.`);
      }
    }
    if (Array.isArray(body.moves)) {
      for (let i = 0; i < body.moves.length; i++) {
        const move = body.moves[i];
        if (move && typeof move === "object" && !Array.isArray(move)) {
          for (const key of Object.keys(move)) {
            if (!ALLOWED_MOVE_KEYS.has(key)) {
              throw badRequest(`Unsupported field "${key}" in moves[${i}].`);
            }
          }
        }
      }
    }

    const conn = await getRuntimeDatabase();
    const service = createManuscriptService(conn.sqlite);
    const updatedTree = service.reorderHierarchy({
      projectId,
      expectedContextEpoch: body.expectedContextEpoch,
      moves: body.moves,
    });
    return jsonSuccess(updatedTree, 200);
  } catch (error) {
    return jsonError(error);
  }
}
