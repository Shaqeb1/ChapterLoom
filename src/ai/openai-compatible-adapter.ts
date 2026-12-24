import { isAppServiceError } from "../domain/errors.ts";
import {
  cancellationError,
  providerError,
  readLimitedBody,
  type ProseProvider,
  type ProseRequest,
  type ProviderCapabilities,
} from "./provider.ts";

const MAX_LIST_BYTES = 1_048_576;
const MAX_COMPLETION_BYTES = 512 * 1024;

export interface OpenAiCompatibleConfig {
  baseUrl: string;
  apiKey?: string;
  defaultModel?: string;
}

function normalizeBaseUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw providerError("PROVIDER_UNAVAILABLE");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw providerError("PROVIDER_UNAVAILABLE");
  }
  return url.toString().replace(/\/+$/, "");
}

function isRemoteHost(baseUrl: string): boolean {
  try {
    const host = new URL(baseUrl).hostname.toLowerCase();
    return host !== "127.0.0.1" && host !== "localhost" && host !== "::1";
  } catch {
    return true;
  }
}

export function createOpenAiCompatibleProvider(config: OpenAiCompatibleConfig): ProseProvider {
  const baseUrl = normalizeBaseUrl(config.baseUrl);
  const apiKey = config.apiKey?.trim() || "";
  const defaultModel = config.defaultModel?.trim() || "";
  const processing: ProviderCapabilities["processing"] = isRemoteHost(baseUrl) ? "remote" : "local";

  function buildHeaders(): Record<string, string> {
    return {
      "Content-Type": "application/json",
      ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
    };
  }

  async function requestJson(path: string, init: RequestInit, limit: number): Promise<unknown> {
    let response: Response;
    try {
      response = await fetch(`${baseUrl}${path}`, { ...init, redirect: "manual" });
    } catch (error) {
      if (init.signal?.aborted) throw cancellationError(init.signal);
      if (error instanceof DOMException && error.name === "AbortError") throw providerError("CANCELLED");
      throw providerError("PROVIDER_UNAVAILABLE");
    }
    if (response.status === 401 || response.status === 403) {
      throw providerError("AUTH_REQUIRED");
    }
    if (response.status === 404) {
      throw providerError("MODEL_UNAVAILABLE");
    }
    if (!response.ok) {
      throw providerError("PROVIDER_FAILED");
    }
    if (!response.body) {
      throw providerError("INVALID_OUTPUT");
    }
    let raw: string;
    try {
      raw = await readLimitedBody({ body: response.body }, limit);
    } catch (error) {
      if (init.signal?.aborted) throw cancellationError(init.signal);
      if (isAppServiceError(error)) throw error;
      if (error instanceof DOMException && error.name === "AbortError") throw providerError("CANCELLED");
      throw providerError("PROVIDER_FAILED");
    }
    try {
      return JSON.parse(raw);
    } catch {
      throw providerError("INVALID_OUTPUT");
    }
  }

  return {
    async capabilities(signal: AbortSignal): Promise<ProviderCapabilities> {
      try {
        const parsed = (await requestJson(
          "/v1/models",
          { method: "GET", headers: buildHeaders(), signal },
          MAX_LIST_BYTES,
        )) as { data?: Array<{ id?: unknown; context_length?: unknown }> };
        const listed = Array.isArray(parsed?.data)
          ? parsed.data
              .filter((m) => typeof m?.id === "string" && m.id.trim().length > 0)
              .map((m) => ({
                id: (m.id as string).trim(),
                maxContextTokens:
                  typeof m.context_length === "number" && Number.isFinite(m.context_length)
                    ? m.context_length
                    : null,
              }))
          : [];
        const models =
          listed.length > 0
            ? listed
            : defaultModel
              ? [{ id: defaultModel, maxContextTokens: null }]
              : [];
        return {
          providerId: "openai-compatible",
          version: "openai-v1",
          processing,
          models,
        };
      } catch (err) {
        if (
          defaultModel &&
          !(
            isAppServiceError(err) &&
            (err.code === "AUTH_REQUIRED" ||
              err.code === "PROVIDER_UNAVAILABLE" ||
              err.code === "TIMED_OUT" ||
              err.code === "CANCELLED" ||
              err.code === "INVALID_OUTPUT")
          ) &&
          !(err instanceof DOMException && (err.name === "AbortError" || err.name === "TimeoutError"))
        ) {
          return {
            providerId: "openai-compatible",
            version: "openai-v1",
            processing,
            models: [{ id: defaultModel, maxContextTokens: null }],
          };
        }
        throw err;
      }
    },

    async prepare(model: string, _signal: AbortSignal) {
      const targetModel = model.trim() || defaultModel;
      if (!targetModel) {
        throw providerError("MODEL_UNAVAILABLE");
      }
      return async (request: ProseRequest, signal: AbortSignal): Promise<string> => {
        const parsed = (await requestJson(
          "/v1/chat/completions",
          {
            method: "POST",
            headers: buildHeaders(),
            signal,
            body: JSON.stringify({
              model: targetModel,
              messages: request.messages.map((m) => ({ role: m.role, content: m.content })),
              max_tokens: request.outputReserve,
              temperature: 0.7,
            }),
          },
          MAX_COMPLETION_BYTES,
        )) as { choices?: Array<{ message?: { content?: unknown } }> };
        const content = parsed?.choices?.[0]?.message?.content;
        if (typeof content !== "string" || !content.trim()) {
          throw providerError("INVALID_OUTPUT");
        }
        return content;
      };
    },
  };
}
