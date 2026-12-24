import type { Tool } from "@modelcontextprotocol/sdk/types.js";

const id = { type: "string", minLength: 1, maxLength: 200 };
const boundary = {
  projectId: id, sceneId: id, boundary: { enum: ["entry", "exit"] },
  mode: { enum: ["strict_pov", "reader_safe"] }, povEntityId: id,
};
const boundaryRequired = ["projectId", "sceneId", "boundary", "mode"];
const epoch = { type: "integer", minimum: 0, maximum: Number.MAX_SAFE_INTEGER };

function schema(properties: Record<string, object>, required: string[]): Tool["inputSchema"] {
  return { type: "object", additionalProperties: false, properties, required };
}

export const mcpTools: Tool[] = [
  {
    name: "list_scenes", description: "List active scene IDs and generic labels in reader order.",
    inputSchema: schema({ projectId: id, bookId: id, afterOrder: epoch }, ["projectId"]),
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: "get_scene_context", description: "Compile eligible context for a specified scene, boundary and POV.",
    inputSchema: schema({
      ...boundary,
      task: { enum: ["draft", "revise", "brainstorm"] },
      userInstruction: { type: "string", minLength: 1, maxLength: 4000 },
      expectedContextEpoch: epoch,
    }, [...boundaryRequired, "task", "userInstruction", "expectedContextEpoch"]),
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: "get_character_state_at_scene", description: "Return a character's eligible state and relationships at the selected boundary.",
    inputSchema: schema({ ...boundary, entityId: id }, [...boundaryRequired, "entityId"]),
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: "search_prior_scenes", description: "Search eligible approved passages through the selected scene boundary.",
    inputSchema: schema({
      ...boundary, query: { type: "string", minLength: 1, maxLength: 500 }, expectedContextEpoch: epoch,
    }, [...boundaryRequired, "query", "expectedContextEpoch"]),
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: "submit_canon_proposals",
    description: "Submit a schema v1 extraction result to an author-prepared run. Proposals require author review.",
    inputSchema: schema({ projectId: id, runId: id, idempotencyKey: id, output: { type: "object" } },
      ["projectId", "runId", "idempotencyKey", "output"]),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
];
