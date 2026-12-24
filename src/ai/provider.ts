import { AppServiceError, type AppErrorCode } from "../domain/errors.ts";
import type { CompiledMessage } from "../services/context-compiler-service.ts";

export type AutomatedProvider = "ollama" | "codex-cli" | "openai-compatible";
export type ProviderErrorCode = Extract<AppErrorCode,
  "PROVIDER_UNAVAILABLE" | "MODEL_UNAVAILABLE" | "CAPABILITY_UNSUPPORTED" | "AUTH_REQUIRED" |
  "PROVIDER_FAILED" | "INVALID_OUTPUT" | "TIMED_OUT" | "CANCELLED">;

export interface ModelCapability {
  id: string;
  maxContextTokens: number | null;
}

export interface ProviderCapabilities {
  providerId: AutomatedProvider;
  version: string;
  processing: "local" | "remote";
  models: ModelCapability[];
}

export interface ProseRequest {
  model: string;
  messages: readonly CompiledMessage[];
  capacity: number;
  outputReserve: number;
}

export interface ProseProvider {
  capabilities(signal: AbortSignal): Promise<ProviderCapabilities>;
  prepare(model: string, signal: AbortSignal): Promise<(request: ProseRequest, signal: AbortSignal) => Promise<string>>;
}

export const providerMessages: Record<ProviderErrorCode, string> = {
  PROVIDER_UNAVAILABLE: "The selected provider is unavailable or has not been configured.",
  MODEL_UNAVAILABLE: "The selected model is unavailable.",
  CAPABILITY_UNSUPPORTED: "The selected provider or model does not support this operation.",
  AUTH_REQUIRED: "The selected provider requires authentication.",
  PROVIDER_FAILED: "Generation failed in the selected provider.",
  INVALID_OUTPUT: "The provider returned invalid or oversized output.",
  TIMED_OUT: "The provider timed out.",
  CANCELLED: "Generation was cancelled.",
};

export function providerError(code: ProviderErrorCode) {
  const status = code === "TIMED_OUT" ? 504 : code === "CANCELLED" ? 409 : 422;
  return new AppServiceError({ code, status, message: providerMessages[code] });
}

export function cancellationError(signal: AbortSignal) {
  return providerError(signal.reason?.name === "TimeoutError" ? "TIMED_OUT" : "CANCELLED");
}

export async function readLimitedBody(response: { body: ReadableStream<Uint8Array> }, limit: number): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return Buffer.concat(chunks, size).toString("utf8");
      size += value.byteLength;
      if (size > limit) {
        await reader.cancel();
        throw providerError("INVALID_OUTPUT");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
}
