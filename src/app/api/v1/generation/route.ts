import type { NextRequest } from "next/server";
import { configuredProviders, resolveProvider } from "../../../../ai/config.ts";
import { getRuntimeDatabase } from "../../../../db/runtime.ts";
import { badRequest } from "../../../../domain/errors.ts";
import { jsonError, jsonSuccess, readBoundedJsonObject, verifyLocalAuthorReadRequest, verifyLocalMutationRequest } from "../../../../security/local-request.ts";
import { createClipboardService } from "../../../../services/clipboard-service.ts";
import { createGenerationService } from "../../../../services/generation-service.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    verifyLocalAuthorReadRequest(request);
    const query = request.nextUrl.searchParams;
    if (query.has("providers")) return jsonSuccess(configuredProviders());
    const { sqlite } = await getRuntimeDatabase();
    return jsonSuccess(createGenerationService(sqlite).list(query.get("projectId"), query.get("sceneId")));
  } catch (error) { return jsonError(error); }
}

export async function POST(request: NextRequest) {
  try {
    verifyLocalMutationRequest(request);
    const { action, ...body } = await readBoundedJsonObject(request, 8192);
    if (action === "probe") {
      const id = body.providerId;
      if (Object.keys(body).length !== 1 || (id !== "ollama" && id !== "codex-cli" && id !== "openai-compatible")) {
        throw badRequest("Choose a generation provider.");
      }
      return jsonSuccess(await resolveProvider(id).capabilities(AbortSignal.any([request.signal, AbortSignal.timeout(5000)])));
    }
    const { sqlite } = await getRuntimeDatabase();
    const generation = createGenerationService(sqlite);
    if (action === "start" && Object.keys(body).length === 1) return jsonSuccess(generation.start(body.contextId), 202);
    const { requestId, ...input } = body;
    if (action === "cancel" && !Object.keys(input).length) return jsonSuccess(generation.cancel(requestId));
    const suggestions = createClipboardService(sqlite);
    if (action === "discard" && !Object.keys(input).length) return jsonSuccess(suggestions.discard(requestId, true));
    if (action === "apply") {
      const { edit, acceptedHunkIds, ...selection } = input;
      if ("action" in selection) throw badRequest("Invalid suggestion action.");
      return jsonSuccess(
        suggestions.apply(
          requestId,
          { ...selection, action: edit, ...(acceptedHunkIds !== undefined ? { acceptedHunkIds } : {}) },
          true,
        ),
      );
    }
    throw badRequest("Choose a supported generation action.");
  } catch (error) { return jsonError(error); }
}
