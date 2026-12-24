import type { NextRequest } from "next/server";
import { getRuntimeDatabase } from "../../../../db/runtime.ts";
import { jsonError, jsonSuccess, readBoundedJsonObject, verifyLocalAuthorReadRequest, verifyLocalMutationRequest } from "../../../../security/local-request.ts";
import { createContinuityService } from "../../../../services/continuity-service.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    verifyLocalAuthorReadRequest(request);
    const query = request.nextUrl.searchParams;
    const { sqlite } = await getRuntimeDatabase();
    return jsonSuccess(createContinuityService(sqlite).inspect(
      query.get("projectId"), Number(query.get("offset") ?? 0), Number(query.get("diagnosticOffset") ?? 0),
    ));
  } catch (error) { return jsonError(error); }
}

export async function POST(request: NextRequest) {
  try {
    verifyLocalMutationRequest(request);
    const body = await readBoundedJsonObject(request, 4096);
    const { sqlite } = await getRuntimeDatabase();
    return jsonSuccess(createContinuityService(sqlite).acknowledge(body));
  } catch (error) { return jsonError(error); }
}
