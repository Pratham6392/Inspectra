import "server-only";
import { createLlmClient, type LlmSetup } from "@inspectra/llm";
import { aiEnv } from "./env";

// One client per process; reused across hot reloads in development.
const globalForLlm = globalThis as unknown as { inspectraLlm?: LlmSetup };

/** Inspectra's own models (never customer keys). `llm` is null when AI is not configured. */
export function getLlm(): LlmSetup {
  globalForLlm.inspectraLlm ??= createLlmClient(aiEnv);
  return globalForLlm.inspectraLlm;
}
