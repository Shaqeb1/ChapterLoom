import { type NextRequest } from "next/server";
import { getRuntimeDatabase } from "../../../../../../db/runtime.ts";
import {
  jsonError,
  jsonSuccess,
  readBoundedJsonObject,
  verifyLocalAuthorReadRequest,
  verifyLocalMutationRequest,
} from "../../../../../../security/local-request.ts";
import { createPromptTemplateService } from "../../../../../../services/prompt-template-service.ts";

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
    return jsonSuccess(createPromptTemplateService(conn.sqlite).list(projectId));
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
    const body = await readBoundedJsonObject(request, 32_768);
    const conn = await getRuntimeDatabase();
    return jsonSuccess(
      createPromptTemplateService(conn.sqlite).create({
        projectId,
        name: body.name,
        defaultMode: body.defaultMode,
        targetOutput: body.targetOutput,
        systemPrompt: body.systemPrompt,
        userTemplate: body.userTemplate,
      }),
      201,
    );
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
    const body = await readBoundedJsonObject(request, 32_768);
    const conn = await getRuntimeDatabase();
    return jsonSuccess(
      createPromptTemplateService(conn.sqlite).update({
        projectId,
        templateId: body.templateId,
        name: body.name,
        defaultMode: body.defaultMode,
        targetOutput: body.targetOutput,
        systemPrompt: body.systemPrompt,
        userTemplate: body.userTemplate,
      }),
    );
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
    return jsonSuccess(createPromptTemplateService(conn.sqlite).remove(projectId, body.templateId));
  } catch (error) {
    return jsonError(error);
  }
}
