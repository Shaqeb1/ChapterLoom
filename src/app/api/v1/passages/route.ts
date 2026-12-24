import type { NextRequest } from "next/server";
import { getRuntimeDatabase } from "../../../../db/runtime.ts";
import { jsonError, jsonSuccess, readBoundedJsonObject, verifyLocalAuthorReadRequest, verifyLocalMutationRequest } from "../../../../security/local-request.ts";
import { createPassageService } from "../../../../services/passage-service.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    verifyLocalAuthorReadRequest(request);
    const { sqlite } = await getRuntimeDatabase();
    return jsonSuccess(createPassageService(sqlite).list(request.nextUrl.searchParams.get("projectId")));
  } catch (error) {
    return jsonError(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    verifyLocalMutationRequest(request);
    const input = await readBoundedJsonObject(request, 64 * 1024);
    const { sqlite } = await getRuntimeDatabase();
    return jsonSuccess(createPassageService(sqlite).draft(input), 201);
  } catch (error) {
    return jsonError(error);
  }
}
