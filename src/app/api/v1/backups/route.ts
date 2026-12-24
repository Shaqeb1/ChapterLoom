import { type NextRequest } from "next/server";
import { badRequest } from "../../../../domain/errors.ts";
import { getLastRecoveryNotice, getRuntimeDatabase, resolveDataDirectory } from "../../../../db/runtime.ts";
import {
  jsonError,
  jsonSuccess,
  readOptionalBoundedJsonObject,
  verifyLocalMutationRequest,
  verifyLocalReadRequest,
} from "../../../../security/local-request.ts";
import { createBackupArchive, listBackups } from "../../../../services/recovery-service.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    verifyLocalReadRequest(request);
    const conn = await getRuntimeDatabase();
    const list = listBackups(conn.dataDirectory);
    return jsonSuccess(
      {
        ...list,
        recoveryNotice: getLastRecoveryNotice(conn.dataDirectory),
      },
      200,
    );
  } catch (error) {
    return jsonError(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    verifyLocalMutationRequest(request);
    const body = await readOptionalBoundedJsonObject(request);
    for (const key of Object.keys(body)) {
      if (key !== "label") {
        throw badRequest(`Unsupported property "${key}" in backup request.`);
      }
    }
    if (body.label !== undefined && typeof body.label !== "string") {
      throw badRequest("label must be a string.");
    }
    const result = await createBackupArchive(resolveDataDirectory(), {
      kind: "manual",
      label: typeof body.label === "string" ? body.label : undefined,
    });
    return jsonSuccess(result, 201);
  } catch (error) {
    return jsonError(error);
  }
}
