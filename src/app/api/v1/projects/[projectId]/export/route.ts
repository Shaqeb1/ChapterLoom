import { NextResponse, type NextRequest } from "next/server";
import { badRequest } from "../../../../../../domain/errors.ts";
import { getRuntimeDatabase } from "../../../../../../db/runtime.ts";
import {
  jsonError,
  verifyLocalReadRequest, jsonSuccess, readBoundedJsonObject, verifyLocalMutationRequest,
} from "../../../../../../security/local-request.ts";
import { createExportService } from "../../../../../../services/export-service.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ projectId: string }> },
) {
  try {
    verifyLocalReadRequest(request);
    const { projectId } = await context.params;
    const format = request.nextUrl.searchParams.get("format");
    if (format !== "markdown" && format !== "json" && format !== "docx" && format !== "epub") {
      throw badRequest('Query parameter "format" must be "markdown", "json", "docx", or "epub".', { format });
    }
    const includeNotesParam = request.nextUrl.searchParams.get("includeNotes");
    const includeAuthorNotes = includeNotesParam === "1" || includeNotesParam === "true";

    const conn = await getRuntimeDatabase();
    const service = createExportService(conn.sqlite);

    if (format === "markdown") {
      const exported = service.exportProjectMarkdown(projectId, { includeAuthorNotes });
      return new NextResponse(exported.markdown, {
        status: 200,
        headers: {
          "Content-Type": exported.contentType,
          "Content-Disposition": `attachment; filename="${exported.filename}"`,
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
        },
      });
    }

    if (format === "docx") {
      const exported = service.exportProjectDocx(projectId);
      return new NextResponse(new Uint8Array(exported.buffer), {
        status: 200,
        headers: {
          "Content-Type": exported.contentType,
          "Content-Disposition": `attachment; filename="${exported.filename}"`,
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
        },
      });
    }

    if (format === "epub") {
      const exported = service.exportProjectEpub(projectId);
      return new NextResponse(new Uint8Array(exported.buffer), {
        status: 200,
        headers: {
          "Content-Type": exported.contentType,
          "Content-Disposition": `attachment; filename="${exported.filename}"`,
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
        },
      });
    }

    const exported = service.exportProjectPortableJson(projectId);
    const jsonBody = `${JSON.stringify(exported.payload, null, 2)}\n`;
    return new NextResponse(jsonBody, {
      status: 200,
      headers: {
        "Content-Type": exported.contentType,
        "Content-Disposition": `attachment; filename="${exported.filename}"`,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    return jsonError(error);
  }
}

export async function POST(request: NextRequest, context: { params: Promise<{ projectId: string }> }) {
  try {
    verifyLocalMutationRequest(request);
    const {projectId} = await context.params;
    const body = await readBoundedJsonObject(request, 8192);
    const {sqlite} = await getRuntimeDatabase();
    const service = createExportService(sqlite);
    if (body.format === "preview") return jsonSuccess(service.publicationProof(projectId));
    if ((body.format !== "docx" && body.format !== "epub") || typeof body.version !== "string" ||
        !body.options || typeof body.options !== "object" || Array.isArray(body.options))
      throw badRequest("Choose a format and refresh the preview.");
    const file = body.format === "docx" ? service.exportProjectDocx(projectId,body.options,body.version)
      : service.exportProjectEpub(projectId,body.options,body.version);
    return new NextResponse(new Uint8Array(file.buffer), {headers:{
      "Content-Type":file.contentType, "Content-Disposition":'attachment; filename="'+file.filename+'"',
      "Cache-Control":"no-store", "X-Content-Type":"nosniff",
    }});
  } catch (error) { return jsonError(error); }
}
