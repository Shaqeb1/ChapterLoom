import { AppServiceError } from "../domain/errors.ts";
import { loopbackRequest } from "./loopback-http.ts";
import { cancellationError, providerError, readLimitedBody, type ProseProvider } from "./provider.ts";

type JsonObject = Record<string, unknown>;

function object(value: unknown): JsonObject {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw providerError("INVALID_OUTPUT");
  return value as JsonObject;
}

function remote(model: JsonObject) {
  return Boolean(model.remote_host || model.remote_model);
}

export function createOllamaProvider(configuredOrigin: string): ProseProvider {
  // A literal loopback address keeps DNS and redirects out of the transport.
  if (!/^http:\/\/127\.0\.0\.1(?::\d{1,5})?\/?$/.test(configuredOrigin)) throw providerError("CAPABILITY_UNSUPPORTED");
  let origin: string;
  try { origin = new URL(configuredOrigin).origin; } catch { throw providerError("CAPABILITY_UNSUPPORTED"); }

  async function request(path: string, signal: AbortSignal, body?: object): Promise<JsonObject> {
    try {
      const response = await loopbackRequest(origin + path, signal, body ? JSON.stringify(body) : undefined);
      if (!response.ok) {
        await response.body?.cancel();
        if (response.status === 404 && path !== "/api/tags" && path !== "/api/version") throw providerError("MODEL_UNAVAILABLE");
        if (response.status === 401 || response.status === 403) throw providerError("AUTH_REQUIRED");
        throw providerError(path === "/api/chat" ? "PROVIDER_FAILED" : "PROVIDER_UNAVAILABLE");
      }
      const text = await readLimitedBody(response, 2 * 1024 * 1024);
      try { return object(JSON.parse(text)); } catch { throw providerError("INVALID_OUTPUT"); }
    } catch (error) {
      if (signal.aborted) throw cancellationError(signal);
      if (error instanceof AppServiceError) throw error;
      throw providerError("PROVIDER_UNAVAILABLE");
    }
  }

  async function listModels(signal: AbortSignal) {
    const result = await request("/api/tags", signal);
    if (!Array.isArray(result.models)) throw providerError("INVALID_OUTPUT");
    return result.models.map(object).flatMap((entry) => {
      const id = entry.model ?? entry.name;
      if (typeof id !== "string" || !/^[\w./:-]{1,200}$/.test(id)) return [];
      // Remote references and zero-size metadata-only entries are ineligible.
      if (remote(entry) || /(?:^|[:-])cloud(?:$|[:-])/i.test(id) || typeof entry.size !== "number" || entry.size <= 0) return [];
      return [id];
    });
  }

  async function inspect(id: string, signal: AbortSignal) {
    const model = await request("/api/show", signal, { model: id });
    if (remote(model) || !Array.isArray(model.capabilities) || !model.capabilities.includes("completion")) {
      throw providerError("CAPABILITY_UNSUPPORTED");
    }
    const info = object(model.model_info ?? {});
    const context = typeof info["general.architecture"] === "string" ? info[`${info["general.architecture"]}.context_length`] : null;
    return { id, maxContextTokens: typeof context === "number" && Number.isSafeInteger(context) && context > 0 ? context : null };
  }

  return {
    async capabilities(signal) {
      const [version, models] = await Promise.all([request("/api/version", signal), listModels(signal)]);
      if (typeof version.version !== "string" || !/^\d+\.\d+\.\d+[\w.+-]{0,64}$/.test(version.version)) throw providerError("INVALID_OUTPUT");
      return { providerId: "ollama", processing: "local", version: version.version, models: models.map(id => ({ id, maxContextTokens: null })) };
    },
    async prepare(id, signal) {
      if (!(await listModels(signal)).includes(id)) throw providerError("MODEL_UNAVAILABLE");
      const model = await inspect(id, signal);
      return async (input, generationSignal) => {
        if (model.maxContextTokens !== null && input.capacity > model.maxContextTokens) {
          throw new AppServiceError({ code: "CONTEXT_BUDGET_EXCEEDED", status: 422, message: `Set the context limit to ${model.maxContextTokens} tokens or fewer for this model.` });
        }
        const result = await request("/api/chat", generationSignal, {
          model: id, messages: input.messages, stream: false,
          options: { num_ctx: input.capacity, num_predict: input.outputReserve },
        });
        const message = object(result.message);
        if (result.done !== true || message.role !== "assistant" || typeof message.content !== "string" ||
            (Array.isArray(message.tool_calls) && message.tool_calls.length > 0)) throw providerError("INVALID_OUTPUT");
        return message.content;
      };
    },
  };
}
