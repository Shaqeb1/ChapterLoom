import { type NextRequest } from "next/server";
import { getRuntimeDatabase } from "../../../../../../db/runtime.ts";
import {
  jsonError,
  jsonSuccess,
  readBoundedJsonObject,
  verifyLocalAuthorReadRequest,
  verifyLocalMutationRequest,
} from "../../../../../../security/local-request.ts";
import { createInsightsService } from "../../../../../../services/insights-service.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ projectId: string }> },
) {
  try {
    verifyLocalAuthorReadRequest(request);
    const { projectId } = await context.params;
    const conn = await getRuntimeDatabase();
    return jsonSuccess(createInsightsService(conn.sqlite).listSnippets(projectId));
  } catch (error) {
    return jsonError(error);
  }
}

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ projectId: string }> },
) {
  try {
    verifyLocalMutationRequest(request);
    const { projectId } = await context.params;
    const body = await readBoundedJsonObject(request, 327_680);
    const conn = await getRuntimeDatabase();
    const snippet = createInsightsService(conn.sqlite).createSnippet({
      projectId,
      title: body.title,
      contentMd: body.contentMd,
      tags: body.tags,
      category: body.category, source: body.source, pinned: body.pinned,
    });
    return jsonSuccess(snippet, 201);
  } catch (error) {
    return jsonError(error);
  }
}

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ projectId: string }> },
) {
  try {
    verifyLocalMutationRequest(request);
    const { projectId } = await context.params;
    const body = await readBoundedJsonObject(request, 327_680);
    const conn = await getRuntimeDatabase();
    const snippet = createInsightsService(conn.sqlite).updateSnippet({
      projectId,
      snippetId: body.snippetId,
      expectedUpdatedAt: body.expectedUpdatedAt,
      title: body.title,
      contentMd: body.contentMd,
      tags: body.tags,
      category: body.category, source: body.source, pinned: body.pinned,
    });
    return jsonSuccess(snippet);
  } catch (error) {
    return jsonError(error);
  }
}

export async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ projectId: string }> },
) {
  try {
    verifyLocalMutationRequest(request);
    const { projectId } = await context.params;
    const body = await readBoundedJsonObject(request, 8192);
    const conn = await getRuntimeDatabase();
    return jsonSuccess(createInsightsService(conn.sqlite).deleteSnippet(projectId, body.snippetId, body.expectedUpdatedAt));
  } catch (error) {
    return jsonError(error);
  }
}
