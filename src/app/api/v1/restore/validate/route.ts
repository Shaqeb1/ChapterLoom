import { type NextRequest } from "next/server";
import { resolveDataDirectory } from "../../../../../db/runtime.ts";
import {
  jsonError,
  jsonSuccess,
  readBoundedArchiveBuffer,
  verifyLocalMutationRequest,
} from "../../../../../security/local-request.ts";
import {
  MAX_BACKUP_ARCHIVE_BYTES,
  validateRestoreArchive,
} from "../../../../../services/recovery-service.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  try {
    verifyLocalMutationRequest(request);
    const archiveBuffer = await readBoundedArchiveBuffer(request, MAX_BACKUP_ARCHIVE_BYTES);
    const result = validateRestoreArchive(resolveDataDirectory(), archiveBuffer);
    return jsonSuccess(result, 200);
  } catch (error) {
    return jsonError(error);
  }
}
