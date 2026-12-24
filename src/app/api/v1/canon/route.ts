import { type NextRequest } from "next/server";
import { getRuntimeDatabase } from "../../../../db/runtime.ts";
import { jsonError, jsonSuccess, verifyLocalAuthorReadRequest } from "../../../../security/local-request.ts";
import { readCanonCatalog } from "../../../../services/canon-catalog-service.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    verifyLocalAuthorReadRequest(request);
    const { sqlite } = await getRuntimeDatabase();
    return jsonSuccess(readCanonCatalog(sqlite, request.nextUrl.searchParams.get("projectId")));
  } catch (error) {
    return jsonError(error);
  }
}
