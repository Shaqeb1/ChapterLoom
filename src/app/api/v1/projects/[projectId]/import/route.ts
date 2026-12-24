import { type NextRequest } from "next/server";
import { badRequest } from "../../../../../../domain/errors.ts";
import { getRuntimeDatabase } from "../../../../../../db/runtime.ts";
import {
  jsonError,
  jsonSuccess,
  readBoundedJsonObject,
  verifyLocalMutationRequest,
} from "../../../../../../security/local-request.ts";
import { createImportService } from "../../../../../../services/import-service.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ projectId: string }> },
) {
  try {
    verifyLocalMutationRequest(request);
    const { projectId } = await context.params;
    const body = await readBoundedJsonObject(request, 25 * 1024 * 1024);
    const conn = await getRuntimeDatabase();
    const importer = createImportService(conn.sqlite);

    if (body.action === "preview") {
      return jsonSuccess(
        importer.preview(projectId, {
          filename: body.filename,
          contentBase64: body.contentBase64,
          headingMode: body.headingMode,
        }),
      );
    }
    if (body.action === "commit") {
      return jsonSuccess(
        importer.commit(projectId, {
          filename: body.filename,
          contentBase64: body.contentBase64,
          headingMode: body.headingMode,
          bookTitle: body.bookTitle,
        }),
        201,
      );
    }
    throw badRequest('action must be "preview" or "commit".');
  } catch (error) {
    return jsonError(error);
  }
}
