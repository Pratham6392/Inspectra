import { createGoogleGenerativeAI, type GoogleLanguageModelOptions } from "@ai-sdk/google";
import { embed } from "ai";
import { classifyLlmError, LlmError } from "./errors";
import { createStructuredClient } from "./structured";
import { TASK_SETTINGS } from "./tasks";
import type { FullLlmClient } from "./types";

export interface GeminiEmbedderConfig {
  apiKey: string;
  embeddingModel: string;
  /** Must match `patterns.embedding vector(N)`; changing it needs a migration. */
  embeddingDimensions: number;
}

export interface GeminiConfig extends GeminiEmbedderConfig {
  judgeModel: string;
  /** Used when the main model is overloaded, retired or out of daily quota. */
  fallbackModel?: string;
  /** Cheap model that pre-screens judgements (cascade); blank disables it. */
  screenModel?: string;
}

const EMBED_TIMEOUT_MS = 30_000;

/**
 * Embeddings always come from Gemini, whichever provider generates: pattern
 * vectors must stay in one embedding space or the pgvector shortlist breaks.
 */
export function createGeminiEmbedder(
  config: GeminiEmbedderConfig,
): (text: string) => Promise<number[]> {
  const google = createGoogleGenerativeAI({ apiKey: config.apiKey });
  const model = google.embedding(config.embeddingModel);
  return async (text) => {
    try {
      const { embedding } = await embed({
        model,
        value: text,
        dimensions: config.embeddingDimensions,
        maxRetries: 2,
        abortSignal: AbortSignal.timeout(EMBED_TIMEOUT_MS),
      });
      return embedding;
    } catch (err) {
      const c = classifyLlmError(err);
      throw new LlmError({
        message: `Embedding call failed: ${c.message}`,
        kind: c.kind === "invalid_output" ? "transient" : c.kind,
        reason: c.reason,
        model: config.embeddingModel,
        cause: err,
      });
    }
  };
}

export function createGeminiClient(config: GeminiConfig): FullLlmClient {
  const google = createGoogleGenerativeAI({ apiKey: config.apiKey });
  return createStructuredClient({
    provider: "gemini",
    models: [config.judgeModel, config.fallbackModel],
    screenModel: config.screenModel,
    languageModel: (modelId) => google(modelId),
    // Gemini 3.x takes a named thinking level; 2.x models (budget-only) are retired.
    providerOptions: (task) => ({
      google: {
        thinkingConfig: { thinkingLevel: TASK_SETTINGS[task].thinking },
      } satisfies GoogleLanguageModelOptions,
    }),
    embed: createGeminiEmbedder(config),
  });
}
