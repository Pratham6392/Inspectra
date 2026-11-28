import { createAnthropicClient } from "./anthropic";
import { createGeminiClient, createGeminiEmbedder } from "./gemini";
import type { FullLlmClient, LlmProvider } from "./types";

/** The env keys the factory reads. `WorkerEnv` satisfies this structurally. */
export interface LlmEnv {
  LLM_PROVIDER: LlmProvider;
  GOOGLE_GENERATIVE_AI_API_KEY: string;
  JUDGE_MODEL: string;
  JUDGE_FALLBACK_MODEL: string;
  JUDGE_SCREEN_MODEL: string;
  EMBEDDING_MODEL: string;
  EMBEDDING_DIMENSIONS: number;
  ANTHROPIC_API_KEY: string;
  ANTHROPIC_MODEL: string;
  ANTHROPIC_FALLBACK_MODEL: string;
  ANTHROPIC_SCREEN_MODEL: string;
}

export type LlmSetup =
  | { llm: FullLlmClient; provider: LlmProvider }
  | { llm: null; provider: LlmProvider; reason: string };

/**
 * Picks the provider from `LLM_PROVIDER`. A missing key is not an error: tracing
 * keeps working and AI features pause, so the result says why instead of throwing.
 */
export function createLlmClient(env: LlmEnv): LlmSetup {
  const provider = env.LLM_PROVIDER;
  const googleKey = env.GOOGLE_GENERATIVE_AI_API_KEY;

  if (!googleKey) {
    const why =
      provider === "anthropic"
        ? "it is still needed for embeddings with LLM_PROVIDER=anthropic"
        : "";
    return {
      llm: null,
      provider,
      reason: `GOOGLE_GENERATIVE_AI_API_KEY not set${why ? ` (${why})` : ""}: traces are stored, judges and patterns are paused`,
    };
  }

  const embedder = {
    apiKey: googleKey,
    embeddingModel: env.EMBEDDING_MODEL,
    embeddingDimensions: env.EMBEDDING_DIMENSIONS,
  };

  if (provider === "anthropic") {
    if (!env.ANTHROPIC_API_KEY) {
      return {
        llm: null,
        provider,
        reason:
          "LLM_PROVIDER=anthropic but ANTHROPIC_API_KEY is not set: traces are stored, judges and patterns are paused",
      };
    }
    return {
      provider,
      llm: createAnthropicClient({
        apiKey: env.ANTHROPIC_API_KEY,
        model: env.ANTHROPIC_MODEL,
        fallbackModel: env.ANTHROPIC_FALLBACK_MODEL,
        screenModel: env.ANTHROPIC_SCREEN_MODEL,
        embed: createGeminiEmbedder(embedder),
      }),
    };
  }

  return {
    provider,
    llm: createGeminiClient({
      ...embedder,
      judgeModel: env.JUDGE_MODEL,
      fallbackModel: env.JUDGE_FALLBACK_MODEL,
      screenModel: env.JUDGE_SCREEN_MODEL,
    }),
  };
}
