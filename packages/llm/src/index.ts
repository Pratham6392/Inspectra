import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { ProviderError } from "@inspectra/core";
import { embed, generateText, Output } from "ai";
import type { z } from "zod";

/**
 * The only two AI capabilities the platform needs. Feature packages depend on
 * this interface, so swapping Gemini for another provider touches one file.
 */
export interface LlmClient {
  readonly modelId: string;
  generateObject<S extends z.ZodType>(args: {
    system: string;
    prompt: string;
    schema: S;
  }): Promise<z.infer<S>>;
  embed(text: string): Promise<number[]>;
}

export interface GeminiConfig {
  apiKey: string;
  judgeModel: string;
  /** Used when the main model is overloaded, rate-limited or retired. */
  fallbackModel?: string;
  embeddingModel: string;
  embeddingDimensions: number;
}

/** Errors worth retrying on another model: overload, rate limits, retired models. */
const SWITCHABLE =
  /high demand|overloaded|unavailable|rate.?limit|quota|429|503|no longer available/i;

export function createGeminiClient(config: GeminiConfig): LlmClient {
  const google = createGoogleGenerativeAI({ apiKey: config.apiKey });
  const models = [config.judgeModel, config.fallbackModel].filter(
    (m, i, all): m is string => Boolean(m) && all.indexOf(m) === i,
  );
  const embeddingModel = google.embedding(config.embeddingModel);

  return {
    modelId: config.judgeModel,

    async generateObject({ system, prompt, schema }) {
      let lastError: unknown;
      for (const modelId of models) {
        try {
          const result = await generateText({
            model: google(modelId),
            system,
            prompt,
            output: Output.object({ schema }),
            maxRetries: 2,
          });
          return result.output as z.infer<typeof schema>;
        } catch (err) {
          lastError = err;
          if (!SWITCHABLE.test((err as Error).message)) break;
        }
      }
      throw new ProviderError(`LLM call failed: ${(lastError as Error).message}`);
    },

    async embed(text) {
      try {
        const { embedding } = await embed({
          model: embeddingModel,
          value: text,
          dimensions: config.embeddingDimensions,
          maxRetries: 2,
        });
        return embedding;
      } catch (err) {
        throw new ProviderError(`Embedding call failed: ${(err as Error).message}`);
      }
    },
  };
}
