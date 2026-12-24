import type { NextRequest } from "next/server";
import { getRuntimeDatabase } from "../../../../../db/runtime.ts";
import { jsonError, jsonSuccess, readBoundedJsonObject, verifyLocalMutationRequest } from "../../../../../security/local-request.ts";
import { createPassageService } from "../../../../../services/passage-service.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  try {
    verifyLocalMutationRequest(request);
    const input = await readBoundedJsonObject(request, 8 * 1024);
    const { sqlite } = await getRuntimeDatabase();
    return jsonSuccess(createPassageService(sqlite).retrieve(input));
  } catch (error) {
    return jsonError(error);
  }
}
