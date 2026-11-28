import { type AnthropicLanguageModelOptions, createAnthropic } from "@ai-sdk/anthropic";
import { createStructuredClient } from "./structured";
import { TASK_SETTINGS } from "./tasks";
import type { FullLlmClient } from "./types";

export const DEFAULT_ANTHROPIC_MODEL = "claude-opus-5-5";

export interface AnthropicConfig {
  apiKey: string;
  model: string;
  /** Used when the main model is overloaded or retired. Empty disables it. */
  fallbackModel?: string;
  /** Cheap model that pre-screens judgements (cascade); blank disables it. */
  screenModel?: string;
  /** Anthropic has no embedding model; the caller supplies Gemini's. */
  embed: (text: string) => Promise<number[]>;
}

/**
 * Models that accept server-side refusal fallbacks (`fallbacks: "default"`),
 * which reroute a safety-classifier decline inside the same request. Sending it
 * to other models is a 400, so it is opt-in by model id.
 */
const SERVER_FALLBACK_MODELS = /^claude-(opus-5(-5)?|fable-5-[12]|sonnet-5-5)$/;

export function createAnthropicClient(config: AnthropicConfig): FullLlmClient {
  const anthropic = createAnthropic({ apiKey: config.apiKey });
  return createStructuredClient({
    provider: "anthropic",
    models: [config.model, config.fallbackModel],
    screenModel: config.screenModel,
    languageModel: (modelId) => anthropic(modelId),
    // Current Claude models think adaptively by default; `effort` is the only
    // depth control (thinking budgets and sampling params are rejected), and
    // Opus 5.5 defaults to "medium", so it is always set explicitly.
    providerOptions: (task, modelId) => ({
      anthropic: {
        effort: TASK_SETTINGS[task].thinking,
        ...(SERVER_FALLBACK_MODELS.test(modelId) && { fallbacks: "default" as const }),
      } satisfies AnthropicLanguageModelOptions,
    }),
    embed: config.embed,
  });
}
