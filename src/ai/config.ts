import { createCodexProvider } from "./codex-cli.ts";
import { createOllamaProvider } from "./ollama.ts";
import { createOpenAiCompatibleProvider } from "./openai-compatible-adapter.ts";
import { providerError, type AutomatedProvider } from "./provider.ts";

export function configuredProviders() {
  return {
    ollama: Boolean(process.env.NOVEL_STUDIO_OLLAMA_ORIGIN),
    "codex-cli": Boolean(process.env.NOVEL_STUDIO_CODEX_EXECUTABLE),
    "openai-compatible": Boolean(process.env.NOVEL_STUDIO_OPENAI_BASE_URL),
  };
}

export function resolveProvider(id: AutomatedProvider) {
  const origin = process.env.NOVEL_STUDIO_OLLAMA_ORIGIN;
  const executable = process.env.NOVEL_STUDIO_CODEX_EXECUTABLE;
  const openAiBaseUrl = process.env.NOVEL_STUDIO_OPENAI_BASE_URL;
  if (id === "ollama" && origin) return createOllamaProvider(origin);
  if (id === "codex-cli" && executable) return createCodexProvider(executable);
  if (id === "openai-compatible" && openAiBaseUrl) {
    return createOpenAiCompatibleProvider({
      baseUrl: openAiBaseUrl,
      apiKey: process.env.NOVEL_STUDIO_OPENAI_API_KEY,
      defaultModel: process.env.NOVEL_STUDIO_OPENAI_MODEL,
    });
  }
  throw providerError("PROVIDER_UNAVAILABLE");
}

export function generationTimeout() {
  const raw = process.env.NOVEL_STUDIO_GENERATION_TIMEOUT_MS;
  const value = Number(raw);
  if (raw === undefined) return 120_000;
  if (!Number.isSafeInteger(value) || value < 1000 || value > 600_000) throw providerError("CAPABILITY_UNSUPPORTED");
  return value;
}
