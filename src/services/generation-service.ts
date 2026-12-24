import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import { generationTimeout, resolveProvider } from "../ai/config.ts";
import { cancellationError, providerError } from "../ai/provider.ts";
import { runImmediateTransaction } from "../db/connection.ts";
import { AppServiceError, badRequest, notFound, stateConflict } from "../domain/errors.ts";
import { assertValidOpaqueId } from "../domain/ids.ts";
import { createManuscriptRepository } from "../repositories/manuscript-repository.ts";
import { createClipboardService, validateProseSuggestion } from "./clipboard-service.ts";
import { createContextCompilerService } from "./context-compiler-service.ts";

const key = Symbol.for("novel-studio.generation");
const global = globalThis as Record<symbol, WeakMap<Database.Database, Map<string, AbortController>> | undefined>;
const activeByDatabase = global[key] ??= new WeakMap();

export function cancelActiveGenerations(sqlite: Database.Database): void {
  sqlite.prepare(`UPDATE ai_runs SET status = 'cancelled', error_code = 'CANCELLED'
    WHERE status = 'running' AND provider_id IN ('ollama', 'codex-cli', 'openai-compatible')`).run();
  for (const controller of activeByDatabase.get(sqlite)?.values() ?? []) controller.abort();
}

export function createGenerationService(sqlite: Database.Database, provider = resolveProvider, timeout = generationTimeout) {
  const compiler = createContextCompilerService(sqlite);
  const manuscript = createManuscriptRepository(sqlite);
  const suggestions = createClipboardService(sqlite);
  let active = activeByDatabase.get(sqlite);
  if (!active) { active = new Map(); activeByDatabase.set(sqlite, active); }
  const running = active;
  function cancelInterruptedRuns() {
    sqlite.prepare(`UPDATE ai_runs SET status = 'cancelled', error_code = 'CANCELLED'
      WHERE status = 'running' AND provider_id IN ('ollama', 'codex-cli', 'openai-compatible') AND id NOT IN (SELECT value FROM json_each(?))`)
      .run(JSON.stringify([...running.keys()]));
  }

  return {
    list(projectId: unknown, sceneId: unknown) {
      return suggestions.list(projectId, sceneId, true).map(run => (
        run.status === "running" && !running.has(run.id) ? { ...run, status: "cancelled", errorCode: "CANCELLED" } : run
      ));
    },
    start(contextId: unknown) {
      const record = compiler.getCurrentBundleRecord(contextId);
      const providerId = record.providerId;
      if (providerId !== "ollama" && providerId !== "codex-cli" && providerId !== "openai-compatible") {
        throw badRequest("Compile a request for the selected generation provider.");
      }
      if (record.task === "extract") throw badRequest("Use the extraction job workflow for structured proposals.");
      if (!record.modelId || record.bundle.budget.outputReserve < 1) throw badRequest("Choose a model and a positive output reserve.");
      if (running.size >= 4) throw stateConflict("Wait for an active generation or cancel it first.");
      const adapter = provider(providerId);
      const controller = new AbortController();
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(timeout())]);
      const id = `air_${randomUUID()}`;
      runImmediateTransaction(sqlite, () => {
        cancelInterruptedRuns();
        sqlite.prepare(`INSERT INTO ai_runs (id, project_id, scene_id, source_revision_id, context_epoch, mode, task,
          provider_id, model_id, status, context_fingerprint) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'running', ?)`)
          .run(id, record.projectId, record.sceneId, record.revisionId, record.epoch, record.bundle.mode, record.task,
            providerId, record.modelId, record.bundle.fingerprint);
      });
      running.set(id, controller);

      function finish(status: string, response: string | null, errorCode: string | null) {
        if (controller.signal.aborted || !sqlite.open) return;
        runImmediateTransaction(sqlite, () => {
          if (status === "completed") {
            const project = manuscript.getActiveProject(record.projectId);
            const scene = manuscript.getActiveScene(record.sceneId);
            if (project?.contextEpoch !== record.epoch || scene?.currentRevisionId !== record.revisionId) {
              status = "stale";
              errorCode = "CONTEXT_STALE";
            }
          }
          sqlite.prepare("UPDATE ai_runs SET status = ?, response_text = ?, error_code = ? WHERE id = ? AND status = 'running'")
            .run(status, response, errorCode, id);
        });
      }

      async function execute() {
        try {
          const generate = await adapter.prepare(record.modelId, signal);
          if (signal.aborted) throw cancellationError(signal);
          if (!sqlite.open) return;
          const fresh = compiler.getCurrentBundleRecord(contextId);
          const result = await generate({
            model: fresh.modelId, messages: fresh.bundle.messages,
            capacity: fresh.bundle.budget.capacity, outputReserve: fresh.bundle.budget.outputReserve,
          }, signal);
          if (signal.aborted) throw cancellationError(signal);
          try { validateProseSuggestion(result); } catch { throw providerError("INVALID_OUTPUT"); }
          finish("completed", result, null);
        } catch (error) {
          const code = error instanceof AppServiceError ? error.code : "PROVIDER_FAILED";
          finish(code === "CANCELLED" ? "cancelled" : code === "CONTEXT_STALE" ? "stale" : "failed", null, code);
        } finally { running.delete(id); }
      }
      void execute().catch(() => console.error("[novel-studio] Unable to save generation status."));
      return { requestId: id };
    },
    cancel(requestId: unknown) {
      const id = assertValidOpaqueId(requestId, "requestId");
      const changed = sqlite.prepare(`UPDATE ai_runs SET status = 'cancelled', error_code = 'CANCELLED'
        WHERE id = ? AND status = 'running' AND provider_id IN ('ollama', 'codex-cli', 'openai-compatible')`).run(id);
      if (!changed.changes) throw notFound("Active generation was not found.");
      running.get(id)?.abort();
      return { requestId: id, status: "cancelled" };
    },
  };
}
