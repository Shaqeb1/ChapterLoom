import { NextResponse, type NextRequest } from "next/server";
import { getRuntimeDatabase } from "../../../../../../db/runtime.ts";
import { jsonError, verifyLocalReadRequest } from "../../../../../../security/local-request.ts";
import { readBackupArchiveFile } from "../../../../../../services/recovery-service.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ backupId: string }> },
) {
  try {
    verifyLocalReadRequest(request);
    const { backupId } = await context.params;
    const conn = await getRuntimeDatabase();
    const { summary, buffer } = readBackupArchiveFile(conn.dataDirectory, backupId);
    return new NextResponse(new Uint8Array(buffer), {
      status: 200,
      headers: {
        "Content-Type": "application/zip",
        "Content-Disposition": `attachment; filename="${summary.filename}"`,
        "Content-Length": String(buffer.length),
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    return jsonError(error);
  }
}
