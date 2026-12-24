import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import { getSchema } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { EditorState } from "@tiptap/pm/state";
import { runImmediateTransaction } from "../db/connection.ts";
import { badRequest, contextStale, notFound, stateConflict } from "../domain/errors.ts";
import { assertValidOpaqueId } from "../domain/ids.ts";
import {
  buildProseReplacementSlice,
  extractSelectionDiffText,
  resolveAcceptedDiffText,
} from "../domain/prose-diff.ts";
import { AuthorMarkerMarkSchema, SceneBeatNodeSchema } from "../domain/tiptap-extensions.ts";
import { createManuscriptService } from "./manuscript-service.ts";
import { createContextCompilerService } from "./context-compiler-service.ts";

interface Run { id: string; projectId: string; sceneId: string; sourceRevisionId: string; contextEpoch: number; providerId: string; modelId: string; mode: string; task: string; status: string; responseText: string | null; errorCode: string | null; contextFingerprint: string; createdAt: string }
const schema = getSchema([StarterKit.configure({ link: false }), SceneBeatNodeSchema, AuthorMarkerMarkSchema]);
const columns = `id, project_id AS projectId, scene_id AS sceneId, source_revision_id AS sourceRevisionId,
  context_epoch AS contextEpoch, provider_id AS providerId, model_id AS modelId, mode, task, status, response_text AS responseText, error_code AS errorCode,
  context_fingerprint AS contextFingerprint, created_at AS createdAt`;

