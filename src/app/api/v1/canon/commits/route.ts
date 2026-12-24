import { type NextRequest } from "next/server";
import { getRuntimeDatabase } from "../../../../../db/runtime.ts";
import { jsonError, jsonSuccess, readBoundedJsonObject, verifyLocalMutationRequest } from "../../../../../security/local-request.ts";
import { createCanonService } from "../../../../../services/canon-service.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  try {
    verifyLocalMutationRequest(request);
    const command = await readBoundedJsonObject(request, 512 * 1024);
    const { sqlite } = await getRuntimeDatabase();
    return jsonSuccess(createCanonService(sqlite).commit(command), 201);
  } catch (error) {
    return jsonError(error);
  }
}
