import type { NextRequest } from "next/server";
import { getRuntimeDatabase } from "../../../../../db/runtime.ts";
import { jsonError, jsonSuccess, readBoundedJsonObject, verifyLocalAuthorReadRequest, verifyLocalMutationRequest } from "../../../../../security/local-request.ts";
import { createClipboardService } from "../../../../../services/clipboard-service.ts";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(request: NextRequest) {
  try {
    verifyLocalAuthorReadRequest(request);
    const { sqlite } = await getRuntimeDatabase();
    return jsonSuccess(createClipboardService(sqlite).list(request.nextUrl.searchParams.get("projectId"), request.nextUrl.searchParams.get("sceneId")));
  } catch (error) { return jsonError(error); }
}
export async function POST(request: NextRequest) {
  try {
    verifyLocalMutationRequest(request);
    const input = await readBoundedJsonObject(request, 8192);
    const { sqlite } = await getRuntimeDatabase();
    return jsonSuccess(createClipboardService(sqlite).prepare(input), 201);
  } catch (error) { return jsonError(error); }
}
