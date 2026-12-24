import { type NextRequest } from "next/server";
import { getRuntimeDatabase } from "../../../../../../db/runtime.ts";
import { badRequest } from "../../../../../../domain/errors.ts";
import {
  jsonError,
  jsonSuccess,
  readBoundedJsonObject,
  verifyLocalAuthorReadRequest,
  verifyLocalMutationRequest,
} from "../../../../../../security/local-request.ts";
import { createManuscriptService } from "../../../../../../services/manuscript-service.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ALLOWED_POST_KEYS = new Set(["projectId", "summary", "status", "worldTimePointId"]);
const ALLOWED_PATCH_KEYS = new Set(["projectId", "beatId", "summary", "status", "worldTimePointId", "reorderIds"]);

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ sceneId: string }> },
) {
  try {
    verifyLocalAuthorReadRequest(request);
    const { sceneId } = await context.params;
    const projectId = request.nextUrl.searchParams.get("projectId") ?? undefined;
    const conn = await getRuntimeDatabase();
    const service = createManuscriptService(conn.sqlite);
    return jsonSuccess({ beats: service.listSceneBeats({ sceneId, projectId }) }, 200);
  } catch (error) {
    return jsonError(error);
  }
}

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ sceneId: string }> },
) {
  try {
    verifyLocalMutationRequest(request);
    const { sceneId } = await context.params;
    const body = await readBoundedJsonObject(request);
    for (const key of Object.keys(body)) {
      if (!ALLOWED_POST_KEYS.has(key)) {
        throw badRequest(`Unsupported field "${key}" in create beat request.`);
      }
    }
    const conn = await getRuntimeDatabase();
    const service = createManuscriptService(conn.sqlite);
    const result = service.createSceneBeat({
      sceneId,
      projectId: body.projectId,
      summary: body.summary,
      status: body.status,
      worldTimePointId: body.worldTimePointId,
    });
    return jsonSuccess(result, 201);
  } catch (error) {
    return jsonError(error);
  }
}

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ sceneId: string }> },
) {
  try {
    verifyLocalMutationRequest(request);
    const { sceneId } = await context.params;
    const body = await readBoundedJsonObject(request);
    for (const key of Object.keys(body)) {
      if (!ALLOWED_PATCH_KEYS.has(key)) {
        throw badRequest(`Unsupported field "${key}" in beat update request.`);
      }
    }
    const conn = await getRuntimeDatabase();
    const service = createManuscriptService(conn.sqlite);
    if (body.reorderIds !== undefined) {
      return jsonSuccess(
        service.reorderSceneBeats({
          sceneId,
          projectId: body.projectId,
          beatIds: body.reorderIds,
        }),
        200,
      );
    }
    return jsonSuccess(
      service.updateSceneBeat({
        sceneId,
        beatId: body.beatId,
        projectId: body.projectId,
        summary: body.summary,
        status: body.status,
        worldTimePointId: body.worldTimePointId,
      }),
      200,
    );
  } catch (error) {
    return jsonError(error);
  }
}

export async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ sceneId: string }> },
) {
  try {
    verifyLocalMutationRequest(request);
    const { sceneId } = await context.params;
    const beatId = request.nextUrl.searchParams.get("beatId");
    const projectId = request.nextUrl.searchParams.get("projectId") ?? undefined;
    if (!beatId) {
      throw badRequest("Query parameter beatId is required.");
    }
    const conn = await getRuntimeDatabase();
    const service = createManuscriptService(conn.sqlite);
    return jsonSuccess(service.deleteSceneBeat({ beatId, sceneId, projectId }), 200);
  } catch (error) {
    return jsonError(error);
  }
}
