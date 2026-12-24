import type { NextRequest } from "next/server";
import { getRuntimeDatabase } from "../../../../../db/runtime.ts";
import { jsonError, jsonSuccess, readBoundedJsonObject, verifyLocalMutationRequest } from "../../../../../security/local-request.ts";
import { createContextCompilerService } from "../../../../../services/context-compiler-service.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  try {
    verifyLocalMutationRequest(request);
    const input = await readBoundedJsonObject(request, 256 * 1024);
    const { sqlite } = await getRuntimeDatabase();
    return jsonSuccess(createContextCompilerService(sqlite).compileSceneContext(input));
  } catch (error) {
    return jsonError(error);
  }
}
