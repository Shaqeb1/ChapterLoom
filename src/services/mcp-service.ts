import type Database from "better-sqlite3";
import Ajv from "ajv";
import { mcpTools } from "../ai/mcp-tools.ts";
import { badRequest, forbidden, notFound } from "../domain/errors.ts";
import { safeContextId } from "../domain/ids.ts";
import { passageCanonEligibility, projectSceneState } from "../domain/scene-state.ts";
import { createContextCompilerService } from "./context-compiler-service.ts";
import { createExtractionService } from "./extraction-service.ts";
import { createManuscriptService } from "./manuscript-service.ts";
import { createPassageService } from "./passage-service.ts";
import { createSceneStateService } from "./scene-state-service.ts";

const ajv = new Ajv();
const argumentsByTool = new Map(mcpTools.map(tool => [tool.name, ajv.compile(tool.inputSchema)]));

type Scope = { projectId: string; readerSafe: boolean; submit: boolean };

export function callMcpTool(sqlite: Database.Database, scope: Scope, name: unknown, args: unknown) {
  if (typeof name !== "string" || !argumentsByTool.has(name)) throw notFound("MCP tool is unavailable.");
  if (!argumentsByTool.get(name)!(args)) throw badRequest("Invalid MCP tool arguments.");
  const input = args as Record<string, unknown>;
  if (input.projectId !== scope.projectId) throw forbidden("Project is outside the MCP grant.");
  if (input.mode === "reader_safe" && !scope.readerSafe) throw forbidden("Reader-safe mode is outside the MCP grant.");
  if (input.mode === "strict_pov" && !input.povEntityId) throw badRequest("Supply a viewpoint character for strict POV.");
  const projectId = scope.projectId;
  if (name === "list_scenes") {
    const tree = createManuscriptService(sqlite).getProjectTree(projectId);
    const books = tree.books.filter(book => !input.bookId || book.id === input.bookId);
    if (input.bookId && !books.length) throw notFound("Book is unavailable.");
    const after = typeof input.afterOrder === "number" ? input.afterOrder : 0;
    const rows = books.flatMap(book => book.chapters.flatMap(chapter => chapter.scenes.map(scene => ({
      id: scene.id, bookId: book.id, order: scene.seriesOrder!, label: `Scene ${scene.seriesOrder}`,
    })))).filter(scene => scene.order > after);
    const scenes = rows.slice(0, 100);
    return { contextEpoch: tree.contextEpoch, scenes, nextAfterOrder: rows.length > 100 ? scenes[99].order : null };
  }
  if (name === "get_scene_context") {
    const { messages, safeTrace, contextEpoch, sourceRevisionId } = createContextCompilerService(sqlite).compileSceneContext(input);
    return { messages, safeTrace, contextEpoch, sourceRevisionId };
  }
  if (name === "get_character_state_at_scene") {
    const { entityId, ...request } = input;
    const reference = safeContextId(projectId, entityId as string, "entity");
    return createSceneStateService(sqlite).withSnapshot({ ...request, sceneId: input.sceneId }, (snapshot) => {
      const projected = projectSceneState(snapshot);
      const { eligibleVersionIds } = passageCanonEligibility(snapshot);
      const ids = new Set([...eligibleVersionIds].map(id => safeContextId(projectId, id, "cv")));
      const facts = projected.facts.filter(fact => (fact.kind === "state" || fact.kind === "relationship") &&
        ids.has(fact.sourceVersionId) && (fact.subjectRef === reference || fact.subjectRef === entityId));
      return { facts: facts.slice(0, 100) };
    });
  }
  if (name === "search_prior_scenes") return createPassageService(sqlite).retrieve({ ...input, limit: 10 });
  if (!scope.submit) throw forbidden("Proposal submission is outside the MCP grant.");
  return createExtractionService(sqlite).importResult(input.runId, { output: input.output }, {
    projectId, idempotencyKey: input.idempotencyKey,
  });
}
