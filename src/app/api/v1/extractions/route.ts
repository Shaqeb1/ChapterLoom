import type { NextRequest } from "next/server";
import { getRuntimeDatabase } from "../../../../db/runtime.ts";
import { jsonError, jsonSuccess, readBoundedJsonObject, verifyLocalAuthorReadRequest, verifyLocalMutationRequest } from "../../../../security/local-request.ts";
import { createExtractionService } from "../../../../services/extraction-service.ts";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(request: NextRequest) {
  try { verifyLocalAuthorReadRequest(request); const { sqlite } = await getRuntimeDatabase(); const limit = request.nextUrl.searchParams.get("limit"), offset = request.nextUrl.searchParams.get("offset"); return jsonSuccess(createExtractionService(sqlite).list(request.nextUrl.searchParams.get("projectId"), request.nextUrl.searchParams.get("sceneId"), { ...(limit !== null && { limit: Number(limit) }), ...(offset !== null && { offset: Number(offset) }) })); }
  catch (error) { return jsonError(error); }
}
export async function POST(request: NextRequest) {
  try {
    verifyLocalMutationRequest(request);
    const body = await readBoundedJsonObject(request, 64 * 1024);
    const { sqlite } = await getRuntimeDatabase();
    const extractions = createExtractionService(sqlite);
    if (body.action === "scan") {
      const scanned = await extractions.scanScene({
        projectId: body.projectId,
        sceneId: body.sceneId,
        providerId: body.providerId,
        modelId: body.modelId,
        mode: body.mode,
        povEntityId: body.povEntityId,
      });
      return jsonSuccess(scanned, 201);
    }
    return jsonSuccess(extractions.create(body), 201);
  }
  catch (error) { return jsonError(error); }
}
