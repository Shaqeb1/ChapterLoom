import { type NextRequest } from "next/server";
import { badRequest } from "../../../../../domain/errors.ts";
import { resolveDataDirectory } from "../../../../../db/runtime.ts";
import {
  jsonError,
  jsonSuccess,
  readBoundedJsonObject,
  verifyLocalMutationRequest,
} from "../../../../../security/local-request.ts";
import { commitStagedRestore } from "../../../../../services/recovery-service.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  try {
    verifyLocalMutationRequest(request);
    const body = await readBoundedJsonObject(request);
    for (const key of Object.keys(body)) {
      if (key !== "validationId" && key !== "archiveSha256" && key !== "confirm") {
        throw badRequest(`Unsupported property "${key}" in restore commit request.`);
      }
    }
    const result = await commitStagedRestore(resolveDataDirectory(), {
      validationId: body.validationId,
      archiveSha256: body.archiveSha256,
      confirm: body.confirm,
    });
    return jsonSuccess(result, 200);
  } catch (error) {
    return jsonError(error);
  }
}
