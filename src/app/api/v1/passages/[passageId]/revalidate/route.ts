import type { NextRequest } from "next/server";
import { getRuntimeDatabase } from "../../../../../../db/runtime.ts";
import { jsonError, jsonSuccess, readBoundedJsonObject, verifyLocalMutationRequest } from "../../../../../../security/local-request.ts";
import { createPassageService } from "../../../../../../services/passage-service.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest, { params }: { params: Promise<{ passageId: string }> }) {
  try {
    verifyLocalMutationRequest(request);
    const input = await readBoundedJsonObject(request, 128 * 1024);
    const { passageId } = await params;
    const { sqlite } = await getRuntimeDatabase();
    return jsonSuccess(createPassageService(sqlite).revalidate(passageId, input));
  } catch (error) { return jsonError(error); }
}
