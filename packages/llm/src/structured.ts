import { generateText, type LanguageModel, Output } from "ai";
import type { z } from "zod";
import { generateWithRecovery } from "./engine";
import { LlmError } from "./errors";
import { TASK_SETTINGS } from "./tasks";
import type {
  FullLlmClient,
  GenerateObjectArgs,
  GenerateTextArgs,
  LlmProvider,
  LlmTask,
} from "./types";
import { toLlmUsage } from "./usage";

export type ProviderOptions = NonNullable<Parameters<typeof generateText>[0]["providerOptions"]>;

/**
 * Marks a message or part as a cache breakpoint. Anthropic needs it explicitly; Gemini caches
 * identical prefixes on its own and ignores options for other providers.
 */
const CACHE_BREAKPOINT = { anthropic: { cacheControl: { type: "ephemeral" } } } as const;

export interface StructuredClientConfig {
  provider: LlmProvider;
  /** Primary first, then fallbacks; blanks and duplicates are dropped. */
  models: readonly (string | undefined)[];
  /** The cheap model for `tier: "screen"`; blank disables screening. */
  screenModel?: string;
  languageModel: (modelId: string) => LanguageModel;
  /** Provider-specific knobs (thinking level, effort) for a task on a model. */
  providerOptions: (task: LlmTask, modelId: string) => ProviderOptions;
  embed: (text: string) => Promise<number[]>;
}

/**
 * Builds an LlmClient from provider-specific pieces. All retry, fallback and
 * correction policy lives in `generateWithRecovery`, so both providers behave
 * identically.
 */
export function createStructuredClient(config: StructuredClientConfig): FullLlmClient {
  const models = uniqueModels(config.models);
  const primary = models[0];
  if (!primary) throw new Error(`${config.provider}: no generation model configured`);
  const screen = config.screenModel?.trim() || null;
  // A screen model equal to the primary would make the cascade pay twice for nothing.
  const screenModelId = screen && screen !== primary ? screen : null;
  // Screening falls back to the strong models: a missing cheap model must not stop judging.
  const screenModels = screenModelId ? uniqueModels([screenModelId, ...models]) : models;

  return {
    provider: config.provider,
    modelId: primary,
    screenModelId,
    embed: config.embed,
    listModels: () => [...models],

    generateText({ system, messages, task, model }: GenerateTextArgs) {
      if (model !== undefined && !models.includes(model)) {
        return Promise.reject(
          new LlmError({
            message: `Model "${model}" is not configured; choose one of: ${models.join(", ")}`,
            kind: "terminal",
            reason: "bad_request",
            model,
          }),
        );
      }
      const settings = TASK_SETTINGS[task];
      return generateWithRecovery<string>({
        // An explicit pick is honoured as-is: falling back would answer with a model the user did not choose.
        models: model !== undefined ? [model] : models,
        messages,
        correctable: false,
        timeoutMs: settings.timeoutMs,
        attempt: async ({ modelId, messages: turns, abortSignal }) => {
          const result = await generateText({
            model: config.languageModel(modelId),
            system,
            messages: turns,
            providerOptions: config.providerOptions(task, modelId),
            maxOutputTokens: settings.maxOutputTokens,
            maxRetries: 0,
            abortSignal,
          });
          return {
            output: result.text,
            modelId: result.response.modelId || modelId,
            usage: toLlmUsage(result.usage),
          };
        },
      }).then(({ output, model: answeredBy, usage }) => ({
        text: output,
        model: answeredBy,
        usage,
      }));
    },

    generateObject<S extends z.ZodType>({
      system,
      prompt,
      cachePrefix,
      schema,
      task,
      tier = "primary",
      correction,
    }: GenerateObjectArgs<S>) {
      const settings = TASK_SETTINGS[task];
      // The system prompt is identical across judges, so it is the first cache breakpoint;
      // the caller's prefix (the rendered trace) is the second. It goes in `instructions`:
      // the SDK rejects system messages inside `messages`.
      const instructions = {
        role: "system" as const,
        content: system,
        providerOptions: CACHE_BREAKPOINT,
      };
      return generateWithRecovery<z.infer<S>>({
        models: tier === "screen" ? screenModels : models,
        prompt,
        promptPrefix: cachePrefix,
        prefixOptions: CACHE_BREAKPOINT,
        correction,
        timeoutMs: settings.timeoutMs,
        attempt: async ({ modelId, messages, abortSignal }) => {
          const result = await generateText({
            model: config.languageModel(modelId),
            instructions,
            messages,
            output: Output.object({ schema }),
            providerOptions: config.providerOptions(task, modelId),
            maxOutputTokens: settings.maxOutputTokens,
            // Retries are ours: the SDK would also retry daily-quota 429s and hide which model answered.
            maxRetries: 0,
            abortSignal,
          });
          return {
            output: result.output as z.infer<S>,
            modelId: result.response.modelId || modelId,
            usage: toLlmUsage(result.usage),
          };
        },
      });
    },
  };
}

export function uniqueModels(models: readonly (string | undefined)[]): string[] {
  const seen = new Set<string>();
  for (const m of models) {
    const id = m?.trim();
    if (id) seen.add(id);
  }
  return [...seen];
}