export function validateProseSuggestion(text: unknown): asserts text is string {
  if (typeof text !== "string" || !text.trim() || text.length > 100000 || text.includes("\0")) throw badRequest("Response must be nonempty text of at most 100000 characters.");
  if (/^\s*```(?:json)?\s*[\[{]/i.test(text)) throw badRequest("Structured output cannot be imported as a prose suggestion.");
  try {
    const parsed: unknown = JSON.parse(text);
    if (parsed !== null && typeof parsed === "object") throw badRequest("Structured output cannot be imported as a prose suggestion.");
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
  }
}

export function createClipboardService(sqlite: Database.Database) {
  const manuscript = createManuscriptService(sqlite);
  const compiler = createContextCompilerService(sqlite);
  const automatedProviders = "provider_id IN ('ollama', 'codex-cli', 'openai-compatible')";
  const clipboardProvider = "provider_id = 'clipboard'";
  function getRun(id: unknown, automated = false): Run {
    const requestId = assertValidOpaqueId(id, "requestId");
    const run = sqlite.prepare<[string], Run>(`SELECT ${columns} FROM ai_runs WHERE id = ? AND ${automated ? automatedProviders : clipboardProvider}`).get(requestId);
    if (!run) throw notFound("Suggestion request was not found.");
    return run;
  }
  function current(run: Run) {
    const scene = manuscript.getScene(run.sceneId, run.projectId);
    if (scene.contextEpoch !== run.contextEpoch || scene.currentRevision.id !== run.sourceRevisionId) throw contextStale(run.contextEpoch, scene.contextEpoch);
    return scene;
  }
  return {
    prepare(input: unknown) {
      if (!input || typeof input !== "object" || Array.isArray(input)) throw badRequest("Expected a contextId.");
      const body = input as Record<string, unknown>;
      if (Object.keys(body).some((key) => key !== "contextId")) throw badRequest("Unsupported request field.");
      return runImmediateTransaction(sqlite, () => {
        const record = compiler.getCurrentBundleRecord(body.contextId);
        const requestId = `air_${randomUUID()}`;
        const requestText = JSON.stringify({ messages: record.bundle.messages, responseFormat: record.task === "extract" ? "extraction-json" : "text" }, null, 2);
        sqlite.prepare(`INSERT INTO ai_runs (id, project_id, scene_id, source_revision_id, context_epoch, mode, task,
          provider_id, model_id, status, context_fingerprint) VALUES (?, ?, ?, ?, ?, ?, ?, 'clipboard', 'manual', 'awaiting_import', ?)`)
          .run(requestId, record.projectId, record.sceneId, record.revisionId, record.epoch, record.bundle.mode, record.task, record.bundle.fingerprint);
        return { requestId, contextId: record.bundle.contextId, projectId: record.projectId, sceneId: record.sceneId,
          sourceRevisionId: record.revisionId, contextEpoch: record.epoch, task: record.task, requestText };
      });
    },
    list(project: unknown, scene: unknown, automated = false) {
      const projectId = assertValidOpaqueId(project, "projectId");
      const sceneId = assertValidOpaqueId(scene, "sceneId");
      manuscript.getScene(sceneId, projectId);
      return sqlite.prepare<[string, string], Run>(`SELECT ${columns} FROM ai_runs WHERE project_id = ? AND scene_id = ?
        AND ${automated ? automatedProviders : clipboardProvider} ORDER BY created_at DESC, id DESC LIMIT 100`).all(projectId, sceneId);
    },
    check(id: unknown) {
      return sqlite.transaction(() => {
        const run = getRun(id);
        if (run.status !== "awaiting_import") throw stateConflict("This request is no longer awaiting a response.");
        current(run);
        return { requestId: run.id, current: true };
      })();
    },
    importResponse(id: unknown, input: unknown) {
      if (!input || typeof input !== "object" || Array.isArray(input)) throw badRequest("Expected a response object.");
      const body = input as Record<string, unknown>;
      if (Object.keys(body).some((key) => key !== "responseText")) throw badRequest("Unsupported response field.");
      const text = body.responseText;
      if (typeof text !== "string" || !text.trim() || text.length > 100000 || text.includes("\0")) throw badRequest("Response must be nonempty text of at most 100000 characters.");
      return runImmediateTransaction(sqlite, () => {
        const run = getRun(id);
        if (run.status !== "awaiting_import") throw stateConflict("This request already has a response or was discarded.");
        if (run.task === "extract") {
          // Extraction imports require the P4 evidence and schema pipeline; never treat JSON as prose.
          try { JSON.parse(text); } catch { throw badRequest("Extraction response is not valid JSON."); }
          throw badRequest("Import extraction responses through the extraction job results endpoint.");
        }
        validateProseSuggestion(text);
        sqlite.prepare("UPDATE ai_runs SET response_text = ?, status = 'completed' WHERE id = ?").run(text, run.id);
        let stale = false;
        try { current(run); } catch { stale = true; }
        return { ...run, status: "completed", responseText: text, stale };
      });
    },
    discard(id: unknown, automated = false) {
      return runImmediateTransaction(sqlite, () => {
        const run = getRun(id, automated);
        if (run.status !== "completed" && run.status !== "awaiting_import" && run.status !== "stale") throw stateConflict("Request has already been closed.");
        sqlite.prepare("UPDATE ai_runs SET status = 'cancelled' WHERE id = ?").run(run.id);
        return { requestId: run.id, status: "cancelled" };
      });
    },
    apply(id: unknown, input: unknown, automated = false) {
      if (!input || typeof input !== "object" || Array.isArray(input)) throw badRequest("Expected an application request.");
      const body = input as Record<string, unknown>;
      if (Object.keys(body).some((key) => !["action", "from", "to", "acceptedHunkIds"].includes(key))) {
        throw badRequest("Unsupported application field.");
      }
      if (body.action !== "insert" && body.action !== "replace") throw badRequest("Choose insert or replace.");
      if (!Number.isSafeInteger(body.from) || !Number.isSafeInteger(body.to)) throw badRequest("A valid editor selection is required.");
      let acceptedHunkIds: string[] | undefined;
      if (body.acceptedHunkIds !== undefined) {
        if (
          !Array.isArray(body.acceptedHunkIds) ||
          body.acceptedHunkIds.some((item) => typeof item !== "string" || !/^hunk_\d+$/.test(item))
        ) {
          throw badRequest("acceptedHunkIds must be an array of diff hunk identifiers.");
        }
        acceptedHunkIds = body.acceptedHunkIds;
        if (acceptedHunkIds.length === 0) {
          throw badRequest("Accept at least one change before applying.");
        }
      }
      const from = body.from as number, to = body.to as number;
      return runImmediateTransaction(sqlite, () => {
        const run = getRun(id, automated);
        if (run.status !== "completed" || run.errorCode === "APPLIED" || !run.responseText || run.task === "extract") {
          throw stateConflict("No prose suggestion is available for this request.");
        }
        const scene = current(run);
        const doc = ProseMirrorNode.fromJSON(schema, scene.currentRevision.document);
        if (from < 1 || to < from || to > doc.content.size) throw badRequest("Selection is outside the saved document.");
        const start = doc.resolve(from), end = doc.resolve(to);
        if (!start.parent.isTextblock || !end.parent.isTextblock) {
          throw badRequest("Place the cursor or select text within prose paragraphs before applying a suggestion.");
        }
        let crossesBeat = false;
        doc.nodesBetween(from, to, (node) => {
          if (node.type.name === "sceneBeat") crossesBeat = true;
        });
        if (crossesBeat) {
          throw badRequest("Selection spans an inline scene beat card; narrow the selection around it.");
        }
        if (body.action === "replace" && from === to) throw badRequest("Select text to replace.");

        const beforeText = body.action === "replace" ? extractSelectionDiffText(doc, from, to) : "";
        const mergedText = resolveAcceptedDiffText(beforeText, run.responseText, acceptedHunkIds);
        if (body.action === "replace" && acceptedHunkIds !== undefined && mergedText === beforeText) {
          throw badRequest("No accepted diff changes remain to apply.");
        }

        const state = EditorState.create({ doc });
        const insideSingleCodeBlock = start.sameParent(end) && start.parent.type.name === "codeBlock";
        const slice = buildProseReplacementSlice(schema, mergedText, insideSingleCodeBlock);
        const resultDoc = state.tr.replace(from, body.action === "replace" ? to : from, slice).doc.toJSON();
        const saved = manuscript.saveSceneDocument(
          {
            projectId: run.projectId,
            sceneId: run.sceneId,
            baseRevisionId: run.sourceRevisionId,
            clientMutationId: `${run.providerId}_${run.id}`,
            document: resultDoc,
          },
          { acceptedAi: true },
        );
        sqlite.prepare("UPDATE ai_runs SET error_code = 'APPLIED' WHERE id = ?").run(run.id);
        const detail = manuscript.getScene(run.sceneId, run.projectId);
        return {
          ...saved,
          document: detail.currentRevision.document,
          proseText: detail.currentRevision.proseText,
          restoredFromRevisionId: run.sourceRevisionId,
          mergedText,
        };
      });
    },
  };
}
